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

test("interrupted cutover is refused across enable/edit/disable, unchanged, enabled, and edited target states",async t=>{
  const {activate}=await import("./migration.ts");
  const {default:Database}=await import("better-sqlite3");
  const {dir,settings}=fixture(t);
  const targetPath=join(dir,"target.db");
  let db=new Database(targetPath);
  for(const sql of FACTORY_MIGRATIONS)db.exec(sql);
  t.after(()=>{try{db.close()}catch{}});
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
  const kvStore=new Map();
  let kvWrites=0;
  let failMarker=true;
  const makeKv=()=>({
    get:async(key)=>kvStore.get(key),
    list:async(prefix)=>[...kvStore.keys()].filter(k=>k.startsWith(prefix)),
    delete:async(key)=>{kvStore.delete(key);},
    set:async(key,value)=>{
      kvWrites++;
      if(key==="desvio-live-v1" && failMarker){failMarker=false;throw new Error("marker write failed");}
      kvStore.set(key,value);
    },
  });
  await assert.rejects(activate(db,dir,makeKv()),/Cutover state uncertain\. Stop and verify target before recovery/);
  assert.equal(kvStore.get("desvio-live-v1"),undefined);
  // Close and reopen the target database between failure and retry.
  db.close();
  db=new Database(targetPath);
  const writesBeforeRetries=kvWrites;
  const assertRefusedCleanly=async()=>{
    await assert.rejects(activate(db,dir,makeKv()),/Cutover state uncertain\. Stop and verify target before recovery/);
    await assert.rejects(activate(db,dir,makeKv(),true),/Cutover state uncertain\. Stop and verify target before recovery/);
    assert.equal(kvStore.get("desvio-live-v1"),undefined);
    assert.equal(kvWrites,writesBeforeRetries,"retry must perform no KV writes");
  };
  // 1. Reviewer 1 sequence: enable desvio, edit SF lead to "newer", disable desvio, retry.
  let m=new DatabaseSync(join(dir,"bb.db"));m.exec("UPDATE plugins SET enabled=1 WHERE id='desvio'");m.close();
  let d=new DatabaseSync(join(dir,"plugins","desvio","data.db"));d.exec("UPDATE factory_metadata SET payload='{\"prefix\":\"SF\",\"leadThreadId\":\"newer\"}' WHERE prefix='SF'");d.close();
  m=new DatabaseSync(join(dir,"bb.db"));m.exec("UPDATE plugins SET enabled=0 WHERE id='desvio'");m.close();
  await assertRefusedCleanly();
  assert.equal(JSON.parse(db.prepare("SELECT payload FROM factory_metadata WHERE prefix='SF'").get().payload).leadThreadId,"current");
  // 2. Unchanged disabled sources.
  d=new DatabaseSync(join(dir,"plugins","desvio","data.db"));d.exec("UPDATE factory_metadata SET payload='{\"prefix\":\"SF\",\"leadThreadId\":\"current\"}' WHERE prefix='SF'");d.close();
  await assertRefusedCleanly();
  // 3. Still enabled source.
  m=new DatabaseSync(join(dir,"bb.db"));m.exec("UPDATE plugins SET enabled=1 WHERE id='desvio'");m.close();
  await assertRefusedCleanly();
  m=new DatabaseSync(join(dir,"bb.db"));m.exec("UPDATE plugins SET enabled=0");m.close();
  // 4. Factory source changed.
  let f=new DatabaseSync(join(dir,"plugins","factory","data.db"));f.exec("UPDATE factory_metadata SET payload='{\"prefix\":\"LAB\",\"leadThreadId\":\"edited\"}' WHERE prefix='LAB'");f.close();
  await assertRefusedCleanly();
  // 5. Imported target SQL or KV edited independently (same-count payload change + deleted row).
  db.exec("UPDATE factory_metadata SET payload='{\"prefix\":\"SF\",\"leadThreadId\":\"mutated\"}' WHERE prefix='SF'");
  kvStore.set("agents",{mutated:true});
  await assertRefusedCleanly();
  db.exec("DELETE FROM factory_metadata WHERE prefix='LAB'");
  await assertRefusedCleanly();
  // 6. Missing row or malformed desvio_import_state table still refuses unconditionally.
  db.exec("DELETE FROM desvio_import_state");
  await assertRefusedCleanly();
  db.exec("DROP TABLE desvio_import_state; CREATE TABLE desvio_import_state(bad TEXT); INSERT INTO desvio_import_state VALUES('x')");
  await assertRefusedCleanly();
  // 7. Populated pre-state-table target (like 989cd5a) still refuses with already populated.
  db.exec("DROP TABLE desvio_import_state");
  f=new DatabaseSync(join(dir,"plugins","factory","data.db"));f.exec("UPDATE factory_metadata SET payload='{\"prefix\":\"LAB\",\"leadThreadId\":\"lead\"}' WHERE prefix='LAB'");f.close();
  await assert.rejects(activate(db,dir,makeKv()),/already populated: factory_metadata/);
  assert.equal(kvWrites,writesBeforeRetries);
});

test("stale stage is rejected when factory changes after staging, while reordered rows and fresh desvio edits pass",async t=>{
  const {activate}=await import("./migration.ts");
  const setup=async()=>{
    const fx=fixture(t);
    const {bb,harness}=createFakePluginHost({pluginId:"desvio-factory"});
    t.after(()=>harness.lifecycle.dispose());
    const old=new DatabaseSync(join(fx.dir,"plugins","factory","data.db"));
    old.exec("INSERT INTO factory_records VALUES('LAB','agent',0,-1,'LAB-1','{\"threadId\":\"a1\"}'),('LAB','agent',1,-1,'LAB-2','{\"threadId\":\"a2\"}')");
    old.close();
    const main=new DatabaseSync(join(fx.dir,"bb.db"));
    main.exec("INSERT INTO plugins VALUES('desvio',0); INSERT INTO plugin_kv VALUES('desvio','agents','{\"live\":true}'),('desvio','agents-migrated','true')");
    main.exec("INSERT INTO plugin_settings VALUES('factory','quotaPolicy','\"off\"'),('factory','rafterApiKey','\"secret\"')");
    main.exec("INSERT INTO plugin_schedules VALUES('factory','nightly','0 0 * * *',null,null,null)");
    main.close();
    mkdirSync(join(fx.dir,"plugins","desvio"));
    const live=new DatabaseSync(join(fx.dir,"plugins","desvio","data.db"));
    for(const sql of FACTORY_MIGRATIONS)live.exec(sql);
    live.exec("INSERT INTO factory_metadata VALUES('SF','{\"prefix\":\"SF\",\"leadThreadId\":\"initial\"}')");
    live.close();
    await stageLegacy(fx.db,fx.dir,fx.settings);
    return {...fx,bb};
  };
  const mutations=[
    ["enable/edit/disable factory metadata",(dir)=>{
      const m=new DatabaseSync(join(dir,"bb.db"));m.exec("UPDATE plugins SET enabled=1 WHERE id='factory'");m.close();
      const f=new DatabaseSync(join(dir,"plugins","factory","data.db"));f.exec("UPDATE factory_metadata SET payload='{\"prefix\":\"LAB\",\"leadThreadId\":\"lead2\"}' WHERE prefix='LAB'");f.close();
      const m2=new DatabaseSync(join(dir,"bb.db"));m2.exec("UPDATE plugins SET enabled=0 WHERE id='factory'");m2.close();
    }],
    ["KV-only edit in factory",(dir)=>{
      const m=new DatabaseSync(join(dir,"bb.db"));m.exec("UPDATE plugin_kv SET value='{\"changed\":1}' WHERE plugin_id='factory' AND key='agents'");m.close();
    }],
    ["add row in factory_records",(dir)=>{
      const f=new DatabaseSync(join(dir,"plugins","factory","data.db"));f.exec("INSERT INTO factory_records VALUES('LAB','agent',2,-1,'LAB-3','{\"threadId\":\"a3\"}')");f.close();
    }],
    ["delete row in factory_records",(dir)=>{
      const f=new DatabaseSync(join(dir,"plugins","factory","data.db"));f.exec("DELETE FROM factory_records WHERE position=1");f.close();
    }],
    ["private holdout replacement",(dir)=>{
      const f=new DatabaseSync(join(dir,"plugins","factory","data.db"));f.exec("UPDATE factory_holdouts SET payload='{\"scenarios\":[\"replaced-secret\"]}' WHERE prefix='LAB'");f.close();
    }],
    ["nonsecret plugin_settings edit",(dir)=>{
      const m=new DatabaseSync(join(dir,"bb.db"));m.exec("UPDATE plugin_settings SET value='\"balanced\"' WHERE plugin_id='factory' AND key='quotaPolicy'");m.close();
    }],
    ["plugin_schedules edit",(dir)=>{
      const m=new DatabaseSync(join(dir,"bb.db"));m.exec("UPDATE plugin_schedules SET last_status='ok' WHERE plugin_id='factory'");m.close();
    }],
    ["unknown kind in desvio_stage",(_dir,db)=>{
      db.exec("INSERT INTO desvio_stage VALUES('unknown_kind',0,'{}')");
    }],
    ["malformed JSON in desvio_stage",(_dir,db)=>{
      db.exec("UPDATE desvio_stage SET data='{bad-json' WHERE kind='factory_metadata' AND ordinal=0");
    }],
  ];
  for(const [label,mutate] of mutations){
    const {db,dir,bb}=await setup();
    mutate(dir,db);
    await assert.rejects(activate(db,dir,bb.storage.kv,true),/Staged source changed\. Stop and stage again on a clean target/,`rehearsal: ${label}`);
    await assert.rejects(activate(db,dir,bb.storage.kv,false),/Staged source changed\. Stop and stage again on a clean target/,`cutover: ${label}`);
    assert.equal(await bb.storage.kv.get("desvio-live-v1"),undefined,label);
    assert.equal(await bb.storage.kv.get("agents"),undefined,label);
    assert.equal(db.prepare("SELECT count(*) AS n FROM factory_metadata").get().n,0,label);
  }
  // Equivalent rows in a different order pass, and a fresh desvio edit before cutover is imported.
  const {db,dir,bb,store}=await setup();
  const r0=db.prepare("SELECT data FROM desvio_stage WHERE kind='factory_records' AND ordinal=0").get().data;
  const r1=db.prepare("SELECT data FROM desvio_stage WHERE kind='factory_records' AND ordinal=1").get().data;
  db.prepare("UPDATE desvio_stage SET data=? WHERE kind='factory_records' AND ordinal=0").run(r1);
  db.prepare("UPDATE desvio_stage SET data=? WHERE kind='factory_records' AND ordinal=1").run(r0);
  const liveEdit=new DatabaseSync(join(dir,"plugins","desvio","data.db"));
  liveEdit.exec("UPDATE factory_metadata SET payload='{\"prefix\":\"SF\",\"leadThreadId\":\"fresh-lead\"}' WHERE prefix='SF'");
  liveEdit.close();
  await activate(db,dir,bb.storage.kv,true);
  await activate(db,dir,bb.storage.kv,false);
  assert.equal(await bb.storage.kv.get("desvio-live-v1"),true);
  assert.equal((await store.read("SF")).leadThreadId,"fresh-lead");
});

test("cutover failure points: pre-commit rollback retries cleanly, post-commit failures are terminal, lost ack stays live, overlapping calls publish once",async t=>{
  const {activate}=await import("./migration.ts");
  const setup=async()=>{
    const fx=fixture(t);
    const {bb,harness}=createFakePluginHost({pluginId:"desvio-factory"});
    t.after(()=>harness.lifecycle.dispose());
    const main=new DatabaseSync(join(fx.dir,"bb.db"));
    main.exec("INSERT INTO plugins VALUES('desvio',0); INSERT INTO plugin_kv VALUES('desvio','agents','{\"live\":true}'),('desvio','agents-migrated','true'),('desvio','extra','\"v\"')");
    main.close();
    mkdirSync(join(fx.dir,"plugins","desvio"));
    const live=new DatabaseSync(join(fx.dir,"plugins","desvio","data.db"));
    for(const sql of FACTORY_MIGRATIONS)live.exec(sql);
    live.exec("INSERT INTO factory_metadata VALUES('SF','{\"prefix\":\"SF\",\"leadThreadId\":\"current\"}')");
    live.close();
    await stageLegacy(fx.db,fx.dir,fx.settings);
    return {...fx,bb};
  };
  // 1. Pre-commit SQL rollback (e.g. foreign key check / pre-populated conflict): leaves zero KV and no import state; next attempt succeeds.
  {
    const {db,dir,bb,store}=await setup();
    db.exec("INSERT INTO factory_metadata VALUES('TMP','{}')");
    await assert.rejects(activate(db,dir,bb.storage.kv),/already populated: factory_metadata/);
    assert.equal(await bb.storage.kv.get("agents"),undefined);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='desvio_import_state'").get(),undefined);
    db.exec("DELETE FROM factory_metadata WHERE prefix='TMP'");
    await activate(db,dir,bb.storage.kv);
    assert.equal(await bb.storage.kv.get("desvio-live-v1"),true);
    assert.equal((await store.read("SF")).leadThreadId,"current");
  }
  // 2. Failure partway through KV writes (after SQL commit): terminal for this target.
  {
    const {db,dir,bb}=await setup();
    let seen=0;
    const flaky={
      get:(k)=>bb.storage.kv.get(k),list:(p)=>bb.storage.kv.list(p),delete:(k)=>bb.storage.kv.delete(k),
      set:async(k,v)=>{seen++;if(seen===2)throw new Error("kv mid-loop fail");return bb.storage.kv.set(k,v);},
    };
    await assert.rejects(activate(db,dir,flaky),/Cutover state uncertain\. Stop and verify target before recovery/);
    assert.equal(await bb.storage.kv.get("desvio-live-v1"),undefined);
    await assert.rejects(activate(db,dir,bb.storage.kv),/Cutover state uncertain\. Stop and verify target before recovery/);
    // Clean-target recovery path: fresh empty target re-stages and cuts over cleanly from intact sources.
    const clean=createFakePluginHost({pluginId:"desvio-factory"});
    t.after(()=>clean.harness.lifecycle.dispose());
    createFactoryStorage(clean.bb.storage,x=>x);
    const cleanSettings=clean.bb.settings.define({rafterApiKey:{type:"string",label:"T",secret:true},rafterGithubToken:{type:"string",label:"T",secret:true}});
    await stageLegacy(clean.bb.storage.database(),dir,cleanSettings);
    await activate(clean.bb.storage.database(),dir,clean.bb.storage.kv,true);
    await activate(clean.bb.storage.database(),dir,clean.bb.storage.kv,false);
    assert.equal(await clean.bb.storage.kv.get("desvio-live-v1"),true);
  }
  // 3. Final both-disabled check fails right before marker publication: terminal, marker never written.
  {
    const {db,dir,bb}=await setup();
    let toggled=false;
    const hookKv={
      get:(k)=>bb.storage.kv.get(k),list:(p)=>bb.storage.kv.list(p),delete:(k)=>bb.storage.kv.delete(k),
      set:async(k,v)=>{
        const r=await bb.storage.kv.set(k,v);
        if(!toggled){toggled=true;const m=new DatabaseSync(join(dir,"bb.db"));m.exec("UPDATE plugins SET enabled=1 WHERE id='desvio'");m.close();}
        return r;
      },
    };
    await assert.rejects(activate(db,dir,hookKv),/Cutover state uncertain\. Stop and verify target before recovery/);
    assert.equal(await bb.storage.kv.get("desvio-live-v1"),undefined);
    const m=new DatabaseSync(join(dir,"bb.db"));m.exec("UPDATE plugins SET enabled=0");m.close();
    await assert.rejects(activate(db,dir,bb.storage.kv),/Cutover state uncertain\. Stop and verify target before recovery/);
  }
  // 4. Marker failure before persistence AND after persistence with lost acknowledgement (never retries kv.set).
  for(const persistBeforeThrow of [false,true]){
    const {db,dir,bb}=await setup();
    let markerCalls=0;
    const markerKv={
      get:(k)=>bb.storage.kv.get(k),list:(p)=>bb.storage.kv.list(p),delete:(k)=>bb.storage.kv.delete(k),
      set:async(k,v)=>{
        if(k==="desvio-live-v1"){
          markerCalls++;
          if(persistBeforeThrow)await bb.storage.kv.set(k,v);
          throw new Error("ack lost");
        }
        return bb.storage.kv.set(k,v);
      },
    };
    await assert.rejects(activate(db,dir,markerKv),/Cutover state uncertain\. Stop and verify target before recovery/);
    assert.equal(markerCalls,1,"must never catch and retry marker write");
    if(persistBeforeThrow){
      assert.equal(await bb.storage.kv.get("desvio-live-v1"),true);
      await assert.rejects(activate(db,dir,bb.storage.kv),/already live/);
    }else{
      assert.equal(await bb.storage.kv.get("desvio-live-v1"),undefined);
      await assert.rejects(activate(db,dir,bb.storage.kv),/Cutover state uncertain\. Stop and verify target before recovery/);
    }
  }
  // 5. Overlapping attempts: only one publishes, the other refuses.
  {
    const {db,dir,bb}=await setup();
    const results=await Promise.allSettled([activate(db,dir,bb.storage.kv),activate(db,dir,bb.storage.kv)]);
    assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
    const rejected=results.filter(r=>r.status==="rejected");
    assert.equal(rejected.length,1);
    assert.match(rejected[0].reason.message,/Cutover state uncertain|already live/);
    assert.equal(await bb.storage.kv.get("desvio-live-v1"),true);
  }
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
