import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

process.env.PLUMBLINE_DB = ':memory:';
process.env.NODE_ENV = 'test';
const { handler } = await import('../server/api.mjs');
const { db } = await import('../server/db.mjs');

test('guest discovery flow enforces seals, verifies claims, gates memo, isolates owners, and deletes projects', async t => {
  const server = createServer((req, res) => handler(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (path, options = {}) => fetch(origin + path, { redirect: 'manual', ...options });
  const jsonRequest = (path, method, cookie, value, headers = {}) => request(path, { method, headers: { cookie, 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) });

  const session = await request('/api/session', { method: 'POST' });
  assert.equal(session.status, 201);
  const cookie = session.headers.get('set-cookie').split(';')[0];

  const sampleResponse = await jsonRequest('/api/projects/sample', 'POST', cookie, {});
  assert.equal(sampleResponse.status, 201);
  const sample = (await sampleResponse.json()).project;
  assert.equal(sample.is_sample, true);
  assert.ok(sample.claims.length > 0);

  const lockedMemo = await request(`/api/projects/${sample.id}/memo`, { headers: { cookie } });
  assert.equal(lockedMemo.status, 409);
  const pending = sample.claims.filter(claim => claim.direction === 'Contradicts' && claim.review === 'pending');
  assert.ok(pending.length > 0);
  const shortDispute = await jsonRequest(`/api/claims/${pending[0].id}/review`, 'POST', cookie, { status: 'disputed', reason: 'No.' });
  assert.equal(shortDispute.status, 422);
  for (const [index, claim] of pending.entries()) {
    const result = await jsonRequest(`/api/claims/${claim.id}/review`, 'POST', cookie, index === 0
      ? { status: 'disputed', reason: 'This quote lacks context from the next interview turn.' }
      : { status: 'accepted' });
    assert.equal(result.status, 200);
  }
  const memo = await request(`/api/projects/${sample.id}/memo`, { headers: { cookie } });
  assert.equal(memo.status, 200);
  assert.match((await memo.json()).markdown, /What we learned|Evidence/i);

  const secondSession = await request('/api/session', { method: 'POST' });
  const otherCookie = secondSession.headers.get('set-cookie').split(';')[0];
  assert.equal((await request(`/api/projects/${sample.id}`, { headers: { cookie: otherCookie } })).status, 404);

  const created = await jsonRequest('/api/projects', 'POST', cookie, { name: 'Idempotent job flow' });
  const project = (await created.json()).project;
  const add = await jsonRequest(`/api/projects/${project.id}/hypotheses`, 'POST', cookie, { hypotheses: [{ statement: 'Founders struggle with onboarding delays.', prediction: 'Founders describe a recent onboarding delay.', confidence: 0.5 }] });
  assert.equal(add.status, 201);
  const transcript = 'Customer: Last week we spent five hours fixing the onboarding problem.';
  const headers = { 'idempotency-key': 'flow-check-001' };
  assert.equal((await jsonRequest(`/api/projects/${project.id}/interviews`, 'POST', cookie, { label: 'Sample', text: transcript, consent: true }, headers)).status, 409);
  assert.equal((await jsonRequest(`/api/projects/${project.id}/seal`, 'POST', cookie, {})).status, 200);
  const upload = await jsonRequest(`/api/projects/${project.id}/interviews`, 'POST', cookie, { label: 'Sample', text: transcript, consent: true }, headers);
  assert.equal(upload.status, 202);
  const queued = await upload.json();
  const duplicate = await jsonRequest(`/api/projects/${project.id}/interviews`, 'POST', cookie, { label: 'Sample', text: transcript, consent: true }, headers);
  assert.equal((await duplicate.json()).duplicate, true);

  const stream = await request(`/api/jobs/${queued.job_id}/events`, { headers: { cookie } });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  const reader = stream.body.getReader(); let collected = '', complete = false;
  for (let i = 0; i < 30 && !complete; i++) {
    const { value, done } = await reader.read(); if (done) break;
    collected += new TextDecoder().decode(value); complete = collected.includes('"status":"complete"');
  }
  await reader.cancel();
  assert.ok(complete, `SSE should publish job completion: ${collected}`);

  const detail = await (await request(`/api/projects/${project.id}`, { headers: { cookie } })).json();
  assert.equal(detail.project.interviews.length, 1, 'retrying the same idempotency key must not duplicate the interview');
  assert.ok(detail.project.claims.every(claim => detail.project.turns.some(turn => turn.interview_id === claim.interview_id && turn.idx === claim.turn_idx && turn.body.includes(claim.quote))));
  assert.ok((await request(`/api/projects/${sample.id}/audit`, { headers: { cookie } })).status === 200);
  assert.equal((await request(`/api/projects/${project.id}/disclosure`, { headers: { cookie } })).status, 200);
  assert.equal((await request(`/api/projects/${project.id}`, { method: 'DELETE', headers: { cookie } })).status, 204);
  assert.equal((await request(`/api/projects/${project.id}`, { headers: { cookie } })).status, 404);
});
