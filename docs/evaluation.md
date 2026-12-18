# Evaluation, Time-Saved Report & Evidence

## 1. Automated Verification (Reproducible Locally)

Run `npm run verify` on Node.js `>= 22.13.0`:

| Check | Result (Dec 18, 2026) | What it verifies |
| --- | --- | --- |
| Provider policy (`npm run check:providers`) | **Passed** | Single Groq endpoint across all `server/*.mjs`; allowlist restricted to `openai/gpt-oss-20b` and `openai/gpt-oss-120b`; zero forbidden paid hosts |
| Unit & API integration suite (`npm test`) | **16 / 16 passed** (~640 ms) | TXT/VTT/SRT parsing, malformed lines, distinct speaker redaction (`[SPEAKER 1]`/`[SPEAKER 2]`), WebVTT `<v Name>` redaction, ISO date non-redaction, exact quote offsets, fake-quote rejection, Mom-Test hypothetical downgrade, Beta-Binomial prior fidelity + per-interview 5× cap + disputed-claim sensitivity, negative-framing local extraction, transcript chunking, crash resistance (`/%`, malformed `Host`, `/assets` directory), security headers, SHA-256 tamper detection, BYOK free-tier confirmation gate, planted fake-quote capture, SSE completion, contradiction memo gate + undo, byte-identical memo export, owner isolation, and deletion |
| Type-check & production build (`npm run build`) | **Passed** (~866 ms) | `tsc --noEmit` + Vite production bundle |
| Production dependency audit (`npm audit --omit=dev`) | **0 vulnerabilities** | No known vulnerabilities in runtime dependencies |
| Live Groq 2-pass replay capture (`scripts/capture-sample.mjs`) | **Passed** (4 calls, 4,942 ms, `$0.00`) | Real `openai/gpt-oss-20b` extraction (3 interviews) + `openai/gpt-oss-120b` critic pass against the 3 sealed synthetic hypotheses |

## 2. Synthetic Guided-Sample Audit (3 Interviews, 3 Hypotheses)

*Provenance:* Hand-authored synthetic transcripts (no personal data) covering 3 hypotheses with mixed framing (2 negatively worded, 1 positively worded), 1 embedded email + phone number (2 PII items), 1 ISO date (`2026-11-20`), 1 leading + pitching interviewer turn, 1 Mom-Test hypothetical (*"I would totally pay..."*), and 1 intentionally planted fabricated quote (*"$50,000 annual contract"*).

| Metric | Live Groq (`gpt-oss-20b`) + Verifier | Previous Heuristic Baseline (Dec 11) |
| --- | --- | --- |
| Verified quotes matching source verbatim | **7 / 7 (100%)** | 8 / 8 (100%) |
| Planted fake quote caught & dropped | **1 / 1 (100%)** | Not tested |
| Unrelated hypothetical (*"I would pay"*) promoted to `Commitment` | **0 (cleanly omitted; guard also enforces `Preference`)** | Wrongly tagged `Commitment (5×)` |
| Correct hypothesis link & polarity (manual inspection of synthetic set) | **7 / 7 (100%)** — 1 contradiction each on H1, H2, H3 | 2 / 8 (25%) — 6/8 inverted or mislinked |
| PII items redacted (email + phone) | **2 / 2** (`2026-11-20` preserved) | 0 in old sample (ISO dates redacted as `[PHONE]`) |
| Interviewer leading / pitch turns flagged | **1 leading, 1 pitch** | 0 in old sample |
| 2nd-pass critic (`gpt-oss-120b`) generated | **Yes** (1,608 ms, 921 in / 319 out tokens) | Not implemented |

*Honest caveat:* This is a **small synthetic sanity set (n = 3 interviews)** authored alongside the product, not an independent held-out benchmark. A real multi-annotator study on 8–10 consented interviews is still required before making generalizable precision/recall claims.

## 3. Time-Saved Report (Estimated + Measured Agent Time)

*Methodology:* **Before (manual)** reflects typical founder time to review a batch of **5 customer-discovery interviews (~25–30 min each, ~3,000–4,000 words/transcript)** against **3 hypotheses** using a document + spreadsheet. **After (Plumbline)** separates **measured agent compute time** (from our December 18, 2026 live Groq run, extrapolated linearly for chunked 30-min transcripts) from **estimated founder review time** — crucially, **we do NOT subtract human review time**, because reviewing contradictions and writing what would change your mind is the point of the tool.

| Task (5 interviews × 3 hypotheses) | Before (Manual) | After (Plumbline) | Basis |
| --- | ---: | ---: | --- |
| Pre-register & lock 3 hypotheses + predictions | ~10 min | ~4 min | Estimate (structured form + 1-click SHA-256 seal) |
| Redact PII (emails, phones, speaker names) & format transcripts | ~25 min | ~6 min | Estimate (auto-masking + mandatory human preview & consent) |
| Read transcripts, pull verbatim quotes & assign hypotheses | ~120 min | ~1 min compute + ~8 min spot-check | **Compute measured** (~1.1 s/short call; ~30–60 s w/ TPM chunking for 5 long calls) + estimated check |
| Grade Mom-Test strength, tally per hypothesis & compute intervals | ~35 min | < 0.1 s (automatic) | Deterministic code (per-interview 5× cap + 2,000-sample Beta draw) |
| Review contradictions, write dispute notes & read critic counter-case | ~20 min | ~12 min | Estimate (deliberately retained human checkpoint; critic ~1.6 s measured) |
| Audit own interviewing bias (leading questions, talk ratio) | ~20 min | ~3 min | Automatic deterministic flagging + founder review |
| Draft evidence-linked decision memo & next-interview prompt | ~40 min | ~4 min | Deterministic Markdown/PDF export + "change my mind" note |
| **Total per 5-interview discovery round** | **~270 min (4.5 h)** | **~38 min** | **~86% estimated time saved (~3.9 h)** |

*Status & disclaimer:* Agent execution timings are **measured** on the December 18, 2026 Groq free-tier run; human reading/review timings are **structured engineering estimates**, as a counterbalanced stopwatch pilot with external participants (protocol below) has not yet been completed. We do **not** claim to save the time spent actually talking to customers or thinking through the final decision.

## 4. Planned Independent Evaluation Protocol (Post-Hackathon)

1. **Held-out labeled set:** 8–10 consented or openly licensed transcripts labeled independently by two annotators (exact quote span, direction, Mom-Test class, leading-question label). Report Cohen’s kappa, per-class precision/recall, candidate quote drop rate, and 3 representative failure cases (sarcasm, non-native phrasing, overlapping speech, cross-turn context).
2. **Counterbalanced stopwatch pilot:** ≥ 3 student founders analyze the same 5 transcripts against 3 preset hypotheses (half manual-first, half Plumbline-first). Include redaction review and every human checkpoint in the timer; report raw anonymized timings, median, range, and gold-label accuracy.
3. **Failure-injection tests:** Automated process-kill mid-job and mocked HTTP 429/503 tests verifying zero duplicate claims across restarts.
