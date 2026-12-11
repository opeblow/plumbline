import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const memoryOnly = process.env.PLUMBLINE_DB === ':memory:';
const file = memoryOnly ? ':memory:' : resolve(process.env.PLUMBLINE_DB || 'data/plumbline.sqlite');
if (!memoryOnly) mkdirSync(dirname(file), { recursive: true });
export const db = new DatabaseSync(file);
db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
db.exec(`
CREATE TABLE IF NOT EXISTS projects (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL, retention_until TEXT NOT NULL, is_sample INTEGER NOT NULL DEFAULT 0,
 sealed_at TEXT, seal_head TEXT NOT NULL DEFAULT '', seal_seq INTEGER NOT NULL DEFAULT 0,
 deleted_at TEXT);
CREATE TABLE IF NOT EXISTS guest_sessions (
 session_hash TEXT PRIMARY KEY, owner_id TEXT NOT NULL, created_at TEXT NOT NULL,
 expires_at TEXT NOT NULL, revoked_at TEXT);
CREATE INDEX IF NOT EXISTS guest_sessions_expiry ON guest_sessions(expires_at);
CREATE TABLE IF NOT EXISTS users (
 owner_id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, verified_at TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS magic_links (
 token_hash TEXT PRIMARY KEY, owner_id TEXT NOT NULL, guest_owner_id TEXT NOT NULL,
 email TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);
CREATE INDEX IF NOT EXISTS magic_links_expiry ON magic_links(expires_at);
CREATE INDEX IF NOT EXISTS projects_owner_created ON projects(owner_id, created_at DESC);
CREATE TABLE IF NOT EXISTS hypotheses (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, statement TEXT NOT NULL, prediction TEXT NOT NULL,
 confidence REAL NOT NULL CHECK(confidence >= 0 AND confidence <= 1), created_at TEXT NOT NULL,
 sealed_seq INTEGER, UNIQUE(project_id, ordinal));
CREATE TABLE IF NOT EXISTS hypothesis_commits (
 project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
 payload_hash TEXT NOT NULL, prev_hash TEXT NOT NULL, entry_hash TEXT NOT NULL,
 created_at TEXT NOT NULL, PRIMARY KEY(project_id,seq));
CREATE TABLE IF NOT EXISTS project_notes (
 project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
 change_mind TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS interviews (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 idempotency_key TEXT NOT NULL, label TEXT NOT NULL, redacted_text TEXT NOT NULL,
 content_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL, word_count INTEGER NOT NULL DEFAULT 0, malformed_lines INTEGER NOT NULL DEFAULT 0,
 redaction_count INTEGER NOT NULL DEFAULT 0, analysis_mode TEXT NOT NULL DEFAULT 'pending',
 rejected_quotes INTEGER NOT NULL DEFAULT 0, UNIQUE(project_id,idempotency_key));
CREATE INDEX IF NOT EXISTS interviews_project_created ON interviews(project_id,created_at DESC);
CREATE TABLE IF NOT EXISTS turns (
 interview_id TEXT NOT NULL REFERENCES interviews(id) ON DELETE CASCADE, idx INTEGER NOT NULL,
 speaker TEXT NOT NULL, body TEXT NOT NULL, is_question INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(interview_id,idx));
CREATE TABLE IF NOT EXISTS claims (
 id TEXT PRIMARY KEY, interview_id TEXT NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
 hypothesis_id TEXT NOT NULL REFERENCES hypotheses(id) ON DELETE CASCADE, turn_idx INTEGER NOT NULL,
 quote TEXT NOT NULL, label TEXT NOT NULL, evidence_class TEXT NOT NULL,
 direction TEXT NOT NULL CHECK(direction IN ('Supports','Contradicts','Neutral')),
 weight REAL NOT NULL, review_status TEXT NOT NULL DEFAULT 'pending', review_reason TEXT,
 quote_start INTEGER NOT NULL, quote_end INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS claims_hypothesis_direction_weight ON claims(hypothesis_id,direction,weight DESC);
CREATE INDEX IF NOT EXISTS claims_interview_turn ON claims(interview_id,turn_idx);
CREATE TABLE IF NOT EXISTS jobs (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 interview_id TEXT NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
 idempotency_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0,
 run_at TEXT NOT NULL, last_error TEXT, stage TEXT NOT NULL DEFAULT 'queued');
CREATE INDEX IF NOT EXISTS jobs_queued ON jobs(run_at) WHERE status='queued';
CREATE TABLE IF NOT EXISTS audit_log (
 id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS audit_project_created ON audit_log(project_id,created_at DESC);
CREATE TABLE IF NOT EXISTS llm_calls (
 id INTEGER PRIMARY KEY AUTOINCREMENT, interview_id TEXT NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
 provider TEXT NOT NULL, model TEXT NOT NULL, tokens_in INTEGER NOT NULL, tokens_out INTEGER NOT NULL,
 created_at TEXT NOT NULL);
`);

// Older local databases used UNIQUE(owner_id), which blocked repeat sign-ins
// and multiple devices. Rebuild that table once while preserving live sessions.
const sessionIndexes = db.prepare('PRAGMA index_list(guest_sessions)').all();
const ownerUnique = sessionIndexes.some(index => {
  if (!index.unique) return false;
  const columns = db.prepare(`PRAGMA index_info(${JSON.stringify(index.name)})`).all();
  return columns.length === 1 && columns[0].name === 'owner_id';
});
if (ownerUnique) {
  db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE guest_sessions_next (
      session_hash TEXT PRIMARY KEY, owner_id TEXT NOT NULL, created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL, revoked_at TEXT);
    INSERT INTO guest_sessions_next SELECT session_hash,owner_id,created_at,expires_at,revoked_at FROM guest_sessions;
    DROP TABLE guest_sessions;
    ALTER TABLE guest_sessions_next RENAME TO guest_sessions;
    CREATE INDEX guest_sessions_expiry ON guest_sessions(expires_at);
    COMMIT;`);
}

export function now() { return new Date().toISOString(); }
export function audit(projectId, actor, action, detail = '') {
  db.prepare('INSERT INTO audit_log(project_id,actor,action,detail,created_at) VALUES(?,?,?,?,?)')
    .run(projectId, actor, action, detail, now());
}
export function ownedProject(id, ownerId) {
  return db.prepare('SELECT * FROM projects WHERE id=? AND owner_id=? AND deleted_at IS NULL').get(id, ownerId);
}
export function deleteExpired() {
  db.prepare("DELETE FROM projects WHERE retention_until < ?").run(now());
  db.prepare("DELETE FROM guest_sessions WHERE expires_at < ?").run(now());
  db.prepare("DELETE FROM magic_links WHERE expires_at < ? OR used_at IS NOT NULL").run(now());
}
