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
