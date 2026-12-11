import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBias, allowedGroqModels, extractLocalClaims, parseTranscript, redactTranscript, scoreHypothesis, verifyQuote } from '../server/analysis.mjs';

test('parses speaker turns and reports malformed leading lines', () => {
  const parsed = parseTranscript('unattributed note\nInterviewer: What happened?\nCustomer: I called three customers.');
  assert.equal(parsed.malformed, 1);
  assert.deepEqual(parsed.turns.map(t => [t.idx, t.speaker, t.is_question]), [[1, 'Interviewer', true], [2, 'Customer', false]]);
});

test('parses WebVTT speaker cues and ignores cue metadata', () => {
  const parsed = parseTranscript('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Customer>We called them yesterday.</v>');
  assert.equal(parsed.turns.length, 1);
  assert.equal(parsed.turns[0].speaker, 'Customer');
});

test('parses SRT speaker turns', () => {
  const parsed = parseTranscript('1\n00:00:01,000 --> 00:00:02,000\nFounder: Tell me more.\n\n2\n00:00:02,000 --> 00:00:03,000\nCustomer: I changed the workflow.');
  assert.equal(parsed.turns.length, 2);
  assert.equal(parsed.turns[1].body, 'I changed the workflow.');
});

test('rejects empty, oversized, and unparseable transcripts', () => {
  assert.throws(() => parseTranscript('  '), /empty/);
  assert.throws(() => parseTranscript('x'.repeat(2 * 1024 * 1024 + 1)), /2 MB/);
  assert.throws(() => parseTranscript('not a speaker turn'), /No speaker turns/);
});

test('redacts email, URL, phone, and full-name speaker labels', () => {
  const result = redactTranscript('Jane Doe: Email me at jane@example.com or https://example.com; call +1 (415) 555-0199.');
  assert.match(result.redacted, /^\[SPEAKER\]:/);
  assert.doesNotMatch(result.redacted, /jane@example\.com|https:\/\/example\.com|415\) 555/);
  assert.equal(result.count, 4);
});

test('quote verification returns the original source text and its highlight offsets', () => {
  const body = 'A customer said, “We\u2019re still using spreadsheets  every Friday.”';
  const result = verifyQuote([{ idx: 4, body }], 'we\'re still using spreadsheets every friday', 4);
  assert.ok(result);
  assert.equal(result.quote, 'We\u2019re still using spreadsheets  every Friday');
  assert.equal(body.slice(result.start, result.end), result.quote);
});

test('quote verifier rejects invented and wrong-turn quotes', () => {
  const turns = [{ idx: 1, body: 'We called three customers last week.' }];
  assert.equal(verifyQuote(turns, 'We called ten customers last week.', 1), null);
  assert.equal(verifyQuote(turns, 'We called three customers last week.', 2), null);
});

test('quote matching tolerates punctuation and whitespace normalization only', () => {
  const turn = { idx: 1, body: '“We shipped it.”  Then we measured.' };
  const result = verifyQuote([turn], 'we shipped it then', 1);
  assert.equal(result, null);
  assert.ok(verifyQuote([turn], 'We shipped it.', 1));
});

test('posterior calculation is deterministic and moves with evidence direction', () => {
  const hypothesis = { id: 'h1', confidence: 0.5 };
  const baseline = scoreHypothesis(hypothesis, []);
  assert.deepEqual(scoreHypothesis(hypothesis, []), baseline);
  const support = scoreHypothesis(hypothesis, [{ hypothesis_id: 'h1', direction: 'Supports', weight: 3, interview_id: 'i1' }]);
  const contradiction = scoreHypothesis(hypothesis, [{ hypothesis_id: 'h1', direction: 'Contradicts', weight: 3, interview_id: 'i1' }]);
  assert.ok(support.mean > baseline.mean);
  assert.ok(contradiction.mean < baseline.mean);
  assert.equal(baseline.insufficient, true);
});

test('local extraction uses interviewee turns and skips irrelevant turns', () => {
  const hypotheses = [{ id: 'h1', statement: 'Founders lose interview notes', prediction: 'Notes are hard to find' }];
  const turns = [{ idx: 1, speaker: 'Founder', body: 'We lose customer notes.', is_question: false }, { idx: 2, speaker: 'Customer', body: 'I lose notes after customer interviews.', is_question: false }, { idx: 3, speaker: 'Customer', body: 'The weather is sunny.', is_question: false }];
  const claims = extractLocalClaims(turns, hypotheses);
  assert.equal(claims.length, 1);
  assert.equal(claims[0].turn_idx, 2);
});

test('bias audit flags leading questions and product pitching', () => {
  const result = analyzeBias([
    { idx: 1, speaker: 'Founder', body: "Don't you think this is useful? Our product solves that.", is_question: true },
    { idx: 2, speaker: 'Customer', body: 'I did not use it.', is_question: false },
  ]);
  assert.deepEqual(result.leading_turns, [1]);
  assert.deepEqual(result.pitch_turns, [1]);
  assert.ok(result.founder_word_ratio > 0);
});

test('runtime model allowlist contains only the two declared open-weight models', () => {
  assert.deepEqual([...allowedGroqModels].sort(), ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
});
