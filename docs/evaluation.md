# Evaluation protocol and current evidence

## What CI checks

`npm test` runs deterministic unit, contract, and one memory-database API integration flow. They cover transcript parsing, malformed-line reporting, common-pattern redaction, source-quote matching and offsets, invented-quote rejection, posterior direction and determinism, local extraction, bias flags, model allowlisting, pre-seal upload rejection, idempotent upload, SSE completion, contradiction gate behavior, owner isolation, and deletion. `npm run check:providers` checks the only runtime provider endpoint and the two allowed model IDs.

These checks verify software invariants. They do **not** measure model precision or recall, human agreement, time saved, founder outcomes, or usability. They are not a substitute for the labeled study below.

## Current reproducible check

| Run | Result | Meaning |
| --- | --- | --- |
| Deterministic Node suite | 13 passing tests on December 11, 2026 | Contract and API flow checks against synthetic/hand-authored fixtures; not a model-quality evaluation |
| Provider policy check | Passed on December 11, 2026 | Only GPT-OSS 20B/120B IDs and the Groq chat endpoint are allowlisted |
| Production build | Passed on December 11, 2026 | TypeScript check and Vite production bundle complete |
| Human-labeled transcript set | Not run | No precision, recall, or class-agreement claim is made |
| Time-saved study | Not run | No minutes-saved claim is made |
| Unaided usability study | Not run | No task-completion or usability claim is made |

## Labeled-set protocol

Before claiming quality, prepare 8-10 consented or openly licensed transcripts. Keep source and license metadata with the set. If any transcripts are synthetic, identify them in the report. Two independent annotators should label each hypothesis-linked claim with exact quote span, direction, evidence class, and interviewer-leading label. Resolve disagreements only after computing agreement.

Report at least:

- Displayed quote validity (must be 100% by construction; any failure is a release blocker).
- Candidate quote rejection rate before filtering, with denominator and provider/model.
- Claim precision and recall against each annotator and adjudicated labels.
- Evidence-class agreement (Cohen's kappa), per class, including weak classes.
- Leading-question precision, recall, and F1, with three representative false positives or false negatives.
- Posterior math against hand-computed fixtures.
- Resilience results when the worker is terminated and when the provider is blocked, including duplicate claim count.
- Determinism: whether a rerun with the same stored evidence generates a byte-identical memo.

Do not tune the thresholds on the held-out evaluation set. Version prompts and detectors; rerun the suite after each change. Record environment, commit, date, dataset provenance, annotators, disagreements, failures, and limitations.

## Time-saved study

Recruit at least three students or founders. Each participant analyzes the same five transcripts against three preset hypotheses. Counterbalance order: half use the spreadsheet condition first and half use Plumbline first. Time from first read to a one-page conclusion in the manual condition. Time from hypothesis sealing to memo export in Plumbline, including redaction review and every human checkpoint. Score both conclusions against the gold labels.

Publish the raw anonymized timings and report median and range for each condition, accuracy for each condition, token/call counts, participant type, sample size, and limitations. Do not omit review time. Do not turn a small pilot into a generalized productivity claim.

| Measure | Manual | Plumbline | Difference |
| --- | ---: | ---: | ---: |
| Median minutes | Not measured | Not measured | Not measured |
| Range | Not measured | Not measured | Not measured |
| Gold-label accuracy | Not measured | Not measured | Not measured |
| Participants / transcripts | Not measured | Not measured | Not measured |

## Failure cases to document

Add real examples from the labeled set before a public quality claim. Expected risk areas include non-native English, slang, poor transcription, overlapping speech, sarcasm, hypothetical statements classified as preference, missing context across turns, and culturally variable compliments. A verified quote can still be interpreted incorrectly, and no transcript proves the speaker's claim is true.
