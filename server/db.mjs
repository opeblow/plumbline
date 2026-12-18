import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const memoryOnly = process.env.PLUMBLINE_DB === ':memory:';
const file = memoryOnly ? ':memory:' : resolve(process.env.PLUMBLINE_DB || 'data/plumbline.sqlite');
if (!memoryOnly) mkdirSync(dirname(file), { recursive: true });

export const db = new DatabaseSync(file);
db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
db.exec(`
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  retention_until TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0,
  sealed_at TEXT,
  seal_head TEXT NOT NULL DEFAULT '',
  seal_seq INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS guest_sessions (
  session_hash TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS guest_sessions_expiry ON guest_sessions(expires_at);
CREATE TABLE IF NOT EXISTS users (
  owner_id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  verified_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS magic_links (
  token_hash TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  guest_owner_id TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS magic_links_expiry ON magic_links(expires_at);
CREATE INDEX IF NOT EXISTS projects_owner_created ON projects(owner_id, created_at DESC);
CREATE TABLE IF NOT EXISTS hypotheses (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  statement TEXT NOT NULL,
  prediction TEXT NOT NULL,
  confidence REAL NOT NULL CHECK(confidence >= 0 AND confidence <= 1),
  created_at TEXT NOT NULL,
  sealed_seq INTEGER,
  UNIQUE(project_id, ordinal)
);
CREATE TABLE IF NOT EXISTS hypothesis_commits (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  payload_hash TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(project_id, seq)
);
CREATE TABLE IF NOT EXISTS project_notes (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  change_mind TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_critiques (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  mode TEXT NOT NULL,
  competing_explanation TEXT NOT NULL,
  strongest_countercase TEXT NOT NULL,
  fragile_assumptions TEXT NOT NULL,
  disconfirming_experiment TEXT NOT NULL,
  next_question TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS interviews (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  label TEXT NOT NULL,
  redacted_text TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  word_count INTEGER NOT NULL DEFAULT 0,
  malformed_lines INTEGER NOT NULL DEFAULT 0,
  redaction_count INTEGER NOT NULL DEFAULT 0,
  analysis_mode TEXT NOT NULL DEFAULT 'pending',
  rejected_quotes INTEGER NOT NULL DEFAULT 0,
  UNIQUE(project_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS interviews_project_created ON interviews(project_id, created_at DESC);
CREATE TABLE IF NOT EXISTS turns (
  interview_id TEXT NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  speaker TEXT NOT NULL,
  body TEXT NOT NULL,
  is_question INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(interview_id, idx)
);
CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  interview_id TEXT NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
  hypothesis_id TEXT NOT NULL REFERENCES hypotheses(id) ON DELETE CASCADE,
  turn_idx INTEGER NOT NULL,
  quote TEXT NOT NULL,
  label TEXT NOT NULL,
  evidence_class TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('Supports', 'Contradicts', 'Neutral')),
  weight REAL NOT NULL,
  review_status TEXT NOT NULL DEFAULT 'pending',
  review_reason TEXT,
  quote_start INTEGER NOT NULL,
  quote_end INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS claims_hypothesis_direction_weight ON claims(hypothesis_id, direction, weight DESC);
CREATE INDEX IF NOT EXISTS claims_interview_turn ON claims(interview_id, turn_idx);
CREATE TABLE IF NOT EXISTS dropped_quotes (
  id TEXT PRIMARY KEY,
  interview_id TEXT NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
  hypothesis_id TEXT,
  turn_idx INTEGER,
  quote TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dropped_quotes_interview ON dropped_quotes(interview_id);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  interview_id TEXT NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  run_at TEXT NOT NULL,
  last_error TEXT,
  stage TEXT NOT NULL DEFAULT 'queued'
);
CREATE INDEX IF NOT EXISTS jobs_queued ON jobs(run_at) WHERE status='queued';
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_project_created ON audit_log(project_id, created_at DESC);
CREATE TABLE IF NOT EXISTS llm_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  interview_id TEXT REFERENCES interviews(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'extractor',
  tokens_in INTEGER NOT NULL,
  tokens_out INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
`);

// Migrate older guest_sessions table that had UNIQUE(owner_id).
const sessionIndexes = db.prepare('PRAGMA index_list(guest_sessions)').all();
const ownerUnique = sessionIndexes.some((index) => {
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

// Migrate older llm_calls table lacking project_id, role, latency_ms, or nullable interview_id.
const llmCols = new Map(db.prepare('PRAGMA table_info(llm_calls)').all().map((c) => [c.name, c]));
if (!llmCols.has('project_id') || !llmCols.has('role') || !llmCols.has('latency_ms') || llmCols.get('interview_id')?.notnull) {
  db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE llm_calls_next (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
      interview_id TEXT REFERENCES interviews(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'extractor',
      tokens_in INTEGER NOT NULL,
      tokens_out INTEGER NOT NULL,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    INSERT INTO llm_calls_next(id, project_id, interview_id, provider, model, role, tokens_in, tokens_out, latency_ms, created_at)
    SELECT l.id, i.project_id, l.interview_id, l.provider, l.model, 'extractor', l.tokens_in, l.tokens_out, 0, l.created_at
    FROM llm_calls l LEFT JOIN interviews i ON i.id = l.interview_id;
    DROP TABLE llm_calls;
    ALTER TABLE llm_calls_next RENAME TO llm_calls;
    COMMIT;`);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function now() {
  return new Date().toISOString();
}

export function audit(projectId, actor, action, detail = '') {
  db.prepare('INSERT INTO audit_log(project_id,actor,action,detail,created_at) VALUES(?,?,?,?,?)').run(
    projectId,
    actor,
    action,
    detail,
    now(),
  );
}

export function ownedProject(id, ownerId) {
  return db.prepare('SELECT * FROM projects WHERE id=? AND owner_id=? AND deleted_at IS NULL').get(id, ownerId);
}

export function verifyHashChain(projectId) {
  const project = db.prepare('SELECT seal_head, seal_seq FROM projects WHERE id=?').get(projectId);
  if (!project || !project.seal_seq) {
    return { verified: true, entries: 0, reason: 'No sealed entries yet.' };
  }
  const commits = db
    .prepare('SELECT seq, payload_hash, prev_hash, entry_hash, created_at FROM hypothesis_commits WHERE project_id=? ORDER BY seq ASC')
    .all(projectId);
  if (commits.length !== project.seal_seq) {
    return {
      verified: false,
      entries: commits.length,
      reason: `Expected ${project.seal_seq} commit(s), found ${commits.length}.`,
    };
  }
  let expectedPrev = '0'.repeat(64);
  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    if (c.seq !== i + 1) {
      return { verified: false, entries: commits.length, reason: `Sequence gap at entry ${i + 1}.` };
    }
    if (c.prev_hash !== expectedPrev) {
      return { verified: false, entries: commits.length, reason: `Previous hash mismatch at entry ${c.seq}.` };
    }
    const hyps = db
      .prepare('SELECT id,ordinal,statement,prediction,confidence FROM hypotheses WHERE project_id=? AND sealed_seq=? ORDER BY ordinal')
      .all(projectId, c.seq);
    const payloadHash = sha256(JSON.stringify(hyps));
    if (payloadHash !== c.payload_hash) {
      return { verified: false, entries: commits.length, reason: `Hypothesis payload changed after sealing entry ${c.seq}.` };
    }
    const entryHash = sha256(`${c.prev_hash}:${c.payload_hash}:${c.seq}:${c.created_at}`);
    if (entryHash !== c.entry_hash) {
      return { verified: false, entries: commits.length, reason: `Commit digest mismatch at entry ${c.seq}.` };
    }
    expectedPrev = c.entry_hash;
  }
  if (expectedPrev !== project.seal_head) {
    return { verified: false, entries: commits.length, reason: 'Project seal head does not match the latest commit.' };
  }
  return {
    verified: true,
    entries: commits.length,
    reason: 'Every sealed commit digest matches the stored hypotheses.',
  };
}

export function deleteExpired() {
  db.prepare('DELETE FROM projects WHERE retention_until < ?').run(now());
  db.prepare('DELETE FROM guest_sessions WHERE expires_at < ?').run(now());
  db.prepare('DELETE FROM magic_links WHERE expires_at < ? OR used_at IS NOT NULL').run(now());
}
