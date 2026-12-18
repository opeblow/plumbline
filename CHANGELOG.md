# Changelog

All notable changes to Plumbline are documented here.

## 1.1.0 — 2026-12-18

### Added
- **Two-pass agent pipeline:** wired `openai/gpt-oss-120b` as a second-pass devil’s-advocate critic (`POST /api/projects/:id/critique`) receiving only verified quotes, sealed priors, and bias counts (and made both `20b` and `120b` selectable extractors).
- **Recorded Groq live replay (`server/sample-replay.json`):** replaced heuristic sample seeding with a verified, real-Groq capture (4 calls, 3,124 in / 1,341 out tokens, 4.94 s, `$0.00`; 7/7 verified quotes, 1/1 planted fake quote dropped, 2 PII redactions, 1 leading/pitching bias flag). Opening the sample incurs `0` live calls.
- **Dropped-quotes inspector & “Plant a fake quote” demo toggle:** rejected quotes are stored in `dropped_quotes` and rendered in the Evidence Ledger so judges can verify hallucination rejection live.
- **Real SHA-256 chain verification (`verifyHashChain` & `GET /api/projects/:id/verify-chain`):** recomputes every commit digest against stored hypotheses instead of assuming integrity.
- **Mom-Test guard (`enforceEvidenceGuard`):** deterministically downgrades hypothetical `"I would pay"` phrasing from `Commitment (5×)` to `Preference (1×)`.
- **Optional rate-limited server `GROQ_API_KEY` + BYOK free-tier confirmation checkbox** for zero-key hosted demos (`DEMO_GROQ_LIMIT_PER_HOUR`, `DEMO_GROQ_DAILY_CAP`).
- **Transcript chunking (`chunkTurns`)** at ≤ 14,000 chars and `max_completion_tokens` caps to stay within Groq’s 8,000 TPM free tier, plus exponential backoff retries on `429`/`5xx`.
- **Per-interview 5× weight cap**, exact-prior Beta-Binomial calibration, and *excluding disputed* sensitivity readout.
- **Claim review undo & direction override** (`pending` / `accepted` / `disputed`).
- **HTTP security headers** (`CSP`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`), proxy-aware IP rate limiting (`TRUST_PROXY`), hash URL routing, `render.yaml` blueprint, MIT `LICENSE`, and `docs/DEVPOST_SUBMISSION.md`.

### Fixed
- **Three remote server crashes:** wrapped `new URL` and `decodeURIComponent` in `try/catch` (`400`), checked `statSync().isFile()` before streaming static assets (fixes `EISDIR` on `/assets`), and attached stream error listeners.
- **PDF print gate bypass:** disabled `Print / save PDF` while contradictions are pending and hid `.memo-body` in `@media print` when locked (showing a locked-export notice instead).
- **Redaction accuracy:** preserved distinct speaker identities (`[SPEAKER 1]`, `[SPEAKER 2]`), redacted WebVTT `<v Name>` tags, stopped redacting ISO dates (`YYYY-MM-DD`) as `[PHONE]`, and inferred redacted interviewers for bias auditing.
- **Local fallback heuristics:** fixed negative-framing polarity, stopped attaching zero-overlap `"not"` turns to Hypothesis 1, checked hypotheticals before `Commitment`, and improved stemming.
- **UI & API bugs:** fixed `NaN%` quote match rate, stale `Overview` contradiction counter, `?` mojibake in audit log, inverted breadcrumb chevron, pluralization, auto-fetching calls in `Download AI disclosure`, client-side idempotency key stability, `Secure` cookie HTTPS detection, `nextQuestion` prioritizing untested hypotheses, byte-identical memo date, `deleteExpired()` hot-path writes, `pendingKeys` cleanup on deletion, non-root `USER node` in `Dockerfile`, and moved `vite` to `devDependencies`.
- **Code readability:** formatted minified-looking source files (`src/App.tsx`, `src/styles.css`, `server/api.mjs`, `index.html`, `tsconfig.json`) with Prettier.

## 1.0.0 — 2026-12-11

- Initial MVP with React + TypeScript UI, Node HTTP API, SQLite schema, pre-registration SHA-256 chain, deterministic quote verification, contradiction export gate, optional SMTP magic links, optional Groq BYOK, and CI/CodeQL workflows.
