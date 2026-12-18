import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { audit, db, deleteExpired, now, ownedProject, verifyHashChain } from './db.mjs';
import { emailIsConfigured, sendMagicLink } from './email.mjs';
import {
  allowedGroqModels,
  analyzeBias,
  critiqueWithGroq,
  enforceEvidenceGuard,
  evidenceWeights,
  extractLocalClaims,
  extractWithGroq,
  isInterviewerTurn,
  parseTranscript,
  redactTranscript,
  scoreHypothesis,
  verifyQuote,
} from './analysis.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const dist = resolve(root, 'dist');
const replayPath = resolve(root, 'server/sample-replay.json');

const pendingJobOpts = new Map();
const sessionCreation = new Map();
const emailLinkRate = new Map();
const groqHourlyRate = new Map();
let groqDailyCounter = { day: new Date().toISOString().slice(0, 10), count: 0 };

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

const securityHeaders = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

let processing = false;
let cachedReplay = null;

function loadSampleReplay() {
  if (cachedReplay) return cachedReplay;
  if (!existsSync(replayPath)) return null;
  try {
    cachedReplay = JSON.parse(readFileSync(replayPath, 'utf8'));
    return cachedReplay;
  } catch {
    return null;
  }
}

function serverGroqKey() {
  const key = String(process.env.GROQ_API_KEY || '').trim();
  return key.length >= 20 ? key : '';
}

function clientIp(req) {
  if (process.env.TRUST_PROXY === 'true') {
    const forwarded = String(req.headers['x-forwarded-for'] || '')
      .split(',')[0]
      .trim();
    if (forwarded) return forwarded;
  }
  return String(req.socket.remoteAddress || 'local');
}

function cookieSecurityFlag(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const origin = String(process.env.APP_ORIGIN || '');
  return proto === 'https' || origin.startsWith('https://') ? '; Secure' : '';
}

function checkSharedGroqBudget(ip) {
  const limitPerHour = Number(process.env.DEMO_GROQ_LIMIT_PER_HOUR || 12);
  const dailyCap = Number(process.env.DEMO_GROQ_DAILY_CAP || 60);
  const today = new Date().toISOString().slice(0, 10);
  if (groqDailyCounter.day !== today) groqDailyCounter = { day: today, count: 0 };
  if (groqDailyCounter.count >= dailyCap) {
    return {
      ok: false,
      error: `The shared free-tier demo reached its daily cap (${dailyCap} calls). Paste your own free Groq key (no billing) or use local rules.`,
    };
  }
  const nowMs = Date.now();
  const entry = groqHourlyRate.get(ip) || { at: nowMs, count: 0 };
  if (nowMs - entry.at > 60 * 60 * 1000) {
    entry.at = nowMs;
    entry.count = 0;
  }
  if (entry.count >= limitPerHour) {
    return {
      ok: false,
      error: `Hourly demo limit reached (${limitPerHour} free-tier model calls/hour). Paste your own free Groq key or wait an hour.`,
    };
  }
  entry.count++;
  groqHourlyRate.set(ip, entry);
  groqDailyCounter.count++;
  return { ok: true };
}

function json(res, status, data, headers = {}) {
  res.writeHead(status, {
    ...securityHeaders,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(data));
}

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_200_000) throw Object.assign(new Error('Request body exceeds the 2 MB limit.'), { status: 413 });
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 });
  }
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function owner(req) {
  const cookie = String(req.headers.cookie || '')
    .split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith('plumbline_session='));
  const token = cookie?.slice('plumbline_session='.length);
  if (!token || token.length < 32) {
    throw Object.assign(new Error('Start a browser guest session to continue.'), { status: 401 });
  }
  const session = db
    .prepare('SELECT owner_id FROM guest_sessions WHERE session_hash=? AND expires_at>? AND revoked_at IS NULL')
    .get(digest(token), now());
  if (!session) throw Object.assign(new Error('Your guest session expired. Start a new session.'), { status: 401 });
  return session.owner_id;
}

function actorLabel(user) {
  const account = db.prepare('SELECT email FROM users WHERE owner_id=?').get(user);
  return account?.email || 'guest';
}

function projectOr404(id, user) {
  const p = ownedProject(id, user);
  if (!p) throw Object.assign(new Error('Project not found.'), { status: 404 });
  return p;
}

function plural(n, singular, pluralWord = `${singular}s`) {
  return `${n} ${n === 1 ? singular : pluralWord}`;
}

function statements() {
  return {
    getHypotheses: db.prepare('SELECT * FROM hypotheses WHERE project_id=? ORDER BY ordinal'),
    getInterviews: db.prepare(
      'SELECT id,label,status,created_at,updated_at,word_count,malformed_lines,redaction_count,analysis_mode,rejected_quotes FROM interviews WHERE project_id=? ORDER BY created_at DESC',
    ),
    getClaims: db.prepare(`SELECT c.*, i.label AS interview_label, t.speaker, t.body AS source_turn, h.statement AS hypothesis
      FROM claims c
      JOIN interviews i ON i.id=c.interview_id
      JOIN turns t ON t.interview_id=c.interview_id AND t.idx=c.turn_idx
      JOIN hypotheses h ON h.id=c.hypothesis_id
      WHERE i.project_id=?
      ORDER BY CASE c.direction WHEN 'Contradicts' THEN 0 WHEN 'Supports' THEN 1 ELSE 2 END, c.weight DESC, c.created_at`),
    getDropped: db.prepare(`SELECT d.id, d.interview_id, d.hypothesis_id, d.turn_idx, d.quote, d.reason, d.created_at, i.label AS interview_label
      FROM dropped_quotes d
      JOIN interviews i ON i.id=d.interview_id
      WHERE i.project_id=?
      ORDER BY d.created_at DESC`),
  };
}

function projectDetail(project) {
  const q = statements();
  const hypotheses = q.getHypotheses.all(project.id).map((h) => ({
    id: h.id,
    ordinal: h.ordinal,
    statement: h.statement,
    prediction: h.prediction,
    confidence: h.confidence,
    locked: !!h.sealed_seq,
    sealed_seq: h.sealed_seq,
  }));
  const interviews = q.getInterviews.all(project.id);
  const claims = q.getClaims.all(project.id).map((c) => ({
    id: c.id,
    interview_id: c.interview_id,
    interview_label: c.interview_label,
    hypothesis_id: c.hypothesis_id,
    hypothesis: c.hypothesis,
    turn_idx: c.turn_idx,
    speaker: c.speaker,
    quote: c.quote,
    quote_start: c.quote_start,
    quote_end: c.quote_end,
    label: c.label,
    kind: c.evidence_class,
    direction: c.direction,
    weight: c.weight,
    review: c.review_status,
    reason: c.review_reason,
  }));
  const dropped = q.getDropped.all(project.id);
  const scored = hypotheses.map((h) => {
    const score = scoreHypothesis(h, claims);
    const hasDisputed = claims.some((c) => c.hypothesis_id === h.id && c.review === 'disputed');
    const scoreExcludingDisputed = hasDisputed ? scoreHypothesis(h, claims, { excludeDisputed: true }) : null;
    return { ...h, score, score_excluding_disputed: scoreExcludingDisputed };
  });

  const turns = db
    .prepare(
      'SELECT t.interview_id,t.idx,t.speaker,t.body,t.is_question,i.label FROM turns t JOIN interviews i ON i.id=t.interview_id WHERE i.project_id=? ORDER BY t.interview_id,t.idx',
    )
    .all(project.id);

  // Run bias analysis per interview so inferred redacted interviewer labels do not bleed across interviews.
  const turnsByInterview = new Map();
  for (const t of turns) {
    const list = turnsByInterview.get(t.interview_id) || [];
    list.push(t);
    turnsByInterview.set(t.interview_id, list);
  }
  const leadingTurns = [];
  const pitchTurns = [];
  let ratioSum = 0;
  let ratioCount = 0;
  for (const list of turnsByInterview.values()) {
    const b = analyzeBias(list.map((t) => ({ ...t, is_question: !!t.is_question })));
    const label = list[0]?.label || 'Interview';
    for (const idx of b.leading_turns) leadingTurns.push({ interview_id: list[0].interview_id, turn_idx: idx, label });
    for (const idx of b.pitch_turns) pitchTurns.push({ interview_id: list[0].interview_id, turn_idx: idx, label });
    if (b.founder_word_ratio > 0 || b.customer_turns > 0) {
      ratioSum += b.founder_word_ratio;
      ratioCount++;
    }
  }
  const founderWordRatio = ratioCount ? Math.round(ratioSum / ratioCount) : 0;

  const changeMind = db.prepare('SELECT change_mind FROM project_notes WHERE project_id=?').get(project.id)?.change_mind || '';
  const critiqueRow = db.prepare('SELECT * FROM project_critiques WHERE project_id=?').get(project.id);
  const critique = critiqueRow
    ? {
        model: critiqueRow.model,
        mode: critiqueRow.mode,
        competing_explanation: critiqueRow.competing_explanation,
        strongest_countercase: critiqueRow.strongest_countercase,
        fragile_assumptions: JSON.parse(critiqueRow.fragile_assumptions || '[]'),
        disconfirming_experiment: critiqueRow.disconfirming_experiment,
        next_question: critiqueRow.next_question,
        created_at: critiqueRow.created_at,
      }
    : null;

  // Target the most uncertain hypothesis (untested/insufficient hypotheses first, then widest 95% credible interval).
  const target =
    [...scored].sort(
      (a, b) =>
        Number(b.score.insufficient) - Number(a.score.insufficient) ||
        b.score.upper - b.score.lower - (a.score.upper - a.score.lower),
    )[0] || null;
  const fallbackQuestion = target
    ? `Walk me through the most recent time you ran into something like this: ${target.statement.replace(/[.?]+$/, '').toLocaleLowerCase()}. What was happening, what did you actually do, and what happened afterward?`
    : '';
  const nextQuestion = target
    ? {
        hypothesis_id: target.id,
        hypothesis: target.statement,
        gap: `${plural(target.score.evidence_count, 'evidence claim')} across ${plural(target.score.interview_count, 'interview')}; posterior 95% interval ${Math.round(target.score.lower * 100)}–${Math.round(target.score.upper * 100)}%. Test: ${target.prediction}`,
        question: critique?.next_question || fallbackQuestion,
        source: critique?.next_question ? `Critic agent (${critique.model})` : 'Deterministic uncertainty template',
        note: 'Ask for a recent concrete example before mentioning any product.',
      }
    : null;

  const chainStatus = verifyHashChain(project.id);

  return {
    id: project.id,
    name: project.name,
    is_sample: !!project.is_sample,
    created_at: project.created_at,
    updated_at: project.updated_at,
    retention_until: project.retention_until,
    sealed: !!project.sealed_at,
    seal_head: project.seal_head,
    seal_seq: project.seal_seq,
    chain_status: chainStatus,
    hypotheses: scored,
    interviews,
    claims,
    dropped_quotes: dropped,
    turns,
    change_mind: changeMind,
    critique,
    next_question: nextQuestion,
    bias_audit: { leading_turns: leadingTurns, pitch_turns: pitchTurns, founder_word_ratio: founderWordRatio },
    replay_meta: project.is_sample ? loadSampleReplay()?.meta || null : null,
  };
}

function createProject(user, name, { sample = false } = {}) {
  const id = randomUUID();
  const created = now();
  const expiry = new Date(Date.now() + 30 * 86400000).toISOString();
  db.prepare(
    'INSERT INTO projects(id,owner_id,name,created_at,updated_at,retention_until,is_sample) VALUES(?,?,?,?,?,?,?)',
  ).run(id, user, name.trim().slice(0, 100) || 'Untitled discovery project', created, created, expiry, sample ? 1 : 0);
  return id;
}

function addHypotheses(projectId, hypotheses) {
  const insert = db.prepare(
    'INSERT INTO hypotheses(id,project_id,ordinal,statement,prediction,confidence,created_at,sealed_seq) VALUES(?,?,?,?,?,?,?,NULL)',
  );
  let ordinal = db.prepare('SELECT COALESCE(MAX(ordinal),0)+1 AS n FROM hypotheses WHERE project_id=?').get(projectId).n;
  for (const h of hypotheses) {
    insert.run(h.id || randomUUID(), projectId, ordinal++, h.statement.trim(), h.prediction.trim(), h.confidence, now());
  }
}

function sealProject(projectId, actor = 'guest') {
  const p = db.prepare('SELECT seal_head,seal_seq FROM projects WHERE id=?').get(projectId);
  const unsealed = db
    .prepare('SELECT id,ordinal,statement,prediction,confidence FROM hypotheses WHERE project_id=? AND sealed_seq IS NULL ORDER BY ordinal')
    .all(projectId);
  if (!unsealed.length) throw Object.assign(new Error('Add at least one new hypothesis before sealing.'), { status: 409 });
  const seq = p.seal_seq + 1;
  const stamp = now();
  const payloadHash = digest(JSON.stringify(unsealed));
  const previous = p.seal_head || '0'.repeat(64);
  const entry = digest(`${previous}:${payloadHash}:${seq}:${stamp}`);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      'INSERT INTO hypothesis_commits(project_id,seq,payload_hash,prev_hash,entry_hash,created_at) VALUES(?,?,?,?,?,?)',
    ).run(projectId, seq, payloadHash, previous, entry, stamp);
    db.prepare('UPDATE hypotheses SET sealed_seq=? WHERE project_id=? AND sealed_seq IS NULL').run(seq, projectId);
    db.prepare('UPDATE projects SET seal_head=?,seal_seq=?,sealed_at=?,updated_at=? WHERE id=?').run(
      entry,
      seq,
      stamp,
      stamp,
      projectId,
    );
    audit(projectId, actor, 'hypotheses_sealed', `seq=${seq}; head=${entry.slice(0, 16)}…`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { seq, head: entry, created_at: stamp, count: unsealed.length };
}

function seedSample(user) {
  const exists = db
    .prepare('SELECT id FROM projects WHERE owner_id=? AND is_sample=1 AND deleted_at IS NULL')
    .get(user);
  if (exists) return exists.id;

  const replay = loadSampleReplay();
  const id = createProject(user, 'Customer discovery · guided sample', { sample: true });
  const actor = actorLabel(user);

  const defaultItems = [
    {
      key: 'h1',
      statement: 'Founders struggle to make time for customer interviews.',
      prediction: 'Most founders describe skipping or deferring formal interviews.',
      confidence: 0.72,
    },
    {
      key: 'h2',
      statement: 'Customer insights disappear between discovery sessions.',
      prediction: 'Founders report scattered or lost interview notes after launch.',
      confidence: 0.65,
    },
    {
      key: 'h3',
      statement: 'Founders will make warm introductions to reach more customers.',
      prediction: 'Interviewees actively offer introductions without being pressured.',
      confidence: 0.48,
    },
  ];

  const sourceHyps = replay?.hypotheses || defaultItems;
  const items = sourceHyps.map((h) => ({ ...h, id: randomUUID() }));
  const keyToId = new Map(items.map((h, i) => [h.key || `h${i + 1}`, h.id]));
  addHypotheses(id, items);
  sealProject(id, actor);

  const fallbackFixture = [
    {
      label: 'Participant 01 · B2B SaaS founder',
      text: 'Interviewer: Thanks for joining — if anything needs follow-up, is alex.rivera@northstar.example still right?\nParticipant 01: Yes, or text me on +1 (415) 555-0148.\nInterviewer: Tell me about the last time a customer interview changed what you built.\nParticipant 01: I block two hours every Friday to call customers. That is how we caught our onboarding drop-off last month.\nParticipant 01: Honestly, I would totally pay for a tool like this if it saved me time summarizing notes.\nParticipant 01: I can introduce you to two other SaaS founders who run into this every week.',
    },
    {
      label: 'Participant 02 · Marketplace founder',
      text: "Interviewer: Don't you think teams lose interview notes constantly? Our platform solves that.\nParticipant 02: We mostly react to support tickets. I have not had time for a single formal interview this quarter.\nInterviewer: When you do speak with users, where do those notes live?\nParticipant 02: We talk to users after each release, but my notes stay scattered in Notion and disappear after launch week.",
    },
    {
      label: 'Participant 03 · Developer-tools founder',
      text: 'Interviewer: How consistent were your discovery calls last month?\nParticipant 03: Last month I skipped all four planned discovery calls because a checkout outage hit.\nInterviewer: How do you store what you learn when calls do happen?\nParticipant 03: Every single call note goes straight into our Linear triage board every Monday; nothing gets lost.\nInterviewer: Would you feel comfortable introducing us to another founder?\nParticipant 03: I never introduce strangers to my peers — it burns trust when a product is not proven yet.',
    },
  ];

  const interviewsData = replay?.interviews || fallbackFixture;
  const addTurn = db.prepare('INSERT INTO turns(interview_id,idx,speaker,body,is_question) VALUES(?,?,?,?,?)');
  const addClaim = db.prepare(
    `INSERT INTO claims(id,interview_id,hypothesis_id,turn_idx,quote,label,evidence_class,direction,weight,review_status,quote_start,quote_end,created_at)
     VALUES(?,?,?,?,?,?,?,?,?,'pending',?,?,?)`,
  );
  const addDropped = db.prepare(
    'INSERT INTO dropped_quotes(id,interview_id,hypothesis_id,turn_idx,quote,reason,created_at) VALUES(?,?,?,?,?,?,?)',
  );

  for (const sample of interviewsData) {
    const redacted = redactTranscript(sample.text);
    const normalized = parseTranscript(redacted.redacted);
    const iid = randomUUID();
    const stamp = now();
    const hash = digest(redacted.redacted);
    const mode = replay ? `recorded Groq replay · ${replay.meta?.extractor_model || 'openai/gpt-oss-20b'}` : 'local rules · sample';
    const rawProposals = replay
      ? (sample.claims || []).map((c) => ({ ...c, hypothesis_id: keyToId.get(c.hypothesis_key) || c.hypothesis_id }))
      : extractLocalClaims(normalized.turns, items);
    const droppedItems = replay ? sample.dropped_quotes || [] : [];

    db.prepare(
      `INSERT INTO interviews(id,project_id,idempotency_key,label,redacted_text,content_hash,status,created_at,updated_at,word_count,malformed_lines,redaction_count,analysis_mode,rejected_quotes)
       VALUES(?,?,?,?,?,?,'complete',?,?,?,?,?,?,?)`,
    ).run(
      iid,
      id,
      `seed:${iid}`,
      sample.label,
      redacted.redacted,
      hash,
      stamp,
      stamp,
      redacted.redacted.split(/\s+/).filter(Boolean).length,
      normalized.malformed,
      redacted.count,
      mode,
      0,
    );

    for (const t of normalized.turns) addTurn.run(iid, t.idx, t.speaker, t.body, t.is_question ? 1 : 0);

    let rejectedCount = 0;
    for (const c of rawProposals) {
      const verified = verifyQuote(normalized.turns, c.quote, c.turn_idx);
      if (!verified) {
        rejectedCount++;
        addDropped.run(
          randomUUID(),
          iid,
          c.hypothesis_id || null,
          Number.isInteger(c.turn_idx) ? c.turn_idx : null,
          String(c.quote || '').slice(0, 300),
          'Quote did not match the cited transcript turn verbatim.',
          stamp,
        );
        continue;
      }
      const guarded = enforceEvidenceGuard(verified.quote, c.evidence_class);
      const direction = ['Supports', 'Contradicts', 'Neutral'].includes(c.direction) ? c.direction : 'Neutral';
      const label = guarded.downgraded && !String(c.label).includes('Downgraded') ? `${c.label} (${guarded.guardNote})` : c.label;
      addClaim.run(
        randomUUID(),
        iid,
        c.hypothesis_id,
        c.turn_idx,
        verified.quote,
        String(label || 'Interview evidence').slice(0, 240),
        guarded.evidenceClass,
        direction,
        evidenceWeights[guarded.evidenceClass],
        verified.start,
        verified.end,
        stamp,
      );
    }
    for (const d of droppedItems) {
      rejectedCount++;
      addDropped.run(
        randomUUID(),
        iid,
        keyToId.get(d.hypothesis_key) || null,
        Number.isInteger(d.turn_idx) ? d.turn_idx : null,
        String(d.quote || '').slice(0, 300),
        String(d.reason || 'Rejected by quote verifier.').slice(0, 240),
        stamp,
      );
    }
    db.prepare('UPDATE interviews SET rejected_quotes=? WHERE id=?').run(rejectedCount, iid);
  }

  if (replay?.critique) {
    const cr = replay.critique;
    db.prepare(
      `INSERT INTO project_critiques(project_id,model,mode,competing_explanation,strongest_countercase,fragile_assumptions,disconfirming_experiment,next_question,created_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      replay.meta?.critic_model || 'openai/gpt-oss-120b',
      'recorded Groq replay · 0 live calls · $0.00',
      cr.competing_explanation,
      cr.strongest_countercase,
      JSON.stringify(cr.fragile_assumptions || []),
      cr.disconfirming_experiment,
      cr.next_question,
      replay.meta?.captured_at || now(),
    );
  }

  audit(
    id,
    actor,
    'sample_project_created',
    replay
      ? `Illustrative synthetic sample (recorded Groq replay from ${replay.meta?.captured_at?.slice(0, 10) || 'fixture'}; 0 live calls).`
      : 'Illustrative synthetic sample (local rules; not a customer study).',
  );
  return id;
}

function parseTurnsFor(interviewId) {
  return db
    .prepare('SELECT idx,speaker,body,is_question FROM turns WHERE interview_id=? ORDER BY idx')
    .all(interviewId)
    .map((t) => ({ ...t, is_question: !!t.is_question }));
}

async function runJob(job, attemptNumber, maxAttempts) {
  const interview = db.prepare('SELECT * FROM interviews WHERE id=?').get(job.interview_id);
  const hypotheses = db
    .prepare('SELECT * FROM hypotheses WHERE project_id=? AND sealed_seq IS NOT NULL ORDER BY ordinal')
    .all(job.project_id);
  if (!interview || !hypotheses.length) {
    pendingJobOpts.delete(job.id);
    throw Object.assign(new Error('The interview or sealed hypotheses could not be loaded.'), { retryable: false });
  }
  const setStage = (stage) => db.prepare('UPDATE jobs SET stage=? WHERE id=?').run(stage, job.id);
  db.prepare("UPDATE interviews SET status='processing',updated_at=? WHERE id=?").run(now(), interview.id);

  const opts = pendingJobOpts.get(job.id) || {};
  let proposed = [];
  let mode = 'local rules';
  let calls = [];
  let model = opts.model || 'openai/gpt-oss-20b';
  let lastError = '';
  const turns = parseTurnsFor(interview.id);

  try {
    setStage('extracting');
    if (opts.key && !opts.useLocal) {
      const result = await extractWithGroq(turns, hypotheses, opts.key, model);
      proposed = result.claims;
      calls = result.calls || [];
      model = result.model;
      mode =
        opts.keySource === 'server'
          ? `Groq free tier · ${model}`
          : `Groq BYOK · ${model}`;
      pendingJobOpts.delete(job.id);
    } else {
      proposed = extractLocalClaims(turns, hypotheses);
      pendingJobOpts.delete(job.id);
    }
  } catch (e) {
    if (e.retryable && attemptNumber < maxAttempts) {
      // Keep pendingJobOpts intact so workQueue retries Groq with backoff.
      throw e;
    }
    pendingJobOpts.delete(job.id);
    lastError = String(e.message || e).slice(0, 240);
    proposed = extractLocalClaims(turns, hypotheses);
    mode = 'local rules · provider fallback';
  }

  setStage('verifying');
  const allowed = new Map(hypotheses.map((h) => [h.id, h]));
  const explicitInterviewers = new Set(['founder', 'interviewer', 'moderator']);
  const verified = [];
  const dropped = [];

  if (opts.plantFakeQuote && hypotheses.length && turns.length) {
    proposed = [
      {
        hypothesis_id: hypotheses[0].id,
        turn_idx: turns[0].idx,
        quote: 'We already signed a $50,000 annual enterprise contract for this exact product yesterday.',
        label: '[Planted fake quote for verifier demo]',
        evidence_class: 'Commitment',
        direction: 'Supports',
        _planted: true,
      },
      ...proposed,
    ];
  }

  for (const candidate of proposed) {
    if (!allowed.has(candidate.hypothesis_id)) {
      dropped.push({
        hypothesis_id: candidate.hypothesis_id || null,
        turn_idx: candidate.turn_idx ?? null,
        quote: String(candidate.quote || '').slice(0, 300),
        reason: 'Referenced an unknown or unsealed hypothesis ID.',
      });
      continue;
    }
    const match = verifyQuote(turns, candidate.quote, candidate.turn_idx);
    if (!match) {
      dropped.push({
        hypothesis_id: candidate.hypothesis_id,
        turn_idx: candidate.turn_idx ?? null,
        quote: String(candidate.quote || '').slice(0, 300),
        reason: candidate._planted
          ? 'Planted demo hallucination — caught because the quote does not appear in the cited turn.'
          : 'Quote did not match the cited transcript turn verbatim.',
      });
      continue;
    }
    if (isInterviewerTurn(match.turn, explicitInterviewers)) {
      dropped.push({
        hypothesis_id: candidate.hypothesis_id,
        turn_idx: match.turn.idx,
        quote: match.quote.slice(0, 300),
        reason: 'Interviewer/founder turn rejected — only interviewee statements count as evidence.',
      });
      continue;
    }
    const guarded = enforceEvidenceGuard(match.quote, candidate.evidence_class);
    const direction = ['Supports', 'Contradicts', 'Neutral'].includes(candidate.direction) ? candidate.direction : 'Neutral';
    const rawLabel = String(candidate.label || 'Interview evidence').slice(0, 200);
    const label = guarded.downgraded ? `${rawLabel} (${guarded.guardNote})` : rawLabel;
    verified.push({
      candidate,
      match,
      evidenceClass: guarded.evidenceClass,
      direction,
      label: label.slice(0, 240),
      weight: evidenceWeights[guarded.evidenceClass],
    });
  }

  const stamp = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM claims WHERE interview_id=?').run(interview.id);
    db.prepare('DELETE FROM dropped_quotes WHERE interview_id=?').run(interview.id);
    const insertClaim = db.prepare(
      `INSERT INTO claims(id,interview_id,hypothesis_id,turn_idx,quote,label,evidence_class,direction,weight,review_status,quote_start,quote_end,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,'pending',?,?,?)`,
    );
    for (const v of verified) {
      insertClaim.run(
        randomUUID(),
        interview.id,
        v.candidate.hypothesis_id,
        v.match.turn.idx,
        v.match.quote,
        v.label,
        v.evidenceClass,
        v.direction,
        v.weight,
        v.match.start,
        v.match.end,
        stamp,
      );
    }
    const insertDrop = db.prepare(
      'INSERT INTO dropped_quotes(id,interview_id,hypothesis_id,turn_idx,quote,reason,created_at) VALUES(?,?,?,?,?,?,?)',
    );
    for (const d of dropped) {
      insertDrop.run(
        randomUUID(),
        interview.id,
        d.hypothesis_id,
        Number.isInteger(d.turn_idx) ? d.turn_idx : null,
        d.quote,
        d.reason,
        stamp,
      );
    }
    db.prepare("UPDATE interviews SET status='complete',updated_at=?,analysis_mode=?,rejected_quotes=? WHERE id=?").run(
      stamp,
      mode,
      dropped.length,
      interview.id,
    );
    db.prepare("UPDATE jobs SET status='complete',stage='complete',last_error=? WHERE id=?").run(lastError, job.id);
    if (calls.length) {
      const insertCall = db.prepare(
        'INSERT INTO llm_calls(project_id,interview_id,provider,model,role,tokens_in,tokens_out,latency_ms,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      );
      for (const c of calls) {
        insertCall.run(job.project_id, interview.id, 'Groq', c.model, 'extractor', c.tokens_in, c.tokens_out, c.latency_ms, stamp);
      }
    }
    audit(
      job.project_id,
      'worker',
      'interview_analyzed',
      `interview=${interview.label}; mode=${mode}; claims=${verified.length}; dropped=${dropped.length}`,
    );
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

async function workQueue() {
  if (processing) return;
  processing = true;
  try {
    const job = db.prepare("SELECT * FROM jobs WHERE status='queued' AND run_at<=? ORDER BY run_at LIMIT 1").get(now());
    if (!job) return;
    const attemptNumber = job.attempts + 1;
    const maxAttempts = 3;
    db.prepare("UPDATE jobs SET status='running',attempts=?,stage='starting' WHERE id=? AND status='queued'").run(
      attemptNumber,
      job.id,
    );
    try {
      await runJob(job, attemptNumber, maxAttempts);
    } catch (e) {
      if (attemptNumber >= maxAttempts || e.retryable === false) {
        pendingJobOpts.delete(job.id);
        db.prepare("UPDATE jobs SET status='dead',stage='failed',last_error=? WHERE id=?").run(
          String(e.message || e).slice(0, 500),
          job.id,
        );
        db.prepare("UPDATE interviews SET status='failed',updated_at=? WHERE id=?").run(now(), job.interview_id);
      } else {
        const backoff = Math.min(15000, 800 * Math.pow(2, attemptNumber - 1)) * (0.7 + Math.random() * 0.6);
        const delay = Math.max(backoff, e.retryAfterMs || 0);
        db.prepare("UPDATE jobs SET status='queued',stage='retrying',run_at=?,last_error=? WHERE id=?").run(
          new Date(Date.now() + delay).toISOString(),
          String(e.message || e).slice(0, 500),
          job.id,
        );
        db.prepare("UPDATE interviews SET status='queued',updated_at=? WHERE id=?").run(now(), job.interview_id);
      }
    }
  } finally {
    processing = false;
  }
}

setInterval(() => {
  workQueue().catch(() => {});
}, 250).unref();

setInterval(() => {
  try {
    deleteExpired();
  } catch {
    // ignore cleanup tick errors
  }
}, 60 * 60 * 1000).unref();

setInterval(() => {
  const nowMs = Date.now();
  for (const [k, v] of emailLinkRate) if (v.at < nowMs - 15 * 60 * 1000) emailLinkRate.delete(k);
  for (const [k, v] of sessionCreation) if (v.at < nowMs - 10 * 60 * 1000) sessionCreation.delete(k);
  for (const [k, v] of groqHourlyRate) if (v.at < nowMs - 60 * 60 * 1000) groqHourlyRate.delete(k);
}, 10 * 60 * 1000).unref();

db.prepare("UPDATE jobs SET status='queued',stage='resuming' WHERE status='running'").run();

export async function handleApi(req, res, url) {
  try {
    const method = req.method || 'GET';
    const path = url.pathname;
    const ip = clientIp(req);

    if (path === '/api/health' && method === 'GET') {
      return json(res, 200, {
        ok: true,
        storage: 'sqlite',
        models: [...allowedGroqModels],
        server_groq_configured: Boolean(serverGroqKey()),
        replay_available: Boolean(loadSampleReplay()),
      });
    }

    if (path === '/api/session' && method === 'GET') {
      try {
        const user = owner(req);
        const session = db
          .prepare('SELECT expires_at FROM guest_sessions WHERE owner_id=? AND revoked_at IS NULL ORDER BY expires_at DESC LIMIT 1')
          .get(user);
        const account = db.prepare('SELECT email FROM users WHERE owner_id=?').get(user);
        return json(res, 200, { guest: !account, email: account?.email, expires_at: session?.expires_at });
      } catch {
        return json(res, 200, { guest: false });
      }
    }

    if (path === '/api/session' && method === 'POST') {
      const entry = sessionCreation.get(ip) || { at: Date.now(), count: 0 };
      if (Date.now() - entry.at > 600000) {
        entry.at = Date.now();
        entry.count = 0;
      }
      if (entry.count >= 30) {
        return json(res, 429, { error: 'Guest session limit reached. Try again later.' }, { 'retry-after': '600' });
      }
      entry.count++;
      sessionCreation.set(ip, entry);
      const token = randomBytes(32).toString('base64url');
      const user = randomUUID();
      const stamp = now();
      const expires = new Date(Date.now() + 30 * 86400000).toISOString();
      db.prepare('INSERT INTO guest_sessions(session_hash,owner_id,created_at,expires_at) VALUES(?,?,?,?)').run(
        digest(token),
        user,
        stamp,
        expires,
      );
      const secure = cookieSecurityFlag(req);
      return json(
        res,
        201,
        { guest: true, expires_at: expires },
        { 'set-cookie': `plumbline_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}` },
      );
    }

    if (path === '/api/auth/magic-link' && method === 'POST') {
      const guestOwner = owner(req);
      const input = await body(req);
      const email = String(input.email || '').trim().toLowerCase();
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json(res, 422, { error: 'Enter a valid email address.' });
      }
      if (!emailIsConfigured()) {
        return json(res, 503, {
          error:
            'Email sign-in is not configured on this server. Set SMTP_HOST, SMTP_USER, SMTP_PASSWORD, SMTP_FROM, and APP_ORIGIN, or continue as a guest.',
        });
      }
      const rateKey = digest(`${ip}:${email}`);
      const ipKey = digest(`${ip}:all`);
      const stampMs = Date.now();
      const ipRate = emailLinkRate.get(ipKey) || { at: stampMs, count: 0 };
      if (stampMs - ipRate.at > 15 * 60 * 1000) {
        ipRate.at = stampMs;
        ipRate.count = 0;
      }
      if (ipRate.count >= 20) {
        return json(res, 429, { error: 'Too many sign-in links requested from this network. Try again in 15 minutes.' }, { 'retry-after': '900' });
      }
      ipRate.count++;
      emailLinkRate.set(ipKey, ipRate);
      const rate = emailLinkRate.get(rateKey) || { at: stampMs, count: 0 };
      if (stampMs - rate.at > 15 * 60 * 1000) {
        rate.at = stampMs;
        rate.count = 0;
      }
      if (rate.count >= 5) {
        return json(res, 429, { error: 'Too many sign-in links requested for this address. Try again in 15 minutes.' }, { 'retry-after': '900' });
      }
      rate.count++;
      emailLinkRate.set(rateKey, rate);
      const existing = db.prepare('SELECT owner_id FROM users WHERE email=?').get(email);
      const target = existing?.owner_id || randomUUID();
      const token = randomBytes(32).toString('base64url');
      const stamp = now();
      const expires = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      db.prepare(
        'INSERT INTO magic_links(token_hash,owner_id,guest_owner_id,email,created_at,expires_at) VALUES(?,?,?,?,?,?)',
      ).run(digest(token), target, guestOwner, email, stamp, expires);
      try {
        await sendMagicLink(email, token);
        return json(res, 202, { sent: true, message: 'A one-time sign-in link is on its way. It expires in 15 minutes.' });
      } catch (e) {
        db.prepare('DELETE FROM magic_links WHERE token_hash=?').run(digest(token));
        process.stderr.write(
          `${JSON.stringify({ level: 'error', event: 'magic_link_delivery_failed', reason: String(e.message || 'unknown').slice(0, 160) })}\n`,
        );
        return json(res, 503, { error: 'The sign-in email could not be sent. Check server mail configuration and try again.' });
      }
    }

    if (path === '/api/auth/verify' && method === 'GET') {
      const token = String(url.searchParams.get('token') || '');
      if (token.length < 32 || token.length > 100) return json(res, 400, { error: 'This sign-in link is invalid.' });
      const tokenHash = digest(token);
      const link = db
        .prepare('SELECT * FROM magic_links WHERE token_hash=? AND used_at IS NULL AND expires_at>?')
        .get(tokenHash, now());
      if (!link) return json(res, 410, { error: 'This sign-in link has expired or was already used. Request a new one.' });
      const secure = cookieSecurityFlag(req);
      db.exec('BEGIN IMMEDIATE');
      try {
        const existing = db.prepare('SELECT owner_id FROM users WHERE email=?').get(link.email);
        const target = existing?.owner_id || link.owner_id;
        const stamp = now();
        if (!existing) {
          db.prepare('INSERT INTO users(owner_id,email,verified_at,created_at) VALUES(?,?,?,?)').run(target, link.email, stamp, stamp);
        }
        // Only migrate guest projects when the same browser session opens the link (prevents login-CSRF injection).
        let currentOwner = null;
        try {
          currentOwner = owner(req);
        } catch {
          currentOwner = null;
        }
        if (link.guest_owner_id !== target && currentOwner === link.guest_owner_id) {
          db.prepare('UPDATE projects SET owner_id=?,updated_at=? WHERE owner_id=?').run(target, stamp, link.guest_owner_id);
        }
        db.prepare('UPDATE guest_sessions SET revoked_at=? WHERE owner_id IN (?,?) AND revoked_at IS NULL').run(
          stamp,
          link.guest_owner_id,
          target,
        );
        const sessionToken = randomBytes(32).toString('base64url');
        const sessionExpiry = new Date(Date.now() + 30 * 86400000).toISOString();
        db.prepare('INSERT INTO guest_sessions(session_hash,owner_id,created_at,expires_at) VALUES(?,?,?,?)').run(
          digest(sessionToken),
          target,
          stamp,
          sessionExpiry,
        );
        db.prepare('UPDATE magic_links SET used_at=? WHERE token_hash=?').run(stamp, tokenHash);
        for (const item of db.prepare('SELECT id FROM projects WHERE owner_id=? AND deleted_at IS NULL').all(target)) {
          audit(item.id, link.email, 'email_sign_in', 'Email magic-link sign-in completed.');
        }
        db.exec('COMMIT');
        res.writeHead(303, {
          ...securityHeaders,
          location: process.env.APP_ORIGIN || '/',
          'cache-control': 'no-store',
          'set-cookie': `plumbline_session=${sessionToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`,
        });
        return res.end();
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }

    const user = owner(req);
    const actor = actorLabel(user);

    if (path === '/api/session' && method === 'DELETE') {
      db.prepare('UPDATE guest_sessions SET revoked_at=? WHERE owner_id=?').run(now(), user);
      const secure = cookieSecurityFlag(req);
      res.writeHead(204, {
        ...securityHeaders,
        'set-cookie': `plumbline_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`,
      });
      return res.end();
    }

    if (path === '/api/transcripts/preview' && method === 'POST') {
      const input = await body(req);
      try {
        const result = redactTranscript(String(input.text || ''));
        const parsed = parseTranscript(result.redacted);
        return json(res, 200, {
          redacted_text: result.redacted,
          redactions: result.count,
          turns: parsed.turns,
          malformed_lines: parsed.malformed,
          words: result.redacted.split(/\s+/).filter(Boolean).length,
        });
      } catch (e) {
        return json(res, 422, { error: e.message });
      }
    }

    if (path === '/api/projects' && method === 'GET') {
      const rows = db
        .prepare(
          `SELECT p.*,
            (SELECT COUNT(*) FROM interviews i WHERE i.project_id=p.id) AS interview_count,
            (SELECT COUNT(*) FROM claims c JOIN interviews i ON i.id=c.interview_id WHERE i.project_id=p.id) AS claim_count
           FROM projects p WHERE owner_id=? AND deleted_at IS NULL ORDER BY is_sample DESC, updated_at DESC`,
        )
        .all(user);
      return json(res, 200, {
        projects: rows.map((p) => ({
          id: p.id,
          name: p.name,
          is_sample: !!p.is_sample,
          created_at: p.created_at,
          updated_at: p.updated_at,
          retention_until: p.retention_until,
          interview_count: p.interview_count,
          claim_count: p.claim_count,
          sealed: !!p.sealed_at,
        })),
      });
    }

    if (path === '/api/projects' && method === 'POST') {
      const input = await body(req);
      if (typeof input.name !== 'string' || !input.name.trim()) {
        return json(res, 422, { error: 'Project name is required.' });
      }
      const id = createProject(user, input.name);
      audit(id, actor, 'project_created', input.name.trim().slice(0, 80));
      return json(res, 201, { project: projectDetail(projectOr404(id, user)) }, { location: `/api/projects/${id}` });
    }

    if (path === '/api/projects/sample' && method === 'POST') {
      const id = seedSample(user);
      return json(res, 201, { project: projectDetail(projectOr404(id, user)) });
    }

    const projectMatch = path.match(/^\/api\/projects\/([a-f0-9-]{36})(?:\/(.*))?$/i);
    if (projectMatch) {
      const [, projectId, resource = ''] = projectMatch;
      const project = projectOr404(projectId, user);

      if (!resource && method === 'GET') return json(res, 200, { project: projectDetail(project) });

      if (!resource && method === 'DELETE') {
        const queuedJobs = db.prepare('SELECT id FROM jobs WHERE project_id=?').all(projectId);
        for (const j of queuedJobs) pendingJobOpts.delete(j.id);
        db.prepare('DELETE FROM projects WHERE id=? AND owner_id=?').run(projectId, user);
        res.writeHead(204, securityHeaders);
        return res.end();
      }

      if (resource === 'hypotheses' && method === 'POST') {
        const input = await body(req);
        const rows = Array.isArray(input.hypotheses) ? input.hypotheses : [input];
        if (!rows.length || rows.length > 30) {
          return json(res, 422, { error: 'Add between one and 30 hypotheses.' });
        }
        for (const h of rows) {
          if (
            typeof h.statement !== 'string' ||
            !h.statement.trim() ||
            h.statement.length > 500 ||
            typeof h.prediction !== 'string' ||
            !h.prediction.trim() ||
            h.prediction.length > 500 ||
            !Number.isFinite(h.confidence) ||
            h.confidence < 0 ||
            h.confidence > 1
          ) {
            return json(res, 422, { error: 'Each hypothesis needs a statement, predicted outcome, and confidence from 0 to 1.' });
          }
        }
        addHypotheses(projectId, rows);
        db.prepare('UPDATE projects SET updated_at=? WHERE id=?').run(now(), projectId);
        audit(projectId, actor, 'hypothesis_added', `count=${rows.length}`);
        return json(res, 201, { project: projectDetail(projectOr404(projectId, user)) });
      }

      if (resource === 'seal' && method === 'POST') {
        try {
          return json(res, 200, { seal: sealProject(projectId, actor), project: projectDetail(projectOr404(projectId, user)) });
        } catch (e) {
          if (e.status === 409) return json(res, 409, { error: e.message });
          throw e;
        }
      }

      if (resource === 'verify-chain' && method === 'GET') {
        return json(res, 200, verifyHashChain(projectId));
      }

      if (resource === 'interviews' && method === 'POST') {
        if (!project.sealed_at) {
          return json(res, 409, { error: 'Seal at least one hypothesis before uploading interview evidence.' });
        }
        if (db.prepare('SELECT COUNT(*) AS n FROM hypotheses WHERE project_id=? AND sealed_seq IS NULL').get(projectId).n > 0) {
          return json(res, 409, { error: 'Seal the latest hypotheses before uploading interview evidence.' });
        }
        const input = await body(req);
        if (input.consent !== true) {
          return json(res, 422, { error: 'Confirm that participants consented to this analysis.' });
        }
        const label = String(input.label || 'Interview').trim().slice(0, 120) || 'Interview';
        const raw = String(input.text || '');
        if (!raw.trim()) return json(res, 422, { error: 'Transcript text is required.' });

        const requestedModel = String(input.model || 'openai/gpt-oss-20b');
        if (!allowedGroqModels.has(requestedModel)) {
          return json(res, 422, { error: 'Selected model is not on Plumbline’s open-weight allowlist.' });
        }
        const useLocal = input.use_local === true;
        const plantFakeQuote = input.plant_fake_quote === true;
        const byok = String(req.headers['x-groq-api-key'] || '').trim();
        if (byok.length > 300) return json(res, 422, { error: 'API key header is too long.' });
        if (byok && !useLocal && input.free_tier_confirmed !== true) {
          return json(res, 422, { error: 'Confirm that your Groq key uses a free-tier allocation with billing disabled.' });
        }

        const key = String(req.headers['idempotency-key'] || input.idempotency_key || randomUUID()).slice(0, 128);
        const duplicate = db.prepare('SELECT * FROM interviews WHERE project_id=? AND idempotency_key=?').get(projectId, key);
        if (duplicate) {
          const job = db.prepare('SELECT id FROM jobs WHERE interview_id=?').get(duplicate.id);
          return json(res, 202, { interview: duplicate, job_id: job?.id, duplicate: true });
        }

        let redacted;
        let parsed;
        try {
          redacted = redactTranscript(raw);
          parsed = parseTranscript(redacted.redacted);
        } catch (e) {
          return json(res, 422, { error: e.message });
        }

        let activeKey = '';
        let keySource = '';
        if (!useLocal) {
          if (byok) {
            activeKey = byok;
            keySource = 'byok';
          } else if (serverGroqKey()) {
            const budget = checkSharedGroqBudget(ip);
            if (!budget.ok) return json(res, 429, { error: budget.error });
            activeKey = serverGroqKey();
            keySource = 'server';
          }
        }

        const contentHash = digest(redacted.redacted);
        const interviewId = randomUUID();
        const jobId = randomUUID();
        const stamp = now();
        const wordCount = redacted.redacted.split(/\s+/).filter(Boolean).length;
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare(
            `INSERT INTO interviews(id,project_id,idempotency_key,label,redacted_text,content_hash,status,created_at,updated_at,word_count,malformed_lines,redaction_count,analysis_mode,rejected_quotes)
             VALUES(?,?,?,?,?,?,'queued',?,?,?,?,?,'pending',0)`,
          ).run(interviewId, projectId, key, label, redacted.redacted, contentHash, stamp, stamp, wordCount, parsed.malformed, redacted.count);
          const addTurn = db.prepare('INSERT INTO turns(interview_id,idx,speaker,body,is_question) VALUES(?,?,?,?,?)');
          for (const t of parsed.turns) addTurn.run(interviewId, t.idx, t.speaker, t.body, t.is_question ? 1 : 0);
          db.prepare(
            "INSERT INTO jobs(id,project_id,interview_id,idempotency_key,status,attempts,run_at,stage) VALUES(?,?,?,?,'queued',0,?,'queued')",
          ).run(jobId, projectId, interviewId, `${projectId}:${key}`, stamp);
          db.prepare('UPDATE projects SET updated_at=? WHERE id=?').run(stamp, projectId);
          audit(
            projectId,
            actor,
            'interview_uploaded',
            `interview=${label}; redactions=${redacted.count}; malformed=${parsed.malformed}; model=${activeKey ? requestedModel : 'local-rules'}`,
          );
          db.exec('COMMIT');
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
        pendingJobOpts.set(jobId, { key: activeKey, keySource, model: requestedModel, useLocal, plantFakeQuote });
        return json(
          res,
          202,
          {
            interview: { id: interviewId, label, status: 'queued', redactions: redacted.count, malformed_lines: parsed.malformed, word_count: wordCount },
            job_id: jobId,
          },
          { location: `/api/jobs/${jobId}` },
        );
      }

      if (resource === 'critique' && method === 'POST') {
        const input = await body(req);
        const byok = String(req.headers['x-groq-api-key'] || '').trim();
        if (byok && input.free_tier_confirmed !== true) {
          return json(res, 422, { error: 'Confirm that your Groq key uses a free-tier allocation with billing disabled.' });
        }
        let activeKey = '';
        let keySource = '';
        if (byok) {
          activeKey = byok;
          keySource = 'BYOK';
        } else if (serverGroqKey()) {
          const budget = checkSharedGroqBudget(ip);
          if (!budget.ok) return json(res, 429, { error: budget.error });
          activeKey = serverGroqKey();
          keySource = 'free tier';
        } else {
          return json(res, 503, { error: 'The devil’s-advocate critic requires a free-tier Groq key (in Settings or server env).' });
        }
        const detail = projectDetail(project);
        if (!detail.claims.length) {
          return json(res, 409, { error: 'Add and analyze at least one interview before running the critic agent.' });
        }
        const criticModel = 'openai/gpt-oss-120b';
        const result = await critiqueWithGroq(detail.hypotheses, detail.claims, detail.bias_audit, activeKey, criticModel);
        const stamp = now();
        const mode = `Groq ${keySource} · ${criticModel} · $0.00`;
        db.prepare(
          `INSERT INTO project_critiques(project_id,model,mode,competing_explanation,strongest_countercase,fragile_assumptions,disconfirming_experiment,next_question,created_at)
           VALUES(?,?,?,?,?,?,?,?,?)
           ON CONFLICT(project_id) DO UPDATE SET
             model=excluded.model, mode=excluded.mode, competing_explanation=excluded.competing_explanation,
             strongest_countercase=excluded.strongest_countercase, fragile_assumptions=excluded.fragile_assumptions,
             disconfirming_experiment=excluded.disconfirming_experiment, next_question=excluded.next_question, created_at=excluded.created_at`,
        ).run(
          projectId,
          criticModel,
          mode,
          result.critique.competing_explanation,
          result.critique.strongest_countercase,
          JSON.stringify(result.critique.fragile_assumptions || []),
          result.critique.disconfirming_experiment,
          result.critique.next_question,
          stamp,
        );
        db.prepare(
          'INSERT INTO llm_calls(project_id,interview_id,provider,model,role,tokens_in,tokens_out,latency_ms,created_at) VALUES(?,NULL,?,?,?,?,?,?,?)',
        ).run(
          projectId,
          'Groq',
          criticModel,
          'critic',
          result.usage?.prompt_tokens || 0,
          result.usage?.completion_tokens || 0,
          result.latency_ms || 0,
          stamp,
        );
        db.prepare('UPDATE projects SET updated_at=? WHERE id=?').run(stamp, projectId);
        audit(
          projectId,
          'worker',
          'critic_completed',
          `model=${criticModel}; tokens=${(result.usage?.prompt_tokens || 0) + (result.usage?.completion_tokens || 0)}; latency=${result.latency_ms}ms`,
        );
        return json(res, 200, { project: projectDetail(projectOr404(projectId, user)) });
      }

      if (resource === 'memo' && method === 'GET') {
        const detail = projectDetail(project);
        const pending = detail.claims.filter((c) => c.direction === 'Contradicts' && c.review === 'pending');
        if (pending.length) {
          return json(res, 409, { error: 'Review or dispute every contradiction before exporting.', pending: pending.length });
        }
        return json(res, 200, { markdown: makeMemo(detail) });
      }

      if (resource === 'mind' && method === 'POST') {
        const input = await body(req);
        const value = String(input.change_mind || '').trim();
        if (value.length > 2000) return json(res, 422, { error: 'Keep this note under 2,000 characters.' });
        db.prepare(
          'INSERT INTO project_notes(project_id,change_mind,updated_at) VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET change_mind=excluded.change_mind,updated_at=excluded.updated_at',
        ).run(projectId, value, now());
        db.prepare('UPDATE projects SET updated_at=? WHERE id=?').run(now(), projectId);
        audit(projectId, actor, 'change_mind_updated', `characters=${value.length}`);
        return json(res, 200, { change_mind: value });
      }

      if (resource === 'audit' && method === 'GET') {
        return json(res, 200, {
          events: db
            .prepare('SELECT actor,action,detail,created_at FROM audit_log WHERE project_id=? ORDER BY id DESC')
            .all(projectId),
        });
      }

      if (resource === 'disclosure' && method === 'GET') {
        const calls = db
          .prepare(
            `SELECT l.provider, l.model, l.role, l.tokens_in, l.tokens_out, l.latency_ms, l.created_at
             FROM llm_calls l
             LEFT JOIN interviews i ON i.id = l.interview_id
             WHERE l.project_id = ? OR i.project_id = ?
             ORDER BY l.id`,
          )
          .all(projectId, projectId);
        return json(res, 200, { calls, replay_meta: project.is_sample ? loadSampleReplay()?.meta || null : null });
      }
    }

    const jobMatch = path.match(/^\/api\/jobs\/([a-f0-9-]{36})(?:\/events)?$/i);
    if (jobMatch) {
      const jobId = jobMatch[1];
      const job = db
        .prepare(
          'SELECT j.*,p.owner_id,i.status AS interview_status FROM jobs j JOIN projects p ON p.id=j.project_id JOIN interviews i ON i.id=j.interview_id WHERE j.id=? AND p.owner_id=? AND p.deleted_at IS NULL',
        )
        .get(jobId, user);
      if (!job) return json(res, 404, { error: 'Job not found.' });
      if (path.endsWith('/events') && method === 'GET') {
        res.writeHead(200, {
          ...securityHeaders,
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        });
        res.write('retry: 1200\n\n');
        let alive = true;
        let last = '';
        let timer = null;
        const stop = () => {
          alive = false;
          if (timer) {
            clearInterval(timer);
            timer = null;
          }
        };
        const send = () => {
          if (!alive) return;
          const cur = db.prepare('SELECT status,stage,attempts,last_error FROM jobs WHERE id=?').get(jobId);
          if (!cur) {
            stop();
            res.end();
            return;
          }
          const data = JSON.stringify({ job_id: jobId, ...cur });
          if (data !== last) {
            res.write(`event: progress\ndata: ${data}\n\n`);
            last = data;
          }
          if (['complete', 'dead'].includes(cur.status)) {
            stop();
            res.end();
          }
        };
        send();
        if (alive) timer = setInterval(send, 500);
        req.on('close', stop);
        return;
      }
      if (method === 'GET') {
        return json(res, 200, {
          id: job.id,
          status: job.status,
          stage: job.stage,
          attempts: job.attempts,
          last_error: job.last_error,
          interview_status: job.interview_status,
        });
      }
    }

    const reviewMatch = path.match(/^\/api\/claims\/([a-f0-9-]{36})\/review$/i);
    if (reviewMatch && method === 'POST') {
      const input = await body(req);
      const claimId = reviewMatch[1];
      const claim = db
        .prepare(
          'SELECT c.*,i.project_id,p.owner_id FROM claims c JOIN interviews i ON i.id=c.interview_id JOIN projects p ON p.id=i.project_id WHERE c.id=? AND p.owner_id=? AND p.deleted_at IS NULL',
        )
        .get(claimId, user);
      if (!claim) return json(res, 404, { error: 'Evidence claim not found.' });
      if (!['pending', 'accepted', 'disputed'].includes(input.status)) {
        return json(res, 422, { error: 'Choose accept, dispute, or reset to pending.' });
      }
      const reason = String(input.reason || '').trim().slice(0, 2000);
      if (input.status === 'disputed' && reason.length < 10) {
        return json(res, 422, { error: 'A dispute reason must contain at least 10 characters.' });
      }
      const newDirection =
        input.direction && ['Supports', 'Contradicts', 'Neutral'].includes(input.direction) ? input.direction : claim.direction;
      db.prepare('UPDATE claims SET review_status=?, review_reason=?, direction=? WHERE id=?').run(
        input.status,
        input.status === 'disputed' ? reason : null,
        newDirection,
        claimId,
      );
      db.prepare('UPDATE projects SET updated_at=? WHERE id=?').run(now(), claim.project_id);
      audit(
        claim.project_id,
        actor,
        'claim_reviewed',
        `claim=${claimId.slice(0, 8)}; status=${input.status}; direction=${newDirection}; reason_chars=${reason.length}`,
      );
      return json(res, 200, { ok: true });
    }

    return json(res, 404, { error: 'Route not found.' });
  } catch (e) {
    if (!e.status || e.status >= 500) {
      process.stderr.write(
        `${JSON.stringify({ level: 'error', route: url.pathname, error: String(e.message || 'unknown').slice(0, 240) })}\n`,
      );
    }
    return json(res, e.status || 500, { error: e.status ? e.message : 'The request could not be completed.' });
  }
}

function makeMemo(project) {
  const hypotheses = project.hypotheses
    .map((h, i) => {
      const sens = h.score_excluding_disputed
        ? ` (excluding disputed: ${Math.round(h.score_excluding_disputed.mean * 100)}%)`
        : '';
      return `### ${i + 1}. ${h.statement}\n\n**Prediction:** ${h.prediction}  \n**Prior confidence:** ${Math.round(h.confidence * 100)}%  \n**Posterior:** ${Math.round(h.score.mean * 100)}%${sens} (95% credible interval ${Math.round(h.score.lower * 100)}–${Math.round(h.score.upper * 100)}%) · ${plural(h.score.evidence_count, 'claim')} across ${plural(h.score.interview_count, 'unique interview')}\n\n${h.score.insufficient ? 'Insufficient evidence for a directional conclusion.' : 'Evidence remains exploratory; review the source claims below.'}`;
    })
    .join('\n\n');
  const claims = project.claims
    .map(
      (c) =>
        `- **${c.direction} · ${c.kind} (${c.weight}×)** — ${c.label}\n  > “${c.quote}”\n  — ${c.interview_label}, turn ${c.turn_idx}; ${c.review}${c.reason ? `: ${c.reason}` : ''}`,
    )
    .join('\n');
  const contradictions =
    project.claims
      .filter((c) => c.direction === 'Contradicts')
      .map((c) => `- ${c.review === 'disputed' ? 'Founder dispute' : 'Accepted'}: “${c.quote}”${c.reason ? ` — ${c.reason}` : ''}`)
      .join('\n') || 'No contradictions found in the analyzed interviews.';
  const dropped = project.dropped_quotes.length
    ? project.dropped_quotes.map((d) => `- “${d.quote}” — ${d.reason} (${d.interview_label})`).join('\n')
    : 'None.';
  const critique = project.critique
    ? `## Devil’s-advocate critique (${project.critique.model})\n\n*${project.critique.mode}*\n\n- **Competing explanation:** ${project.critique.competing_explanation}\n- **Strongest counter-case:** ${project.critique.strongest_countercase}\n- **Fragile assumptions:**\n${project.critique.fragile_assumptions.map((a) => `  - ${a}`).join('\n')}\n- **Disconfirming experiment:** ${project.critique.disconfirming_experiment}\n- **Next-interview question:** “${project.critique.next_question}”`
    : '## Devil’s-advocate critique\n\nNot yet run. Run the optional `openai/gpt-oss-120b` critic pass from the Decision Memo.';
  const auditSummary = `Leading-question turns: ${project.bias_audit.leading_turns.length}. Pitch turns: ${project.bias_audit.pitch_turns.length}. Founder word ratio estimate: ${project.bias_audit.founder_word_ratio}%.`;
  const stampDate = String(project.updated_at || '').slice(0, 10);
  const sealLine = project.sealed
    ? `SHA-256 pre-registration chain head: \`${project.seal_head}\` (${plural(project.seal_seq, 'entry', 'entries')}, ${project.chain_status.verified ? 'verified' : 'FAILED VERIFICATION'}).`
    : 'Not sealed.';
  return `# Decision memo: ${project.name}\n\nSnapshot date: ${stampDate}. ${sealLine} This memo presents evidence and uncertainty; it does not recommend a pivot or persistence.\n\n## What we set out to learn\n\n${hypotheses || 'No hypotheses recorded.'}\n\n## Evidence ledger\n\n${claims || 'No verified claims are available.'}\n\n## Rejected / dropped quote proposals (${project.dropped_quotes.length})\n\n${dropped}\n\n## Contradictions and founder review\n\n${contradictions}\n\n${critique}\n\n## Interviewer bias audit\n\n${auditSummary}\n\n## What would change my mind\n\n${project.change_mind || 'No founder note recorded. Add a specific, observable result that would change the current view, then test it in a future interview.'}\n\n---\n\nEvidence classes and weights are fixed rules (Commitment 5×, Past behavior 3×, Preference 1×, Compliment 0.25×), capped at 5× per interview per direction. Quotes appear only after exact transcript verification. Small samples have wide uncertainty. This tool is not for legal, medical, or hiring decisions.`;
}

export function handler(req, res) {
  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    json(res, 400, { error: 'Invalid request URL or Host header.' });
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    json(res, 405, { error: 'Method not allowed.' });
    return;
  }
  let requested;
  try {
    requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  } catch {
    json(res, 400, { error: 'Malformed URL encoding.' });
    return;
  }
  const target = resolve(dist, requested);
  if (!target.startsWith(dist + sep) && target !== dist) {
    json(res, 400, { error: 'Invalid path.' });
    return;
  }
  let file = resolve(dist, 'index.html');
  try {
    if (existsSync(target) && statSync(target).isFile()) file = target;
  } catch {
    file = resolve(dist, 'index.html');
  }
  if (!existsSync(file)) {
    json(res, 503, { error: 'Frontend is not built. Run npm run build first.' });
    return;
  }
  const isHashedAsset = file.startsWith(resolve(dist, 'assets') + sep);
  res.writeHead(200, {
    ...securityHeaders,
    'content-type': mime[extname(file)] || 'application/octet-stream',
    'cache-control': isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(file);
  stream.on('error', () => {
    if (!res.headersSent) json(res, 500, { error: 'Unable to read static asset.' });
    else res.destroy();
  });
  stream.pipe(res);
}
