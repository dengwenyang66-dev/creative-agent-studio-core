import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, realpath } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { WorkflowError } from '../workflow/protocol.mjs';

const json=value=>JSON.stringify(value);
const hash=value=>createHash('sha256').update(value).digest('hex');
const immutableArtifactHash=a=>hash(json({artifactId:a.artifactId,projectId:a.projectId,taskId:a.taskId,revisionId:a.revisionId,files:a.files,payload:a.payload,inputRefs:a.inputRefs,envelope:a.envelope}));
const reject=(code,message,details={})=>{throw new WorkflowError(code,message,details)};

/** Local single-writer SQLite checkpoint repository. It is a prototype adapter, not a security boundary. */
export class SqliteWorkflowRepository {
  #db; #file;
  constructor(filePath){this.#file=path.resolve(filePath);mkdirSync(path.dirname(this.#file),{recursive:true});this.#db=new DatabaseSync(this.#file);this.#db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');this.#migrate();}
  #migrate(){this.#db.exec(`
    CREATE TABLE IF NOT EXISTS cas_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projects(project_id TEXT PRIMARY KEY,root_dir TEXT NOT NULL,project_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS tasks(task_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,status TEXT NOT NULL,task_json TEXT NOT NULL,UNIQUE(task_id,project_id),FOREIGN KEY(project_id) REFERENCES projects(project_id));
    CREATE TABLE IF NOT EXISTS assets(project_id TEXT NOT NULL,asset_id TEXT NOT NULL,revision_id TEXT NOT NULL,sha256 TEXT NOT NULL,asset_json TEXT NOT NULL,PRIMARY KEY(project_id,asset_id,revision_id),FOREIGN KEY(project_id) REFERENCES projects(project_id));
    CREATE TABLE IF NOT EXISTS artifacts(artifact_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,task_id TEXT NOT NULL,revision_id TEXT NOT NULL,state TEXT NOT NULL,content_sha256 TEXT NOT NULL,artifact_json TEXT NOT NULL,UNIQUE(artifact_id,project_id),FOREIGN KEY(task_id,project_id) REFERENCES tasks(task_id,project_id));
    CREATE TRIGGER IF NOT EXISTS locked_artifact_immutable BEFORE UPDATE ON artifacts WHEN OLD.state='LOCKED' AND (OLD.content_sha256<>NEW.content_sha256 OR OLD.revision_id<>NEW.revision_id OR OLD.project_id<>NEW.project_id OR OLD.state<>NEW.state) BEGIN SELECT RAISE(ABORT,'locked artifact revision is immutable'); END;
    CREATE TABLE IF NOT EXISTS asset_references(project_id TEXT NOT NULL,task_id TEXT NOT NULL,ordinal INTEGER NOT NULL,asset_id TEXT NOT NULL,state_id TEXT,view_type TEXT,revision_id TEXT NOT NULL,purpose TEXT NOT NULL,sha256 TEXT NOT NULL,file_path TEXT,reference_json TEXT NOT NULL,PRIMARY KEY(project_id,task_id,ordinal),FOREIGN KEY(task_id,project_id) REFERENCES tasks(task_id,project_id),FOREIGN KEY(project_id,asset_id,revision_id) REFERENCES assets(project_id,asset_id,revision_id));
    CREATE TABLE IF NOT EXISTS qc_reviews(review_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,task_id TEXT NOT NULL,artifact_id TEXT NOT NULL,revision_id TEXT NOT NULL,result TEXT NOT NULL,review_json TEXT NOT NULL,FOREIGN KEY(task_id,project_id) REFERENCES tasks(task_id,project_id),FOREIGN KEY(artifact_id,project_id) REFERENCES artifacts(artifact_id,project_id));
    CREATE TABLE IF NOT EXISTS human_decisions(decision_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,task_id TEXT NOT NULL,artifact_id TEXT NOT NULL,revision_id TEXT NOT NULL,decision TEXT NOT NULL,decision_json TEXT NOT NULL,FOREIGN KEY(task_id,project_id) REFERENCES tasks(task_id,project_id),FOREIGN KEY(artifact_id,project_id) REFERENCES artifacts(artifact_id,project_id));
    CREATE TABLE IF NOT EXISTS workflow_snapshots(snapshot_id TEXT PRIMARY KEY,created_at TEXT NOT NULL,sha256 TEXT NOT NULL,snapshot_json TEXT NOT NULL);
    INSERT INTO cas_meta(key,value) VALUES('schema_version','1') ON CONFLICT(key) DO NOTHING;
  `);}
  get databasePath(){return this.#file;}
  persist(workflow){return this.persistSnapshot(workflow.snapshot());}
  persistSnapshot(snapshot){
    if(snapshot?.schemaVersion!==1||!Array.isArray(snapshot.projects)||!Array.isArray(snapshot.tasks)||!Array.isArray(snapshot.artifacts))reject('SNAPSHOT_INVALID','Cannot persist unsupported workflow snapshot');
    const body=json(snapshot), snapshotId=randomUUID(), createdAt=new Date().toISOString();
    const insertProject=this.#db.prepare('INSERT INTO projects(project_id,root_dir,project_json) VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET root_dir=excluded.root_dir,project_json=excluded.project_json');
    const insertTask=this.#db.prepare('INSERT INTO tasks(task_id,project_id,status,task_json) VALUES(?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET project_id=excluded.project_id,status=excluded.status,task_json=excluded.task_json');
    const insertAsset=this.#db.prepare('INSERT INTO assets(project_id,asset_id,revision_id,sha256,asset_json) VALUES(?,?,?,?,?) ON CONFLICT(project_id,asset_id,revision_id) DO UPDATE SET sha256=excluded.sha256,asset_json=excluded.asset_json');
    const insertArtifact=this.#db.prepare('INSERT INTO artifacts(artifact_id,project_id,task_id,revision_id,state,content_sha256,artifact_json) VALUES(?,?,?,?,?,?,?) ON CONFLICT(artifact_id) DO UPDATE SET project_id=excluded.project_id,task_id=excluded.task_id,revision_id=excluded.revision_id,state=excluded.state,content_sha256=excluded.content_sha256,artifact_json=excluded.artifact_json WHERE artifacts.artifact_json<>excluded.artifact_json');
    const insertRef=this.#db.prepare('INSERT INTO asset_references(project_id,task_id,ordinal,asset_id,state_id,view_type,revision_id,purpose,sha256,file_path,reference_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
    const insertQc=this.#db.prepare('INSERT INTO qc_reviews(review_id,project_id,task_id,artifact_id,revision_id,result,review_json) VALUES(?,?,?,?,?,?,?) ON CONFLICT(review_id) DO NOTHING');
    const insertDecision=this.#db.prepare('INSERT INTO human_decisions(decision_id,project_id,task_id,artifact_id,revision_id,decision,decision_json) VALUES(?,?,?,?,?,?,?) ON CONFLICT(decision_id) DO NOTHING');
    const insertSnapshot=this.#db.prepare('INSERT INTO workflow_snapshots(snapshot_id,created_at,sha256,snapshot_json) VALUES(?,?,?,?)');
    try{
      this.#db.exec('BEGIN IMMEDIATE');
      for(const p of snapshot.projects)insertProject.run(p.projectId,p.rootDir,json(p));
      for(const t of snapshot.tasks)insertTask.run(t.taskId,t.projectId,t.status,json(t));
      for(const p of snapshot.projects)for(const a of p.assets??[])insertAsset.run(a.projectId,a.assetId,a.revisionId,a.sha256,json(a));
      for(const a of snapshot.artifacts)insertArtifact.run(a.artifactId,a.projectId,a.taskId,a.revisionId,a.state,immutableArtifactHash(a),json(a));
      this.#db.prepare('DELETE FROM asset_references').run();
      for(const t of snapshot.tasks)t.resolvedRefs?.forEach((r,i)=>insertRef.run(t.projectId,t.taskId,i,r.assetId,r.stateId??null,r.viewType??null,r.revisionId,r.purpose,r.verifiedSha256??r.sha256,r.filePath??null,json(r)));
      for(const t of snapshot.tasks){for(const q of t.qcReports??[])insertQc.run(q.qcId,t.projectId,t.taskId,q.artifactId,q.revisionId,q.result,json(q));for(const d of t.approvalHistory??[])insertDecision.run(d.idempotencyKey??`${t.taskId}:${d.revisionId}:${d.decidedAt}`,t.projectId,t.taskId,d.artifactId,d.revisionId,d.decision,json(d));}
      insertSnapshot.run(snapshotId,createdAt,hash(body),body);
      this.#db.exec('COMMIT');
      return {snapshotId,createdAt,sha256:hash(body),projects:snapshot.projects.length,tasks:snapshot.tasks.length,artifacts:snapshot.artifacts.length};
    }catch(error){try{this.#db.exec('ROLLBACK')}catch{};if(String(error.message).includes('locked artifact revision is immutable'))reject('LOCKED_ARTIFACT_IMMUTABLE','A locked artifact revision cannot be overwritten',{cause:error.message});throw error;}
  }
  loadLatest(){const row=this.#db.prepare('SELECT snapshot_id,sha256,snapshot_json,created_at FROM workflow_snapshots ORDER BY rowid DESC LIMIT 1').get();if(!row)return null;if(hash(row.snapshot_json)!==row.sha256)reject('SNAPSHOT_HASH_MISMATCH','Persisted workflow snapshot failed integrity check',{snapshotId:row.snapshot_id});let snapshot;try{snapshot=JSON.parse(row.snapshot_json)}catch{reject('SNAPSHOT_INVALID','Persisted workflow snapshot is not valid JSON',{snapshotId:row.snapshot_id});}return {snapshot,record:{snapshotId:row.snapshot_id,createdAt:row.created_at,sha256:row.sha256}};}
  loadProject(projectId){const loaded=this.loadLatest();if(!loaded)return null;const s=loaded.snapshot,p=s.projects.find(x=>x.projectId===projectId);if(!p)return null;const tasks=s.tasks.filter(t=>t.projectId===projectId),taskIds=new Set(tasks.map(t=>t.taskId)),artifacts=s.artifacts.filter(a=>a.projectId===projectId);const issues=s.issues.filter(i=>taskIds.has(i.taskId));const requests=s.requests.filter(([,v])=>taskIds.has(v.request?.taskId)||taskIds.has(v.result?.taskId));const consultations=s.consultations.filter(c=>c.projectId===projectId);return {...loaded,snapshot:{...s,projects:[p],tasks,artifacts,issues,requests,consultations}};}
  async restoreProject(projectId){const loaded=this.loadProject(projectId);if(!loaded)return null;const project=loaded.snapshot.projects[0],root=await realpath(project.rootDir);const checkFile=async filePath=>{let actualPath;try{actualPath=await realpath(filePath);}catch{reject('MATERIALIZED_FILE_MISSING','Persisted workflow references a missing file',{projectId,filePath});}if(actualPath!==root&&!actualPath.startsWith(root+path.sep))reject('MATERIALIZED_FILE_SCOPE','Persisted file reference resolves outside its project',{projectId,filePath});return hash(await readFile(actualPath));};for(const task of loaded.snapshot.tasks)for(const ref of task.resolvedRefs??[]){const actual=await checkFile(ref.filePath);if(actual!==(ref.verifiedSha256??ref.sha256))reject('MATERIALIZED_FILE_HASH_MISMATCH','Persisted reference bytes changed after assembly',{projectId,taskId:task.taskId,assetId:ref.assetId,revisionId:ref.revisionId,expected:ref.verifiedSha256??ref.sha256,actual});}for(const artifact of loaded.snapshot.artifacts)for(const file of artifact.files??[]){const actual=await checkFile(file.path);if(actual!==file.sha256)reject('MATERIALIZED_FILE_HASH_MISMATCH','Persisted artifact bytes changed after submission',{projectId,artifactId:artifact.artifactId,expected:file.sha256,actual});}const {Workflow}=await import('../workflow/protocol.mjs');return {workflow:Workflow.fromSnapshot(loaded.snapshot),record:loaded.record};}
  listProjectIds(){return this.#db.prepare('SELECT project_id FROM projects ORDER BY project_id').all().map(x=>x.project_id);}
  counts(){const names=['projects','tasks','assets','artifacts','asset_references','qc_reviews','human_decisions','workflow_snapshots'];return Object.fromEntries(names.map(name=>[name,this.#db.prepare(`SELECT COUNT(*) AS count FROM ${name}`).get().count]));}
  async backupTo(destination){const target=path.resolve(destination);await mkdir(path.dirname(target),{recursive:true});try{await access(target);reject('BACKUP_EXISTS','Backup target exists; choose a new versioned path',{target});}catch(error){if(error instanceof WorkflowError)throw error;if(error.code!=='ENOENT')throw error;}await backup(this.#db,target);const bytes=await readFile(target);return {path:target,bytes:bytes.length,sha256:hash(bytes)};}
  close(){this.#db.close();}
}
