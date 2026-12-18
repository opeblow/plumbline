import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allowedGroqModels,
  analyzeBias,
  chunkTurns,
  enforceEvidenceGuard,
  extractLocalClaims,
  parseTranscript,
  redactTranscript,
  scoreHypothesis,
  verifyQuote,
} from '../server/analysis.mjs';

test('parses speaker turns and reports malformed leading lines', () => {
  const parsed = parseTranscript('unattributed note\nInterviewer: What happened?\nCustomer: I called three customers.');
  assert.equal(parsed.malformed, 1);
  assert.deepEqual(
    parsed.turns.map((t) => [t.idx, t.speaker, t.is_question]),
    [
      [1, 'Interviewer', true],
      [2, 'Customer', false],
    ],
  );
});

test('parses WebVTT speaker cues and ignores cue metadata', () => {
  const parsed = parseTranscript('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Customer>We called them yesterday.</v>');
  assert.equal(parsed.turns.length, 1);
  assert.equal(parsed.turns[0].speaker, 'Customer');
});

test('parses SRT speaker turns', () => {
  const parsed = parseTranscript(
    '1\n00:00:01,000 --> 00:00:02,000\nFounder: Tell me more.\n\n2\n00:00:02,000 --> 00:00:03,000\nCustomer: I changed the workflow.',
  );
  assert.equal(parsed.turns.length, 2);
  assert.equal(parsed.turns[1].body, 'I changed the workflow.');
});

test('rejects empty, oversized, and unparseable transcripts', () => {
  assert.throws(() => parseTranscript('  '), /empty/);
  assert.throws(() => parseTranscript('x'.repeat(2 * 1024 * 1024 + 1)), /2 MB/);
  assert.throws(() => parseTranscript('not a speaker turn'), /No speaker turns/);
});

test('redacts email, URL, phone, and preserves distinct speaker labels', () => {
  const result = redactTranscript(
    'Jane Doe: Email me at jane@example.com or https://example.com; call +1 (415) 555-0199.\nJohn Smith: On 2026-12-18 I replied.\nJane Doe: Thanks.',
  );
  assert.match(result.redacted, /^\[SPEAKER 1\]:/);
  assert.match(result.redacted, /\n\[SPEAKER 2\]: On 2026-12-18/);
  assert.match(result.redacted, /\n\[SPEAKER 1\]: Thanks\./);
  assert.doesNotMatch(result.redacted, /jane@example\.com|https:\/\/example\.com|415\) 555/);
  assert.equal(result.count, 6);
});

test('redacts WebVTT speaker tags with full names', () => {
  const result = redactTranscript('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Alice Smith>Hello there.</v>');
  assert.match(result.redacted, /<v \[SPEAKER 1\]>Hello there\.<\/v>/);
  assert.equal(result.count, 1);
});

test('quote verification returns the original source text and its highlight offsets', () => {
  const body = 'A customer said, “We\u2019re still using spreadsheets  every Friday.”';
  const result = verifyQuote([{ idx: 4, body }], "we're still using spreadsheets every friday", 4);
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

test('Mom-Test guard downgrades hypothetical would-pay from Commitment to Preference', () => {
  const guarded = enforceEvidenceGuard('I would totally pay for something like this if it saved me time.', 'Commitment');
  assert.equal(guarded.evidenceClass, 'Preference');
  assert.equal(guarded.downgraded, true);
  const realCommit = enforceEvidenceGuard('I can introduce you to two founders tomorrow.', 'Commitment');
  assert.equal(realCommit.evidenceClass, 'Commitment');
  assert.equal(realCommit.downgraded, false);
});

test('posterior calculation matches prior, is deterministic, caps per-interview weight, and supports excluding disputed claims', () => {
  const hypothesis = { id: 'h1', confidence: 0.5 };
  const baseline = scoreHypothesis(hypothesis, []);
  assert.deepEqual(scoreHypothesis(hypothesis, []), baseline);
  assert.equal(baseline.mean, 0.5);
  assert.ok(Math.abs(scoreHypothesis({ id: 'h2', confidence: 0.72 }, []).mean - 0.72) < 1e-6);

  const support = scoreHypothesis(hypothesis, [{ hypothesis_id: 'h1', direction: 'Supports', weight: 3, interview_id: 'i1' }]);
  const contradiction = scoreHypothesis(hypothesis, [
    { hypothesis_id: 'h1', direction: 'Contradicts', weight: 3, interview_id: 'i1', review: 'disputed' },
  ]);
  assert.ok(support.mean > baseline.mean);
  assert.ok(contradiction.mean < baseline.mean);
  assert.equal(
    scoreHypothesis(hypothesis, [{ hypothesis_id: 'h1', direction: 'Contradicts', weight: 3, interview_id: 'i1', review: 'disputed' }], {
      excludeDisputed: true,
    }).mean,
    baseline.mean,
  );
  // Three Past-behavior quotes (9× raw) from the same interview cap at 5×.
  const stacked = scoreHypothesis(hypothesis, [
    { hypothesis_id: 'h1', direction: 'Supports', weight: 3, interview_id: 'i1' },
    { hypothesis_id: 'h1', direction: 'Supports', weight: 3, interview_id: 'i1' },
    { hypothesis_id: 'h1', direction: 'Supports', weight: 3, interview_id: 'i1' },
  ]);
  assert.equal(stacked.alpha, 6);
  assert.equal(baseline.insufficient, true);
});

test('local extraction respects negative hypothesis framing, Mom-Test hypotheticals, stemming, and skips unrelated turns', () => {
  const hypotheses = [
    { id: 'h1', statement: 'Founders struggle to make time for customer interviews', prediction: 'Founders have no time for interviews' },
    { id: 'h3', statement: 'Founders will make warm introductions', prediction: 'Offer warm introductions' },
  ];
  const turns = [
    { idx: 1, speaker: 'Founder', body: 'We lose customer notes.', is_question: false },
    { idx: 2, speaker: 'Customer', body: 'I have not had time for formal interviews this quarter.', is_question: false },
    { idx: 3, speaker: 'Customer', body: 'I block two hours every Friday to call customers.', is_question: false },
    { idx: 4, speaker: 'Customer', body: 'I would pay for something like this if it saved me time.', is_question: false },
    { idx: 5, speaker: 'Customer', body: 'I can introduce you to our product lead.', is_question: false },
    { idx: 6, speaker: 'Customer', body: 'The weather is not sunny today.', is_question: false },
  ];
  const claims = extractLocalClaims(turns, hypotheses);
  const byTurn = new Map(claims.map((c) => [c.turn_idx, c]));
  assert.equal(byTurn.has(1), false);
  assert.equal(byTurn.has(6), false); // zero-overlap turn with "not" must not attach
  assert.equal(byTurn.get(2)?.direction, 'Supports');
  assert.equal(byTurn.get(3)?.direction, 'Contradicts');
  assert.equal(byTurn.get(4)?.evidence_class, 'Preference');
  assert.equal(byTurn.get(5)?.hypothesis_id, 'h3');
  assert.equal(byTurn.get(5)?.evidence_class, 'Commitment');
});

test('bias audit flags leading questions and infers interviewer after full-name redaction', () => {
  const redacted = redactTranscript("Alice Smith: Don't you think this is useful? Our product solves that?\nBob Jones: I did not use it.").redacted;
  const parsed = parseTranscript(redacted);
  const result = analyzeBias(parsed.turns);
  assert.deepEqual(result.leading_turns, [1]);
  assert.deepEqual(result.pitch_turns, [1]);
  assert.ok(result.founder_word_ratio > 0);
});

test('chunkTurns splits long transcripts on turn boundaries within budget', () => {
  const turns = Array.from({ length: 10 }, (_, i) => ({ idx: i + 1, speaker: 'Customer', body: 'a'.repeat(500) }));
  const chunks = chunkTurns(turns, 1200);
  assert.ok(chunks.length >= 5);
  assert.equal(chunks.flat().length, 10);
});

test('runtime model allowlist contains only the two declared open-weight models', () => {
  assert.deepEqual([...allowedGroqModels].sort(), ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
});
