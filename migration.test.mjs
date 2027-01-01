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

test("cutover preserves both originals, keeps live SF over legacy SF and verifies rollback inputs",async t=>{
  const {activate}=await import("./migration.ts");
  const {dir,db,settings,store}=fixture(t);
  const {bb,harness}=createFakePluginHost({pluginId:"desvio-factory"});
  t.after(()=>harness.lifecycle.dispose());
  const old=new DatabaseSync(join(dir,"plugins","factory","data.db"));
  old.exec("INSERT INTO factory_metadata VALUES('SF','{\"prefix\":\"SF\",\"leadThreadId\":null}')");
  old.exec("INSERT INTO factory_trials VALUES(0,'{}'); INSERT INTO factory_trial_runs VALUES(0,0,'{}')");
  old.close();
  await stageLegacy(db,dir,settings);
  const main=new DatabaseSync(join(dir,"bb.db"));
  main.exec("INSERT INTO plugins VALUES('desvio',1); INSERT INTO plugin_kv VALUES('desvio','agents','{\"live\":true}'),('desvio','agents-migrated','true')");
  mkdirSync(join(dir,"plugins","desvio"));
  const path=join(dir,"plugins","desvio","data.db");
  const live=new DatabaseSync(path);
  for(const sql of FACTORY_MIGRATIONS)live.exec(sql);
  live.exec("INSERT INTO factory_metadata VALUES('SF','{\"prefix\":\"SF\",\"leadThreadId\":\"current\"}')");
  live.exec("INSERT INTO factory_trials VALUES(0,'{}')");
  live.close();
  await activate(db,dir,bb.storage.kv,true);
  assert.equal(await bb.storage.kv.get("desvio-live-v1"),undefined);
  assert.deepEqual(store.prefixes(),[]);
  await assert.rejects(activate(db,dir,bb.storage.kv),/disabled/);
  assert.deepEqual(store.prefixes(),[]);
  main.exec("UPDATE plugins SET enabled=0");main.close();
  await activate(db,dir,bb.storage.kv);
  assert.equal(db.prepare("SELECT count(*) AS n FROM factory_trials").get().n,2);
  assert.equal(db.prepare("SELECT trial_id FROM factory_trial_runs").get().trial_id,0);
  assert.equal((await store.read("SF")).leadThreadId,"current");
  assert.equal((await store.read("LAB")).leadThreadId,"lead");
  assert.equal((await store.read("LAB")).holdouts.length,1);
  assert.deepEqual(await bb.storage.kv.get("agents"),{live:true});
  assert.equal(stagedFactory(db,"SF").leadThreadId,null);
  for(const id of ["desvio","factory"]){
    const copy=new DatabaseSync(join(dir,"plugins",id,"data.db"),{readOnly:true});
    assert.equal(copy.prepare("SELECT count(*) AS n FROM factory_metadata").get().n,id==="desvio"?1:2);
    copy.close();
  }
  await assert.rejects(activate(db,dir,bb.storage.kv),/already/);
});

test("migration preserves the BB writer lock and integrity on a populated WAL database",async t=>{
  const {db,dir,settings}=fixture(t);
  const {default:Database}=await import("better-sqlite3");
  const {spawnSync}=await import("node:child_process");
  const file=join(dir,"bb.db");
  const owner=new Database(file);
  const legacy=new Database(join(dir,"plugins","factory","data.db"));
  legacy.pragma("journal_mode = WAL");
  legacy.transaction(()=>{
    for(let i=0;i<198;i++)legacy.prepare("INSERT INTO factory_records VALUES(?,?,?,?,?,?)").run("LAB","agent",i,-1,"LAB-1",JSON.stringify({threadId:"worker"+i,padding:"x".repeat(1500)}));
    for(let i=0;i<246;i++)legacy.prepare("INSERT INTO factory_runs(thread_id,end_seq,prefix,role,provider_id,outcome,started_at,ended_at) VALUES(?,?,?,?,?,?,?,?)").run("worker"+(i%198),i,"LAB","build","example","ok",0,1);
  })();
  owner.pragma("journal_mode = WAL");
  owner.exec("BEGIN IMMEDIATE; INSERT INTO plugin_kv VALUES('other','pending','1')");
  const locked=()=>spawnSync(process.execPath,["-e",`const d=new(require('node:sqlite').DatabaseSync)(process.argv[1]);try{d.exec('BEGIN IMMEDIATE;ROLLBACK');process.exitCode=1}catch(e){process.exitCode=e.errcode===5?0:2}finally{d.close()}`,file],{timeout:3000}).status===0;
  try {
    assert.equal(locked(),true);
    const counts=await stageLegacy(db,dir,settings);
    assert.equal(counts.factory_records,198);
    assert.equal(counts.factory_runs,246);
    assert.equal(locked(),true,"a reader must not drop BB's writer lock");
  } finally {
    owner.exec("ROLLBACK");
    for(const d of [owner,legacy,db])assert.equal(d.pragma("integrity_check",{simple:true}),"ok");
    owner.close();legacy.close();
  }
});

test("cutover recovers safely when the final marker KV write fails",async t=>{
  const {activate}=await import("./migration.ts");
  const {dir,db,settings,store}=fixture(t);
  const {bb,harness}=createFakePluginHost({pluginId:"desvio-factory"});
  t.after(()=>harness.lifecycle.dispose());
  const old=new DatabaseSync(join(dir,"plugins","factory","data.db"));
  old.exec("INSERT INTO factory_metadata VALUES('SF','{\"prefix\":\"SF\",\"leadThreadId\":null}')");
  old.close();
  await stageLegacy(db,dir,settings);
  const main=new DatabaseSync(join(dir,"bb.db"));
  main.exec("INSERT INTO plugins VALUES('desvio',0); INSERT INTO plugin_kv VALUES('desvio','agents','{\"live\":true}'),('desvio','agents-migrated','true')");
  main.close();
  mkdirSync(join(dir,"plugins","desvio"));
  const live=new DatabaseSync(join(dir,"plugins","desvio","data.db"));
  for(const sql of FACTORY_MIGRATIONS)live.exec(sql);
  live.exec("INSERT INTO factory_metadata VALUES('SF','{\"prefix\":\"SF\",\"leadThreadId\":\"current\"}')");
  live.close();
  let failMarker=true;
  const flakyKv={
    get:(key)=>bb.storage.kv.get(key),
    list:(prefix)=>bb.storage.kv.list(prefix),
    delete:(key)=>bb.storage.kv.delete(key),
    set:async(key,value)=>{
      if(key==="desvio-live-v1" && failMarker){failMarker=false;throw new Error("marker write failed");}
      return bb.storage.kv.set(key,value);
    },
  };
  await assert.rejects(activate(db,dir,flakyKv),/marker write failed/);
  assert.equal(await bb.storage.kv.get("desvio-live-v1"),undefined);
  assert.deepEqual(store.prefixes().sort(),["LAB","SF"]);
  // Re-enabling either source must block recovery and keep the marker unset.
  const reopen=new DatabaseSync(join(dir,"bb.db"));
  reopen.exec("UPDATE plugins SET enabled=1 WHERE id='desvio'");
  reopen.close();
  await assert.rejects(activate(db,dir,bb.storage.kv),/disabled/);
  assert.equal(await bb.storage.kv.get("desvio-live-v1"),undefined);
  const disableAgain=new DatabaseSync(join(dir,"bb.db"));
  disableAgain.exec("UPDATE plugins SET enabled=0");
  disableAgain.close();
  await activate(db,dir,bb.storage.kv);
  assert.equal(await bb.storage.kv.get("desvio-live-v1"),true);
  assert.equal((await store.read("SF")).leadThreadId,"current");
  assert.equal((await store.read("LAB")).leadThreadId,"lead");
  await assert.rejects(activate(db,dir,bb.storage.kv),/already/);
});

test("activate refuses to overwrite non-empty trial data while allowing a verified empty trial zero placeholder",async t=>{
  const {activate}=await import("./migration.ts");
  const {dir,db,settings}=fixture(t);
  const {bb,harness}=createFakePluginHost({pluginId:"desvio-factory"});
  t.after(()=>harness.lifecycle.dispose());
  await stageLegacy(db,dir,settings);
  const main=new DatabaseSync(join(dir,"bb.db"));
  main.exec("INSERT INTO plugins VALUES('desvio',0); INSERT INTO plugin_kv VALUES('desvio','agents','{\"live\":true}'),('desvio','agents-migrated','true')");
  main.close();
  mkdirSync(join(dir,"plugins","desvio"));
  const live=new DatabaseSync(join(dir,"plugins","desvio","data.db"));
  for(const sql of FACTORY_MIGRATIONS)live.exec(sql);
  live.exec("INSERT INTO factory_metadata VALUES('SF','{\"prefix\":\"SF\",\"leadThreadId\":\"current\"}'); INSERT INTO factory_trials VALUES(0,'{\"comparisonThreadId\":\"thr_real\"}')");
  live.close();
  // Real trial data (non-null comparisonThreadId) must never be overwritten.
  db.exec("INSERT INTO factory_trials VALUES(0,'{\"comparisonThreadId\":\"thr_existing\"}')");
  await assert.rejects(activate(db,dir,bb.storage.kv),/already populated: factory_trials/);
  // Trial row with runs must never be overwritten either.
  db.exec("UPDATE factory_trials SET payload='{\"comparisonThreadId\":null}' WHERE id=0; INSERT INTO factory_trial_runs VALUES(0,0,'{\"pr\":1}')");
  await assert.rejects(activate(db,dir,bb.storage.kv),/already populated: factory_trials/);
  // Clearing the run leaves only the verified empty default placeholder, which rehearsal and cutover accept.
  db.exec("DELETE FROM factory_trial_runs");
  await activate(db,dir,bb.storage.kv,true);
  assert.equal(db.prepare("SELECT payload FROM factory_trials WHERE id=0").get().payload,'{"comparisonThreadId":null}');
  await activate(db,dir,bb.storage.kv);
  assert.equal(await bb.storage.kv.get("desvio-live-v1"),true);
  assert.deepEqual(db.prepare("SELECT payload FROM factory_trials").all(),[{payload:'{"comparisonThreadId":"thr_real"}'}]);
});
