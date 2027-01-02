// Explicit operator migration only. The stage is NOT a Factory registry: no
// watcher, instruction callback, or worker lookup reads these rows.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { readFileSync, lstatSync } from "node:fs";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Factory } from "./server";

type Db = ReturnType<BbPluginApi["storage"]["database"]>;
type Credentials = Partial<Record<"rafterApiKey" | "rafterGithubToken",string | undefined>>;
type TargetSettings = {get(): Promise<Credentials>; experimental_set(values: Credentials): Promise<Credentials>};
const tables = ["factory_metadata","factory_records","factory_legacy_backups","factory_trials","factory_trial_runs",
  "factory_runs","factory_run_cursors","factory_lessons","factory_lesson_hits","factory_holdouts"];
const stageKinds = [...tables, "plugin_kv", "plugin_settings", "plugin_schedules"] as const;
const stageKindSet = new Set<string>(stageKinds);
const STAGED_SOURCE_CHANGED = "Staged source changed. Stop and stage again on a clean target";
const CUTOVER_UNCERTAIN = "Cutover state uncertain. Stop and verify target before recovery";
const exists = (db:Db) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='desvio_stage'").get();
const hasImportStateTable = (db:Db) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='desvio_import_state'").get();

export function hasStagingState(db:Db): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('desvio_stage','desvio_import_state') LIMIT 1").get();
}

export function hasActiveFactories(db:Db): boolean {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='factory_metadata'").get()) return false;
  return !!db.prepare("SELECT 1 FROM factory_metadata LIMIT 1").get();
}

function isEmptyTrialPlaceholder(db:Db): boolean {
  const rows=db.prepare("SELECT id, payload FROM factory_trials").all() as {id:number;payload:string}[];
  if(rows.length!==1 || rows[0]!.id!==0)return false;
  if(db.prepare("SELECT 1 FROM factory_trial_runs LIMIT 1").get())return false;
  try {
    const parsed=JSON.parse(rows[0]!.payload) as Record<string,unknown>;
    const keys=Object.keys(parsed);
    return keys.length===1 && keys[0]==="comparisonThreadId" && parsed.comparisonThreadId===null;
  } catch {
    return false;
  }
}

function canonicalValue(value:unknown): string {
  if(value===null)return "null";
  if(typeof value==="string" || typeof value==="number" || typeof value==="boolean")return JSON.stringify(value);
  if(Array.isArray(value))return "["+value.map(canonicalValue).join(",")+"]";
  if(typeof value==="object"){
    const obj=value as Record<string,unknown>;
    return "{"+Object.keys(obj).sort().map(k=>JSON.stringify(k)+":"+canonicalValue(obj[k])).join(",")+"}";
  }
  throw new Error(STAGED_SOURCE_CHANGED);
}

function canonicalRow(row:unknown): string {
  if(typeof row!=="object" || row===null || Array.isArray(row))throw new Error(STAGED_SOURCE_CHANGED);
  return canonicalValue(row);
}

function rowMultiset(rows:unknown[]): Map<string,number> {
  const counts=new Map<string,number>();
  for(const row of rows){
    const key=canonicalRow(row);
    counts.set(key,(counts.get(key)??0)+1);
  }
  return counts;
}

function verifyStagedMatches(db:Db, fresh:Rows): void {
  const kinds=db.prepare("SELECT DISTINCT kind FROM desvio_stage").all() as {kind:string}[];
  for(const {kind} of kinds)if(!stageKindSet.has(kind))throw new Error(STAGED_SOURCE_CHANGED);
  const query=db.prepare("SELECT data FROM desvio_stage WHERE kind=?");
  for(const kind of stageKinds){
    const raw=query.all(kind) as {data:string}[];
    const stagedRows:unknown[]=[];
    for(const row of raw){
      try { stagedRows.push(JSON.parse(row.data)); } catch { throw new Error(STAGED_SOURCE_CHANGED); }
    }
    const freshRows=fresh[kind];
    if(!Array.isArray(freshRows))throw new Error(STAGED_SOURCE_CHANGED);
    const a=rowMultiset(stagedRows);
    const b=rowMultiset(freshRows);
    if(a.size!==b.size)throw new Error(STAGED_SOURCE_CHANGED);
    for(const [k,n] of a)if(b.get(k)!==n)throw new Error(STAGED_SOURCE_CHANGED);
  }
}

export function clearStagedFactory(db:Db, prefix:string): void {
  if (!exists(db)) return;
  db.transaction(()=>{
    const lessonIds=(db.prepare("SELECT json_extract(data,'$.id') AS id FROM desvio_stage WHERE kind='factory_lessons' AND json_extract(data,'$.prefix')=?").all(prefix) as {id:number|null}[])
      .map(r=>r.id).filter((id):id is number=>id!==null);
    for(const id of lessonIds)db.prepare("DELETE FROM desvio_stage WHERE kind='factory_lesson_hits' AND json_extract(data,'$.lesson_id')=?").run(id);
    const threadIds=(db.prepare("SELECT DISTINCT json_extract(data,'$.thread_id') AS id FROM desvio_stage WHERE kind='factory_runs' AND json_extract(data,'$.prefix')=?").all(prefix) as {id:string|null}[])
      .map(r=>r.id).filter((id):id is string=>id!==null);
    for(const id of threadIds)db.prepare("DELETE FROM desvio_stage WHERE kind='factory_run_cursors' AND json_extract(data,'$.thread_id')=?").run(id);
    db.prepare("DELETE FROM desvio_stage WHERE json_extract(data,'$.prefix')=?").run(prefix);
  })();
}

export function stagedReport(db:Db): Record<string,number> {
  if (!exists(db)) return {};
  return Object.fromEntries((db.prepare("SELECT kind, count(*) AS n FROM desvio_stage GROUP BY kind").all() as {kind:string;n:number}[]).map(r=>[r.kind,r.n]));
}

// BB uses better-sqlite3. A second SQLite runtime closing bb.db in the
// SAME process can discard the first runtime's POSIX WAL locks. Never open
// another connection to any source in this process, even for a read-only check.
const reader = String.raw`
const { DatabaseSync }=require("node:sqlite");
const { join }=require("node:path");
const [dir,id,mode,names]=process.argv.slice(1);
if(!["factory","desvio"].includes(id))process.exit(3);
const main=new DatabaseSync(join(dir,"bb.db"),{readOnly:true});
let source;
try {
  main.exec("BEGIN");
  const disabled=name=>main.prepare("SELECT enabled FROM plugins WHERE id=?").get(name)?.enabled===0;
  if(!disabled("factory") || (id==="desvio" && mode!=="preview" && !disabled("desvio"))){
    process.stdout.write("null");
  }else if(mode==="check"){
    process.stdout.write("{}");
  }else{
    source=new DatabaseSync(join(dir,"plugins",id,"data.db"),{readOnly:true});
    source.exec("BEGIN");
    const rows={};
    for(const table of JSON.parse(names)){
      if(!/^factory_[a-z_]+$/.test(table))throw Error("invalid table");
      rows[table]=source.prepare("SELECT * FROM "+table).all();
    }
    rows.plugin_kv=main.prepare("SELECT key,value FROM plugin_kv WHERE plugin_id=?").all(id);
    if(id==="factory"){
      rows.plugin_settings=main.prepare("SELECT key,value FROM plugin_settings WHERE plugin_id=? AND key NOT IN ('rafterApiKey','rafterGithubToken')").all(id);
      rows.plugin_schedules=main.prepare("SELECT name,cron,next_run_at,last_run_at,last_status FROM plugin_schedules WHERE plugin_id=?").all(id);
    }
    process.stdout.write(JSON.stringify(rows));
  }
}finally{source?.close();main.close()}
`;
type Rows=Record<string,Record<string,string|number|null>[]>;
function snapshot(dir:string,id:"desvio"|"factory",mode:"read"|"preview"|"check",onError?:(detail:string)=>void):Promise<Rows>{
  return new Promise((resolve,reject)=>{
    execFile(process.execPath,["--no-warnings","-e",reader,dir,id,mode,JSON.stringify(tables)],
      {env:{},timeout:15000,maxBuffer:64*1024*1024,encoding:"utf8"},(error,out)=>{
        if(error){
          const code=(error as NodeJS.ErrnoException).code ?? (error.killed ? "timeout" : "exit");
          onError?.(`Isolated source read failed (${id}/${mode}): ${String(code)}`);
          return reject(new Error("Isolated source read failed"));
        }
        try{
          const data=JSON.parse(out);
          if(!data)return reject(new Error("Source must be installed and disabled"));
          resolve(data);
        }catch{reject(new Error("Incomplete source snapshot"))}
      });
  });
}

export async function stageLegacy(db:Db, dir:string, settings:TargetSettings, onError?:(detail:string)=>void) {
  if (exists(db)) throw new Error("Snapshot already exists");
  const root=join(dir,"plugins","factory");
  const rows=await snapshot(dir,"factory","read",onError);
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
      await snapshot(dir,"factory","check",onError);
      db.transaction(()=>{
        db.exec("CREATE TABLE desvio_stage(kind TEXT NOT NULL, ordinal INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(kind,ordinal))");
        const put=db.prepare("INSERT INTO desvio_stage VALUES (?,?,?)");
        const read=db.prepare("SELECT data FROM desvio_stage WHERE kind=? AND ordinal=?");
        for(const [kind,records] of Object.entries(rows)){
          records.forEach((row,i)=>{
            const data=JSON.stringify(row);
            put.run(kind,i,data);
            if((read.get(kind,i) as {data:string}).data!==data) throw new Error("Copy mismatch");
          });
        };
        if (!stagedReport(db).factory_metadata) throw new Error("No legacy factories");
      })();
      return stagedReport(db);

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
// Interrupted post-commit targets are never resumed automatically.
export async function activate(db:Db,dir:string,kv:BbPluginApi["storage"]["kv"],preview=false,onError?:(detail:string)=>void){
  if(await kv.get("desvio-live-v1")===true)throw new Error("already live");
  if(hasImportStateTable(db))throw new Error(CUTOVER_UNCERTAIN);
  if(!exists(db))throw new Error("no legacy snapshot");
  const freshFactory=await snapshot(dir,"factory","read",onError);
  verifyStagedMatches(db,freshFactory);
  const live=await snapshot(dir,"desvio",preview?"preview":"read",onError);
      const staged=(kind:string)=>(db.prepare("SELECT data FROM desvio_stage WHERE kind=? ORDER BY ordinal").all(kind) as {data:string}[]).map(r=>JSON.parse(r.data));
      const prefixes=live.factory_metadata.map(row=>row.prefix);
      if(prefixes.length!==1 || prefixes[0]!=="SF" || !stagedFactory(db,"LAB"))throw new Error("unexpected source layout");
      const values=new Map<string,unknown>();
      for(const row of [...freshFactory.plugin_kv,...live.plugin_kv]){
        if(typeof row.key==="string" && row.key!=="desvio-live-v1")values.set(row.key,JSON.parse(String(row.value)));
      }
      if(!values.get("agents")||!values.get("agents-migrated"))throw new Error("missing roster");
      // Both installs initialize trial zero. Retain the populated trial at zero
      // and shift the other history as a unit, including foreign keys.
      const rehearsal=Symbol("rehearsal");
      try { db.transaction(()=>{
        if(hasImportStateTable(db))throw new Error(CUTOVER_UNCERTAIN);
        if(!exists(db))throw new Error("no legacy snapshot");
        verifyStagedMatches(db,freshFactory);
        const legacyTrialMax=Math.max(0,...staged("factory_trials").map(r=>r.id));
        const liveTrialMax=Math.max(0,...live.factory_trials.map(r=>Number(r.id)));
        const preferLive=live.factory_trial_runs.some(row=>row.trial_id===0);
        const lessonMax=Math.max(0,...staged("factory_lessons").map(r=>r.id));
        for(const name of tables){
          if(name==="factory_trials" && isEmptyTrialPlaceholder(db))db.prepare("DELETE FROM factory_trials WHERE id=0").run();
          if(db.prepare("SELECT 1 FROM "+name+" LIMIT 1").get())throw new Error("already populated: "+name);
          const fields=(db.prepare("PRAGMA table_info("+name+")").all() as {name:string}[]).map(x=>x.name);
          const insert=db.prepare("INSERT INTO "+name+" VALUES ("+fields.map(()=>"?").join(",")+")");
          const legacy=staged(name).filter(row=>row.prefix!=="SF");
          const current=live[name].map(row=>({...row}));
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
        db.exec("CREATE TABLE desvio_import_state(key TEXT PRIMARY KEY, value TEXT NOT NULL)");
        db.prepare("INSERT INTO desvio_import_state VALUES ('desvio-live-v1','1')").run();
        if(preview)throw rehearsal;
      })(); } catch(error) { if(error===rehearsal && preview)return; throw error; }
      try {
        for(const [key,value] of values)await kv.set(key,value);
        await snapshot(dir,"desvio","check",onError);
        await kv.set("desvio-live-v1",true);
      } catch(error) {
        const code=error instanceof Error?((error as NodeJS.ErrnoException).code??error.name):"Error";
        onError?.(`Cutover post-commit step failed: ${String(code)}`);
        throw new Error(CUTOVER_UNCERTAIN);
      }

}
