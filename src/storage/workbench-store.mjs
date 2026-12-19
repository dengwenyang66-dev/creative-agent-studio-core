import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { access, readFile, rm } from 'node:fs/promises';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const encode = (value) => JSON.stringify(value);
const bad = (code, message, details = {}) => Object.assign(new Error(message), { code, details });

/** Single-process local workbench store. It uses the same node:sqlite adapter family as WP04. */
export class WorkbenchStore {
  #db; #file;
  constructor(file) {
    this.#file = path.resolve(file); mkdirSync(path.dirname(this.#file), { recursive: true });
    this.#db = new DatabaseSync(this.#file);
    this.#db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS wb_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS wb_projects(project_id TEXT PRIMARY KEY,title TEXT NOT NULL,root_dir TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL,project_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS wb_records(project_id TEXT NOT NULL,record_type TEXT NOT NULL,record_id TEXT NOT NULL,revision_id TEXT NOT NULL,status TEXT NOT NULL,locked INTEGER NOT NULL DEFAULT 0,content_sha256 TEXT NOT NULL,record_json TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(project_id,record_type,record_id,revision_id),FOREIGN KEY(project_id) REFERENCES wb_projects(project_id));
      CREATE INDEX IF NOT EXISTS wb_record_lookup ON wb_records(project_id,record_type,record_id,created_at);
      CREATE TABLE IF NOT EXISTS wb_events(event_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,record_type TEXT NOT NULL,record_id TEXT NOT NULL,action TEXT NOT NULL,event_json TEXT NOT NULL,created_at TEXT NOT NULL,FOREIGN KEY(project_id) REFERENCES wb_projects(project_id));
      INSERT INTO wb_meta VALUES('schema_version','1') ON CONFLICT(key) DO NOTHING;`);
  }
  get databasePath() { return this.#file; }
  createProject({ projectId = `prj_${randomUUID().replaceAll('-', '').slice(0, 12)}`, title, description = '', mode = 'PRODUCTION', rootDir }) {
    if (!title?.trim() || !rootDir) throw bad('PROJECT_FIELDS_REQUIRED', 'Project title and root directory are required');
    const createdAt = new Date().toISOString();
    const p = { projectId, title: title.trim(), description, mode, rootDir: path.resolve(rootDir), createdAt, status: 'ACTIVE' };
    this.#db.prepare('INSERT INTO wb_projects VALUES(?,?,?,?,?)').run(projectId, p.title, p.rootDir, createdAt, encode(p));
    this.event(projectId, 'PROJECT', projectId, 'CREATED', { title: p.title }); return p;
  }
  listProjects() { return this.#db.prepare('SELECT project_json FROM wb_projects ORDER BY created_at DESC').all().map(r => JSON.parse(r.project_json)); }
  project(projectId) { const r = this.#db.prepare('SELECT project_json FROM wb_projects WHERE project_id=?').get(projectId); if (!r) throw bad('PROJECT_NOT_FOUND', 'Project does not exist', { projectId }); const p=JSON.parse(r.project_json);return {...p,mode:p.mode??'PRODUCTION'}; }
  addRecord(projectId, type, record, { status = 'DRAFT', revisionId } = {}) {
    this.project(projectId);
    // Keep descriptive audit record types (for example,
    // ASSET_BASELINE_REFERENCE_DECISION) within a bounded, but usable, length.
    if (!/^[A-Z][A-Z0-9_]{1,47}$/.test(type) || !record?.id) throw bad('RECORD_ID_REQUIRED', 'Record type and stable record.id are required');
    const latest = this.#db.prepare('SELECT revision_id,locked FROM wb_records WHERE project_id=? AND record_type=? AND record_id=? ORDER BY created_at DESC LIMIT 1').get(projectId, type, record.id);
    if (latest?.locked && !revisionId) throw bad('LOCKED_REVISION_IMMUTABLE', 'Locked records require a new explicit revision');
    if (latest && revisionId === latest.revision_id) throw bad('REVISION_CONFLICT', 'A revision ID can never be overwritten', { revisionId });
    const rev = revisionId ?? `r${Number(String(latest?.revision_id ?? 'r0').replace(/^r/, '')) + 1}`;
    const body = { ...structuredClone(record), projectId, revisionId: rev, status, createdAt: new Date().toISOString() };
    const hash = digest(Buffer.from(encode(body)));
    this.#db.prepare('INSERT INTO wb_records VALUES(?,?,?,?,?,0,?,?,?)').run(projectId, type, body.id, rev, status, hash, encode(body), body.createdAt);
    this.event(projectId, type, body.id, 'REVISION_CREATED', { revisionId: rev, status, contentSha256: hash }); return body;
  }
  listRecords(projectId, type) {
    this.project(projectId);
    return this.#db.prepare('SELECT record_json,locked FROM wb_records WHERE project_id=? AND record_type=? ORDER BY rowid DESC').all(projectId, type)
      .map(r => ({ ...JSON.parse(r.record_json), locked: Boolean(r.locked) }));
  }
  latestRevision(projectId,type,id,{stateId}={}) { const rows=this.#db.prepare('SELECT revision_id,record_json FROM wb_records WHERE project_id=? AND record_type=? AND record_id=? ORDER BY rowid DESC').all(projectId,type,id);const row=stateId?rows.find(r=>JSON.parse(r.record_json).stateId===stateId):rows[0];return row?.revision_id??null; }
  isLatestRevision(projectId,type,id,revisionId,{stateId}={}) { return this.latestRevision(projectId,type,id,{stateId})===revisionId; }
  record(projectId, type, id, revisionId) {
    this.project(projectId);
    const r = revisionId
      ? this.#db.prepare('SELECT record_json,locked,content_sha256 FROM wb_records WHERE project_id=? AND record_type=? AND record_id=? AND revision_id=?').get(projectId, type, id, revisionId)
      : this.#db.prepare('SELECT record_json,locked,content_sha256 FROM wb_records WHERE project_id=? AND record_type=? AND record_id=? ORDER BY rowid DESC LIMIT 1').get(projectId, type, id);
    if (!r) throw bad('RECORD_NOT_FOUND', 'Exact project record was not found', { projectId, type, id, revisionId });
    const body = JSON.parse(r.record_json); if (digest(Buffer.from(encode(body))) !== r.content_sha256) throw bad('RECORD_HASH_MISMATCH', 'Record integrity check failed', { id });
    return { ...body, locked: Boolean(r.locked) };
  }
  lockRecord(projectId, type, id, revisionId, expectedStatuses) {
    const r = this.#db.prepare('SELECT status,locked FROM wb_records WHERE project_id=? AND record_type=? AND record_id=? AND revision_id=?').get(projectId, type, id, revisionId);
    if (!r) throw bad('RECORD_NOT_FOUND', 'Exact revision not found'); if (r.locked) return this.record(projectId, type, id, revisionId);
    if (!expectedStatuses.includes(r.status)) throw bad('LOCK_GATE_BLOCKED', 'Revision is not eligible for locking', { status: r.status });
    this.#db.prepare('UPDATE wb_records SET status=?,locked=1 WHERE project_id=? AND record_type=? AND record_id=? AND revision_id=?').run('APPROVED', projectId, type, id, revisionId);
    this.event(projectId, type, id, 'LOCKED', { revisionId }); return this.record(projectId, type, id, revisionId);
  }
  // Lock an already-approved inherited record without recording a second decision
  // or changing SIMULATED_APPROVED into formal APPROVED.
  lockInheritedApproval(projectId, type, id, revisionId, expectedStatus) {
    const r=this.#db.prepare('SELECT status,locked FROM wb_records WHERE project_id=? AND record_type=? AND record_id=? AND revision_id=?').get(projectId,type,id,revisionId);
    if(!r)throw bad('RECORD_NOT_FOUND','Exact revision not found');
    if(r.locked)return this.record(projectId,type,id,revisionId);
    if(r.status!==expectedStatus)throw bad('LOCK_GATE_BLOCKED','Inherited approval status does not match the expected source status',{status:r.status,expectedStatus});
    this.#db.prepare('UPDATE wb_records SET locked=1 WHERE project_id=? AND record_type=? AND record_id=? AND revision_id=? AND locked=0').run(projectId,type,id,revisionId);
    this.event(projectId,type,id,'INHERITED_APPROVAL_LOCKED',{revisionId,status:r.status});
    return this.record(projectId,type,id,revisionId);
  }
  updateStatus(projectId, type, id, revisionId, status, details = {}) {
    const row = this.#db.prepare('SELECT record_json,locked FROM wb_records WHERE project_id=? AND record_type=? AND record_id=? AND revision_id=?').get(projectId, type, id, revisionId);
    if (!row) throw bad('RECORD_NOT_FOUND', 'Exact revision not found'); if (row.locked) throw bad('LOCKED_REVISION_IMMUTABLE', 'Locked revision status cannot be changed');
    const body = { ...JSON.parse(row.record_json), status, ...details, updatedAt: new Date().toISOString() }, hash = digest(Buffer.from(encode(body)));
    this.#db.prepare('UPDATE wb_records SET status=?,content_sha256=?,record_json=? WHERE project_id=? AND record_type=? AND record_id=? AND revision_id=? AND locked=0').run(status, hash, encode(body), projectId, type, id, revisionId);
    this.event(projectId, type, id, `STATUS_${status}`, { revisionId, ...details }); return body;
  }
  event(projectId, type, id, action, detail) { this.#db.prepare('INSERT INTO wb_events VALUES(?,?,?,?,?,?,?)').run(randomUUID(), projectId, type, id, action, encode(detail), new Date().toISOString()); }
  events(projectId) { this.project(projectId); return this.#db.prepare('SELECT record_type AS recordType,record_id AS recordId,action,event_json AS detail,created_at AS createdAt FROM wb_events WHERE project_id=? ORDER BY created_at DESC LIMIT 200').all(projectId).map(e => ({ ...e, detail: JSON.parse(e.detail) })); }
  async verifyFile(projectId, relativePath, declaredHash) {
    const p = this.project(projectId), target = path.resolve(p.rootDir, relativePath);
    if (target !== p.rootDir && !target.startsWith(p.rootDir + path.sep)) throw bad('PROJECT_PATH_VIOLATION', 'File path escapes project directory');
    let bytes; try { bytes = await readFile(target); } catch { throw bad('FILE_MISSING', 'Referenced project file is missing', { relativePath }); }
    const actual = digest(bytes); if (actual !== declaredHash) throw bad('FILE_HASH_MISMATCH', 'Referenced project file hash does not match', { relativePath, actual });
    return { bytes: bytes.length, sha256: actual };
  }
  async backupTo(target) { const dest = path.resolve(target); try { await access(dest); throw bad('BACKUP_EXISTS', 'Backup target exists; choose a new versioned path'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    await backup(this.#db, dest); const b = await readFile(dest); return { path: dest, bytes: b.length, sha256: digest(b) }; }
  static async restoreFrom(source,target) {
    const src=path.resolve(source),dest=path.resolve(target);try{await access(dest);throw bad('RESTORE_TARGET_EXISTS','Restore never overwrites an existing database',{dest})}catch(e){if(e.code!=='ENOENT')throw e}
    const db=new DatabaseSync(src);try{const check=db.prepare('PRAGMA integrity_check').get()?.integrity_check;if(check!=='ok')throw bad('RESTORE_INTEGRITY_FAILED','Backup database integrity check failed',{check});const version=db.prepare("SELECT value FROM wb_meta WHERE key='schema_version'").get()?.value;if(version!=='1')throw bad('RESTORE_SCHEMA_UNSUPPORTED','Backup schema version is unsupported',{version});for(const r of db.prepare('SELECT content_sha256,record_json FROM wb_records').all()){let value;try{value=JSON.parse(r.record_json)}catch{throw bad('RESTORE_RECORD_INVALID','Backup contains invalid record JSON')}if(digest(Buffer.from(encode(value)))!==r.content_sha256)throw bad('RESTORE_RECORD_HASH_MISMATCH','Backup contains a record with an invalid hash',{id:value.id})}await backup(db,dest)}finally{db.close()}
    const restored=new WorkbenchStore(dest);try{const projects=restored.listProjects();for(const p of projects)for(const media of restored.listRecords(p.projectId,'MEDIA'))await restored.verifyFile(p.projectId,media.relativePath,media.sha256);const b=await readFile(dest);return{path:dest,bytes:b.length,sha256:digest(b),projects:projects.length,records:restored.#db.prepare('SELECT COUNT(*) AS n FROM wb_records').get().n}}catch(e){restored.close();await rm(dest,{force:true});throw e}finally{try{restored.close()}catch{}}
  }
  close() { this.#db.close(); }
}
