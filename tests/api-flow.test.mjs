import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';

process.env.PLUMBLINE_DB = ':memory:';
process.env.NODE_ENV = 'test';
process.env.GROQ_API_KEY = '';
const { handler } = await import('../server/api.mjs');
const { db } = await import('../server/db.mjs');

test('guest discovery flow enforces seals, verifies chain & quotes, gates memo, rejects bad URLs, isolates owners, and deletes projects', async (t) => {
  const server = createServer((req, res) => handler(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (path, options = {}) => fetch(origin + path, { redirect: 'manual', ...options });
  const jsonRequest = (path, method, cookie, value, headers = {}) =>
    request(path, { method, headers: { cookie, 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) });

  // Health & security headers
  const healthRes = await request('/api/health');
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.server_groq_configured, false);

  // Malformed URL & directory path must not crash the server
  const badUrl = await request('/%E0%A4%A');
  assert.equal(badUrl.status, 400);
  let badHostStatus = 0;
  handler(
    { url: '/', method: 'GET', headers: { host: 'bad:host:port' } },
    {
      writeHead(code) {
        badHostStatus = code;
      },
      end() {},
    },
  );
  assert.equal(badHostStatus, 400);
  const assetsDir = await request('/assets');
  assert.ok([200, 404, 503].includes(assetsDir.status));

  const session = await request('/api/session', { method: 'POST' });
  assert.equal(session.status, 201);
  const cookie = session.headers.get('set-cookie').split(';')[0];

  // Sample project loads with verified chain, contradictions, redactions, bias flags, and dropped quote
  const sampleResponse = await jsonRequest('/api/projects/sample', 'POST', cookie, {});
  assert.equal(sampleResponse.status, 201);
  const sample = (await sampleResponse.json()).project;
  assert.equal(sample.is_sample, true);
  assert.equal(sample.chain_status.verified, true);
  assert.ok(sample.claims.length >= 6);
  assert.ok(sample.interviews.some((i) => i.redaction_count >= 2));
  assert.ok(sample.bias_audit.leading_turns.length >= 1);
  if (health.replay_available) {
    assert.ok(sample.dropped_quotes.length >= 1);
    assert.ok(sample.critique?.strongest_countercase);
  }

  // Memo locked until all contradictions reviewed
  const lockedMemo = await request(`/api/projects/${sample.id}/memo`, { headers: { cookie } });
  assert.equal(lockedMemo.status, 409);
  const pending = sample.claims.filter((claim) => claim.direction === 'Contradicts' && claim.review === 'pending');
  assert.ok(pending.length >= 2);
  const shortDispute = await jsonRequest(`/api/claims/${pending[0].id}/review`, 'POST', cookie, { status: 'disputed', reason: 'No.' });
  assert.equal(shortDispute.status, 422);

  for (const [index, claim] of pending.entries()) {
    const result = await jsonRequest(
      `/api/claims/${claim.id}/review`,
      'POST',
      cookie,
      index === 0
        ? { status: 'disputed', reason: 'This quote lacks context from the next interview turn.' }
        : { status: 'accepted' },
    );
    assert.equal(result.status, 200);
  }

  // Sensitivity score computed for hypothesis with disputed claim
  const reviewedSample = (await (await request(`/api/projects/${sample.id}`, { headers: { cookie } })).json()).project;
  const disputedHyp = reviewedSample.hypotheses.find((h) => h.id === pending[0].hypothesis_id);
  assert.ok(disputedHyp.score_excluding_disputed);

  // Memo unlocked and byte-identical on consecutive calls
  const memo1 = await request(`/api/projects/${sample.id}/memo`, { headers: { cookie } });
  assert.equal(memo1.status, 200);
  const md1 = (await memo1.json()).markdown;
  assert.match(md1, /SHA-256 pre-registration chain head/i);
  assert.match(md1, /Evidence ledger/i);
  const md2 = (await (await request(`/api/projects/${sample.id}/memo`, { headers: { cookie } })).json()).markdown;
  assert.equal(md1, md2);

  // Undo review re-locks the memo
  assert.equal((await jsonRequest(`/api/claims/${pending[0].id}/review`, 'POST', cookie, { status: 'pending' })).status, 200);
  assert.equal((await request(`/api/projects/${sample.id}/memo`, { headers: { cookie } })).status, 409);

  // Owner isolation
  const secondSession = await request('/api/session', { method: 'POST' });
  const otherCookie = secondSession.headers.get('set-cookie').split(';')[0];
  assert.equal((await request(`/api/projects/${sample.id}`, { headers: { cookie: otherCookie } })).status, 404);

  // Custom project: pre-seal enforcement, BYOK free-tier confirmation, planted fake quote, idempotency, SSE, tamper detection
  const created = await jsonRequest('/api/projects', 'POST', cookie, { name: 'Idempotent job flow' });
  const project = (await created.json()).project;
  const add = await jsonRequest(`/api/projects/${project.id}/hypotheses`, 'POST', cookie, {
    hypotheses: [{ statement: 'Founders struggle with onboarding delays.', prediction: 'Founders describe a recent onboarding delay.', confidence: 0.5 }],
  });
  assert.equal(add.status, 201);
  const transcript = 'Customer: Last week we struggled with five hours fixing the onboarding problem.';
  const headers = { 'idempotency-key': 'flow-check-001' };
  assert.equal(
    (await jsonRequest(`/api/projects/${project.id}/interviews`, 'POST', cookie, { label: 'Sample', text: transcript, consent: true }, headers)).status,
    409,
  );
  assert.equal((await jsonRequest(`/api/projects/${project.id}/seal`, 'POST', cookie, {})).status, 200);

  // BYOK key without free_tier_confirmed must be rejected
  assert.equal(
    (
      await jsonRequest(
        `/api/projects/${project.id}/interviews`,
        'POST',
        cookie,
        { label: 'Sample', text: transcript, consent: true },
        { 'idempotency-key': 'byok-check', 'x-groq-api-key': 'test-byok-placeholder-without-billing-flag' },
      )
    ).status,
    422,
  );

  // Upload with planted fake quote
  const upload = await jsonRequest(
    `/api/projects/${project.id}/interviews`,
    'POST',
    cookie,
    { label: 'Sample', text: transcript, consent: true, use_local: true, plant_fake_quote: true },
    headers,
  );
  assert.equal(upload.status, 202);
  const queued = await upload.json();
  const duplicate = await jsonRequest(
    `/api/projects/${project.id}/interviews`,
    'POST',
    cookie,
    { label: 'Sample', text: transcript, consent: true, use_local: true },
    headers,
  );
  assert.equal((await duplicate.json()).duplicate, true);

  const stream = await request(`/api/jobs/${queued.job_id}/events`, { headers: { cookie } });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  const reader = stream.body.getReader();
  let collected = '';
  let complete = false;
  for (let i = 0; i < 30 && !complete; i++) {
    const { value, done } = await reader.read();
    if (done) break;
    collected += new TextDecoder().decode(value);
    complete = collected.includes('"status":"complete"');
  }
  await reader.cancel();
  assert.ok(complete, `SSE should publish job completion: ${collected}`);

  const detail = (await (await request(`/api/projects/${project.id}`, { headers: { cookie } })).json()).project;
  assert.equal(detail.interviews.length, 1);
  assert.ok(detail.dropped_quotes.length >= 1, 'planted fake quote must be captured in dropped_quotes');
  assert.ok(
    detail.claims.every((claim) =>
      detail.turns.some((turn) => turn.interview_id === claim.interview_id && turn.idx === claim.turn_idx && turn.body.includes(claim.quote)),
    ),
  );

  // Tamper detection: modifying a sealed hypothesis directly in SQLite fails chain verification
  db.prepare('UPDATE hypotheses SET statement=? WHERE project_id=?').run('Tampered after sealing!', project.id);
  const verifyRes = await (await request(`/api/projects/${project.id}/verify-chain`, { headers: { cookie } })).json();
  assert.equal(verifyRes.verified, false);
  assert.match(verifyRes.reason, /changed after sealing/i);

  assert.equal((await request(`/api/projects/${sample.id}/audit`, { headers: { cookie } })).status, 200);
  assert.equal((await request(`/api/projects/${project.id}/disclosure`, { headers: { cookie } })).status, 200);
  assert.equal((await request(`/api/projects/${project.id}`, { method: 'DELETE', headers: { cookie } })).status, 204);
  assert.equal((await request(`/api/projects/${project.id}`, { headers: { cookie } })).status, 404);
});
