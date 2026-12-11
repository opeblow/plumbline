# Challenge rubric: requirements and evidence

This map separates shipped product behavior from proof that still needs a human study or deployment. See the PRD's six weighted judging criteria and FR list before making submission claims.

| Criterion | Weight | Product evidence in this repo | Evidence still needed |
| --- | ---: | --- | --- |
| Business value and time saved | 25% | End-to-end transcript-to-memo flow; [study protocol](evaluation.md) | Run counterbalanced stopwatch study with at least three participants; publish median, range, and accuracy. No result is claimed yet. |
| Human judgment by design | 20% | Pre-registration seal, contradictions-first ledger, mandatory accept/dispute reason, founder note, audit trail | Record the actual demo showing a founder override and memo record. |
| Agent design and reliability | 20% | Durable SQLite queue, idempotency key, retry/backoff, dead-letter status, restart recovery, source verifier, CI tests | CI tests do not yet include a process-kill/provider-failure end-to-end test or full labeled evaluation. Run and report a failure-injection demo. |
| Frugality and accessibility | 15% | BYOK, two-model allowlist, local fallback, token accounting, responsive light UI | No guest daily quota, provider quota dashboard, content-hash cache, or measured tokens-per-run report. Confirm free provider allocation at submission time. |
| User experience | 10% | Guest mode, bundled synthetic sample, guided checkpoints, no signup required for core flow | Run unaided tasks with at least three students/founders; publish methods and results. |
| Documentation and responsible AI | 10% | README, privacy notice, security policy, AI disclosure, risk/limit statements, test suite | Add labeled-evaluation failure cases after running the study; test the deployed security posture and obtain consent for demo material. |

## Product requirement status

| Requirement | Status |
| --- | --- |
| FR-1 guest, email magic link, bundled sample | Implemented; email delivery requires operator SMTP configuration |
| FR-2 pre-registration and append-only SHA-256 chain | Implemented; current automated tests do not independently audit every tamper scenario |
| FR-3 TXT/MD/VTT/SRT parsing | Implemented; parser tests cover speaker turns and representative VTT/SRT samples |
| FR-4 PII redaction preview | Implemented for common emails, URLs, phones, and speaker-label names; not comprehensive NLP redaction |
| FR-5/6 structured proposals and source quote verification | Implemented; source match is deterministic and normalized; fuzzy fallback is not implemented |
| FR-7 evidence weights and posterior intervals | Implemented; deterministic math test included; no independent statistical review published |
| FR-8 contradictions first | Implemented in ledger ordering |
| FR-9 contradiction export gate | Implemented; gate status reads persisted review state |
| FR-10 Markdown/PDF memo and highlighted source link | Implemented |
| FR-11 SSE and resumable queue | Implemented with polling fallback; worker kill test remains to be run in CI |
| FR-12 project deletion and 30-day cleanup | Implemented in app database; backup/provider copies may have separate retention |
| FR-13/14 interviewer audit and next-question coaching | Implemented; detector agreement and human utility remain unevaluated |
| FR-15 quota dashboard | Partial: call/token records are disclosed; remaining provider daily budget/health is not available from this app |
| FR-16 transient BYOK | Implemented for the optional Groq flow |
| FR-17/18/19 P2 local Ollama, themes, calibration | Not implemented; P2 was explicitly the cut-first tier |

## Submission items outside the codebase

The PRD says the challenge needs a team of 2-4 college students and a public Devpost entry. Those are entrant responsibilities; repository automation cannot establish team eligibility. Before submission, verify challenge rules, licensing/IP, school affiliation, current provider terms, public repository access, and the final deadline on the official challenge page. Prepare a <=3-minute captioned demo, architecture image, free judge path, AI disclosure, time-saved report, and responsible-AI section. Do not claim studies until they are run.
