import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createFakePluginHost} from "@get-bb/plugin-sdk/testing";
import {FACTORY_MIGRATIONS, createFactoryStorage} from "./factory-storage.ts";
import {stageLegacy, stagedFactory, stagedReport} from "./migration.ts";

function fixture(t, enabled=0) {
  const dir=mkdtempSync(join(tmpdir(),"desvio-test-"));
  const root=join(dir,"plugins","factory");
  mkdirSync(join(root,"secrets"),{recursive:true});
  const main=new DatabaseSync(join(dir,"bb.db"));
  main.exec("CREATE TABLE plugins(id,enabled); CREATE TABLE plugin_kv(plugin_id,key,value); CREATE TABLE plugin_schedules(plugin_id,name,cron,next_run_at,last_run_at,last_status); CREATE TABLE plugin_settings(plugin_id,key,value)");
  main.prepare("INSERT INTO plugins VALUES('factory',?)").run(enabled);
  main.exec("INSERT INTO plugin_kv VALUES('factory','agents','{}'),('other','irrelevant','{}')");
  main.close();
  const old=new DatabaseSync(join(root,"data.db"));
  for(const sql of FACTORY_MIGRATIONS)old.exec(sql);
  old.exec("INSERT INTO factory_metadata VALUES('LAB','{\"prefix\":\"LAB\",\"leadThreadId\":\"lead\"}'); INSERT INTO factory_holdouts VALUES('LAB',0,'LAB-4','{\"scenarios\":[\"opaque-fixture\"]}');");
  old.close();
  writeFileSync(join(root,"secrets","rafterApiKey"),"dummy-fixture");
  const {bb,harness}=createFakePluginHost({pluginId:"desvio"});
  const store=createFactoryStorage(bb.storage,x=>x);
  const settings=bb.settings.define({rafterApiKey:{type:"string",label:"Test",secret:true},rafterGithubToken:{type:"string",label:"Test",secret:true}});
  t.after(async()=>{await harness.lifecycle.dispose();rmSync(dir,{recursive:true,force:true})});
  return {db:bb.storage.database(),dir,settings,store};
}
test("staging is isolated, preserves private records and never exports credentials",async t=>{
  const {db,dir,settings,store}=fixture(t);
  const result=await stageLegacy(db,dir,settings);
  assert.equal(result.plugin_kv,1);
  assert.equal(result.factory_holdouts,1);
  assert.deepEqual(store.prefixes(),[]);
  assert.equal(await store.read("LAB"),undefined);
  const data=stagedFactory(db,"LAB");
  assert.equal(data.leadThreadId,"lead");
  assert.equal(data.holdouts[0].scenarios.length,1);
  assert.doesNotMatch(JSON.stringify(stagedReport(db)),/opaque-fixture|dummy-fixture/);
  assert.equal((await settings.get()).rafterApiKey,"dummy-fixture");
  await assert.rejects(stageLegacy(db,dir,settings),/already/);
});
test("staging refuses a live source",async t=>{
  const {db,dir,settings}=fixture(t,1);
  await assert.rejects(stageLegacy(db,dir,settings),/disabled/);
  assert.equal(stagedFactory(db,"LAB"),undefined);
});
