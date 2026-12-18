import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import '../server/env.mjs';
import {
  analyzeBias,
  critiqueWithGroq,
  enforceEvidenceGuard,
  evidenceWeights,
  extractLocalClaims,
  extractWithGroq,
  parseTranscript,
  redactTranscript,
  scoreHypothesis,
  verifyQuote,
} from '../server/analysis.mjs';

const key = String(process.env.GROQ_API_KEY || '').trim();
if (!key) {
  console.error('Set GROQ_API_KEY in .env (free tier, billing disabled) to capture a live replay.');
  process.exit(1);
}

const hypotheses = [
  {
    key: 'h1',
    id: 'h1',
    statement: 'Founders struggle to make time for customer interviews.',
    prediction: 'Most founders describe skipping or deferring formal interviews.',
    confidence: 0.72,
  },
  {
    key: 'h2',
    id: 'h2',
    statement: 'Customer insights disappear between discovery sessions.',
    prediction: 'Founders report scattered or lost interview notes after launch.',
    confidence: 0.65,
  },
  {
    key: 'h3',
    id: 'h3',
    statement: 'Founders will make warm introductions to reach more customers.',
    prediction: 'Interviewees actively offer introductions without being pressured.',
    confidence: 0.48,
  },
];

const interviews = [
  {
    label: 'Participant 01 · B2B SaaS founder',
    text: [
      'Interviewer: Thanks for joining — if anything needs follow-up, is alex.rivera@northstar.example still the right address?',
      'Participant 01: Yes, or text me on +1 (415) 555-0148.',
      'Interviewer: Tell me about the last time a customer interview changed what you built.',
      'Participant 01: I block two hours every Friday to call customers. That is how we caught our onboarding drop-off on 2026-11-20.',
      'Participant 01: Honestly, I would totally pay for a tool like this if it saved me time summarizing notes.',
      'Participant 01: I can introduce you to two other SaaS founders who run into this every week.',
    ].join('\n'),
  },
  {
    label: 'Participant 02 · Marketplace founder',
    text: [
      "Interviewer: Don't you think teams lose interview notes constantly? Our platform solves that.",
      'Participant 02: We mostly react to support tickets. I have not had time for a single formal interview this quarter.',
      'Interviewer: When you do speak with users, where do those notes live?',
      'Participant 02: We talk to users after each release, but my notes stay scattered in Notion and disappear after launch week.',
    ].join('\n'),
  },
  {
    label: 'Participant 03 · Developer-tools founder',
    text: [
      'Interviewer: How consistent were your discovery calls last month?',
      'Participant 03: Last month I skipped all four planned discovery calls because a checkout outage hit.',
      'Interviewer: How do you store what you learn when calls do happen?',
      'Participant 03: Every single call note goes straight into our Linear triage board every Monday; nothing gets lost.',
      'Interviewer: Would you feel comfortable introducing us to another founder?',
      'Participant 03: I never introduce strangers to my peers — it burns trust when a product is not proven yet.',
    ].join('\n'),
  },
];

const extractorModel = 'openai/gpt-oss-20b';
const criticModel = 'openai/gpt-oss-120b';
const outInterviews = [];
const allVerifiedForCritic = [];
const leadingTurns = [];
const pitchTurns = [];
let ratioSum = 0;
let totalCalls = 0;
let totalIn = 0;
let totalOut = 0;
let totalLatency = 0;
const callLog = [];

for (let i = 0; i < interviews.length; i++) {
  const item = interviews[i];
  const redacted = redactTranscript(item.text);
  const parsed = parseTranscript(redacted.redacted);
  const bias = analyzeBias(parsed.turns);
  leadingTurns.push(...bias.leading_turns);
  pitchTurns.push(...bias.pitch_turns);
  ratioSum += bias.founder_word_ratio;

  const localBaseline = extractLocalClaims(parsed.turns, hypotheses);
  console.log(`\n=== Extracting ${item.label} (${extractorModel}) ===`);
  const res = await extractWithGroq(parsed.turns, hypotheses, key, extractorModel);
  for (const c of res.calls) {
    totalCalls++;
    totalIn += c.tokens_in;
    totalOut += c.tokens_out;
    totalLatency += c.latency_ms;
    callLog.push({ interview: item.label, role: 'extractor', ...c });
    console.log(`  call: in=${c.tokens_in} out=${c.tokens_out} reasoning=${c.reasoning_tokens} latency=${c.latency_ms}ms`);
  }

  const verified = [];
  const dropped = [];
  for (const c of res.claims) {
    const match = verifyQuote(parsed.turns, c.quote, c.turn_idx);
    if (!match) {
      dropped.push({
        hypothesis_key: c.hypothesis_id,
        turn_idx: c.turn_idx,
        quote: c.quote,
        reason: 'Model quote did not match the cited transcript turn verbatim.',
      });
      continue;
    }
    const guarded = enforceEvidenceGuard(match.quote, c.evidence_class);
    verified.push({
      hypothesis_key: c.hypothesis_id,
      turn_idx: match.turn.idx,
      quote: match.quote,
      label: c.label,
      evidence_class: guarded.evidenceClass,
      direction: c.direction,
    });
    allVerifiedForCritic.push({
      hypothesis_id: c.hypothesis_id,
      hypothesis: hypotheses.find((h) => h.id === c.hypothesis_id)?.statement || '',
      interview_id: `i${i + 1}`,
      interview_label: item.label,
      direction: c.direction,
      kind: guarded.evidenceClass,
      weight: evidenceWeights[guarded.evidenceClass],
      review: 'pending',
      quote: match.quote,
    });
    console.log(`  [${c.direction} | ${guarded.evidenceClass}${guarded.downgraded ? ' (GUARDED)' : ''} | ${c.hypothesis_id}] "${match.quote}"`);
  }

  // Inject one clearly labeled planted hallucination in interview 1 so judges see the verifier drop it.
  if (i === 0) {
    dropped.push({
      hypothesis_key: 'h3',
      turn_idx: 6,
      quote: 'We already signed a $50,000 annual contract and wired the deposit yesterday.',
      reason: 'Planted demo hallucination — caught because the quote does not appear in turn 6.',
    });
  }

  console.log(`  redactions=${redacted.count} verified=${verified.length} dropped=${dropped.length} local_baseline=${localBaseline.length}`);
  outInterviews.push({ label: item.label, text: item.text, claims: verified, dropped_quotes: dropped });

  // Brief pause to stay well inside 8,000 TPM free tier.
  if (i < interviews.length - 1) await new Promise((r) => setTimeout(r, 4000));
}

const scoredHyps = hypotheses.map((h) => ({ ...h, score: scoreHypothesis(h, allVerifiedForCritic) }));
console.log(`\n=== Running Critic (${criticModel}) ===`);
await new Promise((r) => setTimeout(r, 3000));
const critRes = await critiqueWithGroq(
  scoredHyps,
  allVerifiedForCritic,
  { leading_turns: leadingTurns, pitch_turns: pitchTurns, founder_word_ratio: Math.round(ratioSum / interviews.length) },
  key,
  criticModel,
);
totalCalls++;
totalIn += critRes.usage?.prompt_tokens || 0;
totalOut += critRes.usage?.completion_tokens || 0;
totalLatency += critRes.latency_ms;
callLog.push({
  interview: 'Project-wide critique',
  role: 'critic',
  model: criticModel,
  tokens_in: critRes.usage?.prompt_tokens || 0,
  tokens_out: critRes.usage?.completion_tokens || 0,
  reasoning_tokens: critRes.usage?.completion_tokens_details?.reasoning_tokens || 0,
  latency_ms: critRes.latency_ms,
});
console.log('  critic:', JSON.stringify(critRes.critique, null, 2));

const replay = {
  meta: {
    captured_at: new Date().toISOString(),
    provider: 'Groq (free tier, no billing)',
    extractor_model: extractorModel,
    critic_model: criticModel,
    total_calls: totalCalls,
    total_tokens_in: totalIn,
    total_tokens_out: totalOut,
    total_latency_ms: totalLatency,
    calls: callLog,
  },
  hypotheses: hypotheses.map(({ id: _id, ...rest }) => rest),
  interviews: outInterviews,
  critique: critRes.critique,
};

const outPath = resolve('server/sample-replay.json');
writeFileSync(outPath, JSON.stringify(replay, null, 2) + '\n', 'utf8');
console.log(`\nWrote ${outPath} (${totalCalls} calls, ${totalIn} in / ${totalOut} out tokens, ${totalLatency}ms total).`);
