// Explicit operator migration only. The stage is NOT a Factory registry: no
// watcher, instruction callback, or worker lookup reads these rows.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { readFileSync, lstatSync } from "node:fs";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Factory } from "./server";

type Db = ReturnType<BbPluginApi["storage"]["database"]>;
type Credentials = Partial<Record<"rafterApiKey" | "rafterGithubToken",string | undefined>>;
type TargetSettings = {get(): Promise<Credentials>; experimental_set(values: Credentials): Promise<Credentials>};
const tables = ["factory_metadata","factory_records","factory_legacy_backups","factory_trials","factory_trial_runs",
  "factory_runs","factory_run_cursors","factory_lessons","factory_lesson_hits","factory_holdouts"];
const exists = (db:Db) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='desvio_stage'").get();

export function stagedReport(db:Db): Record<string,number> {
  if (!exists(db)) return {};
  return Object.fromEntries((db.prepare("SELECT kind, count(*) AS n FROM desvio_stage GROUP BY kind").all() as {kind:string;n:number}[]).map(r=>[r.kind,r.n]));
}

export async function stageLegacy(db:Db, dir:string, settings:TargetSettings) {
  if (exists(db)) throw new Error("Snapshot already exists");
  const root=join(dir,"plugins","factory");
  const main=new DatabaseSync(join(dir,"bb.db"),{readOnly:true});
  try {
    function disabled() {
      if (main.prepare("SELECT enabled FROM plugins WHERE id='factory'").get()?.enabled!==0)
        throw new Error("Source must be installed and disabled");
    }
    disabled();
    const old=new DatabaseSync(join(root,"data.db"),{readOnly:true});
    try {
      const creds: Credentials = {};
      const target=await settings.get();
      for(const name of ["rafterApiKey","rafterGithubToken"] as const) {
        const path=join(root,"secrets",name);
        if(!lstatSync(path,{throwIfNoEntry:false})?.isFile()) continue;
        const value=readFileSync(path,"utf8");
        if (target[name] && target[name]!==value) throw new Error("Target setting conflict");
        if (!target[name]) creds[name]=value;
      }
      if(Object.keys(creds).length){
        const saved=await settings.experimental_set(creds);
        for(const key of ["rafterApiKey","rafterGithubToken"] as const)
          if(creds[key] && saved[key]!==creds[key]) throw new Error("Setting verification failed");
      }
      disabled();
      old.exec("BEGIN");
      main.exec("BEGIN");
      disabled();
      db.transaction(()=>{
        db.exec("CREATE TABLE desvio_stage(kind TEXT NOT NULL, ordinal INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(kind,ordinal))");
        const put=db.prepare("INSERT INTO desvio_stage VALUES (?,?,?)");
        const read=db.prepare("SELECT data FROM desvio_stage WHERE kind=? AND ordinal=?");
        const copy=(src:DatabaseSync,kind:string,query:string)=>{
          const rows=src.prepare(query).all();
          rows.forEach((row,i)=>{
            const data=JSON.stringify(row);
            put.run(kind,i,data);
            if((read.get(kind,i) as {data:string}).data!==data) throw new Error("Copy mismatch");
          });
        };
        for(const name of tables) copy(old,name,"SELECT * FROM "+name);
        copy(main,"plugin_kv","SELECT key,value FROM plugin_kv WHERE plugin_id='factory'");
        copy(main,"plugin_settings","SELECT key,value FROM plugin_settings WHERE plugin_id='factory' AND key NOT IN ('rafterApiKey','rafterGithubToken')");
        copy(main,"plugin_schedules","SELECT name,cron,next_run_at,last_run_at,last_status FROM plugin_schedules WHERE plugin_id='factory'");
        if (!stagedReport(db).factory_metadata) throw new Error("No legacy factories");
      })();
      return stagedReport(db);
    } finally { old.close(); }
  } finally { main.close(); }
}

export function stagedFactory(db:Db,prefix:string): Factory|undefined {
  if(!exists(db))return undefined;
  const query=db.prepare("SELECT data FROM desvio_stage WHERE kind=? AND json_extract(data,'$.prefix')=? ORDER BY CAST(json_extract(data,'$.parent') AS INTEGER), CAST(json_extract(data,'$.position') AS INTEGER)");
  const rows=(kind:string)=>(query.all(kind,prefix) as {data:string}[]).map(x=>JSON.parse(x.data));
  const [metadata]=rows("factory_metadata");
  if(!metadata)return undefined;
  const f: Factory={...JSON.parse(metadata.payload),agents:[],prs:[],plans:[],holdouts:[]};
  for(const row of rows("factory_records")){
    const value=JSON.parse(row.payload);
    switch(row.kind){
      case "agent": f.agents[row.position]=value;break;
      case "plan": f.plans[row.position]=value;break;
      case "pr": f.prs[row.position]={...value,reviews:[],scans:[]};break;
      case "review": f.prs[row.parent].reviews[row.position]=value;break;
      case "scan": f.prs[row.parent].scans[row.position]=value;break;
      default: throw new Error("Unsupported Factory record");
    }
  }
  for(const row of rows("factory_holdouts")) f.holdouts[row.position]=JSON.parse(row.payload);
  return f;
}

// Both source IDs must be disabled. Source files are never attached for writing.
// A failed import cannot bind the live CLI: the success marker is written last.
export async function activate(db:Db,dir:string,kv:BbPluginApi["storage"]["kv"],preview=false){
  if(await kv.get("desvio-live-v1"))throw new Error("already live");
  if(!exists(db))throw new Error("no legacy snapshot");
  const main=new DatabaseSync(join(dir,"bb.db"),{readOnly:true});
  try {
    function check(){
      if(main.prepare("SELECT enabled FROM plugins WHERE id='factory'").get()?.enabled!==0 || (!preview && main.prepare("SELECT enabled FROM plugins WHERE id='desvio'").get()?.enabled!==0))
        throw new Error("Both sources must be disabled");
    }
    check();
    const live=new DatabaseSync(join(dir,"plugins","desvio","data.db"),{readOnly:true});
    try {
      live.exec("BEGIN");
      const staged=(kind:string)=>(db.prepare("SELECT data FROM desvio_stage WHERE kind=? ORDER BY ordinal").all(kind) as {data:string}[]).map(r=>JSON.parse(r.data));
      const prefixes=live.prepare("SELECT prefix FROM factory_metadata").all().map(row=>row.prefix);
      if(prefixes.length!==1 || prefixes[0]!=="SF" || !stagedFactory(db,"LAB"))throw new Error("unexpected source layout");
      const values=new Map<string,unknown>();
      for(const row of [...staged("plugin_kv"),...main.prepare("SELECT key,value FROM plugin_kv WHERE plugin_id='desvio'").all()]){
        if(typeof row.key==="string" && row.key!=="desvio-live-v1")values.set(row.key,JSON.parse(row.value));
      }
      if(!values.get("agents")||!values.get("agents-migrated"))throw new Error("missing roster");
      // The target is still isolated, so interrupted KV writes can be retried.
      if(!preview)for(const [key,value] of values)await kv.set(key,value);
      check();
      // Both installs initialize trial zero. Retain the populated trial at zero
      // and shift the other history as a unit, including foreign keys.
      const legacyTrialMax=Math.max(0,...staged("factory_trials").map(r=>r.id));
      const liveTrialMax=Number(live.prepare("SELECT max(id) AS n FROM factory_trials").get()?.n??0);
      const preferLive=!!live.prepare("SELECT 1 FROM factory_trial_runs WHERE trial_id=0").get();
      const lessonMax=Math.max(0,...staged("factory_lessons").map(r=>r.id));
      const rehearsal=Symbol("rehearsal");
      try { db.transaction(()=>{
        for(const name of tables){
          if(db.prepare("SELECT 1 FROM "+name+" LIMIT 1").get())throw new Error("already populated: "+name);
          const fields=(db.prepare("PRAGMA table_info("+name+")").all() as {name:string}[]).map(x=>x.name);
          const insert=db.prepare("INSERT INTO "+name+" VALUES ("+fields.map(()=>"?").join(",")+")");
          const legacy=staged(name).filter(row=>row.prefix!=="SF");
          const current=live.prepare("SELECT * FROM "+name).all();
          const key=name==="factory_trials"?"id":name==="factory_trial_runs"?"trial_id":null;
          if(key){
            if(preferLive)for(const row of legacy)row[key]+=liveTrialMax+1;
            else for(const row of current)row[key]=Number(row[key])+legacyTrialMax+1;
          }
          if(name==="factory_lessons" || name==="factory_lesson_hits"){
            const lesson=name==="factory_lessons"?"id":"lesson_id";
            for(const row of current)row[lesson]=Number(row[lesson])+lessonMax;
          }
          for(const row of [...legacy,...current]){
            if(Object.keys(row).length!==fields.length||fields.some(f=>!(f in row)))throw new Error("schema mismatch: "+name);
            insert.run(...fields.map(f=>row[f]));
          }
          const count=db.prepare("SELECT count(*) AS n FROM "+name).get() as {n:number};
          if(count.n!==legacy.length+current.length)throw new Error("row count mismatch: "+name);
        }
        if(db.prepare("PRAGMA foreign_key_check").get())throw new Error("relationship mismatch");
        if(preview)throw rehearsal;
      })(); } catch(error) { if(error===rehearsal && preview)return; throw error; }
      await kv.set("desvio-live-v1",true);
    } finally { live.close(); }
  } finally { main.close(); }
}
