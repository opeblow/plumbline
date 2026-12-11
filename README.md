<div align="center">

# Plumbline

### Validate. Verify. Build with confidence.

Turn customer interviews into traceable evidence, review counter-signals, and decide what to learn next.

[![CI workflow](https://img.shields.io/badge/CI-GitHub_Actions-2088FF?logo=githubactions&logoColor=white)](.github/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-22.13%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Storage](https://img.shields.io/badge/Storage-SQLite-003B57?logo=sqlite&logoColor=white)](https://sqlite.org/)
[![Runtime AI](https://img.shields.io/badge/Runtime_AI-Optional%20BYOK-9A7025)](docs/ai-disclosure.md)

<br/>
<img src="docs/images/landing.png" alt="Plumbline light landing page with a customer discovery workspace preview" width="920" />
</div>

> Plumbline is designed to make confirmation bias harder: register a prediction first, check every quote against its source, review contradictions, and keep decisions with the founder.

## Table of contents

- [Why Plumbline](#why-plumbline)
- [Product tour](#product-tour)
- [Discovery workflow](#discovery-workflow)
- [Quick start](#quick-start)
- [Docker Compose](#docker-compose)
- [Email sign-in](#email-sign-in)
- [Optional model-assisted extraction](#optional-model-assisted-extraction)
- [Architecture](#architecture)
- [API overview](#api-overview)
- [Deployment and operations](#deployment-and-operations)
- [Privacy and responsible AI](#privacy-and-responsible-ai)
- [Verification and evaluation](#verification-and-evaluation)
- [Challenge rubric map](#challenge-rubric-map)
- [Known limitations](#known-limitations)
- [Repository layout](#repository-layout)
- [Contributing](#contributing)
- [Policies and documents](#policies-and-documents)
- [Demo recording outline](#demo-recording-outline)
- [Hackathon submission checklist](#hackathon-submission-checklist)
- [Acknowledgements and licensing](#acknowledgements-and-licensing)

## Why Plumbline

Founders interview customers and then tend to remember comments that support what they already wanted to build. Plumbline keeps the original belief, source quote, counter-evidence, and uncertainty visible in one decision trail.

It is not an autonomous founder or a pivot recommender. It does not contact participants, make product decisions, or take external actions. It organizes evidence for a person to review.

## Product tour

All screenshots use the bundled synthetic sample. The sample is illustrative and is not customer research.

| View | What it shows |
| --- | --- |
| [Landing page](docs/images/landing.png) | Light product introduction, three-step workflow, privacy cues, and evidence preview. |
| [Project overview](docs/images/overview.png) | Hypothesis posteriors and intervals, interview activity, verified-claim counts, and next-interview focus. |
| [Hypothesis register](docs/images/hypotheses.png) | Expected outcomes, prior confidence, sealed predictions, and SHA-256 chain head. |
| [Interview library](docs/images/interviews.png) | Parsed and redacted interviews, analysis status, and source-turn access. |
| [Evidence ledger](docs/images/evidence-ledger.png) | Contradictions first, verified quote text, evidence class and weight, and founder review actions. |
| [Decision memo](docs/images/decision-memo.png) | Predictions, uncertainty, linked source quotes, founder audit, and the contradiction export gate. |
| [Settings and disclosure](docs/images/settings.png) | Privacy and retention controls, optional BYOK, model usage, audit history, and deletion. |

### Landing page

The public page uses a light paper palette with restrained gold accents. The workspace preview uses the real product's evidence vocabulary; no dark theme or decorative AI gradients.

<p align="center"><img src="docs/images/landing.png" alt="Landing page showing the light theme and evidence-workspace preview" width="920" /></p>

### Project overview and hypothesis register

The overview keeps uncertainty beside the recorded hypotheses. Posterior values summarize weighted evidence; they are not a product-market-fit verdict. New predictions are sealed before the app accepts interview evidence.

<p align="center"><img src="docs/images/overview.png" alt="Sample project overview showing hypotheses, intervals, and interview activity" width="920" /></p>
<p align="center"><img src="docs/images/hypotheses.png" alt="Hypothesis register with sealed predictions and chain status" width="920" /></p>

### Interviews, evidence, and memo

Interview upload includes a redaction preview and consent checkpoint. The evidence ledger ranks contradictions first. The memo stays locked until each contradiction is accepted or disputed with a written reason.

<p align="center"><img src="docs/images/interviews.png" alt="Interview library showing analysis status and transcript records" width="920" /></p>
<p align="center"><img src="docs/images/evidence-ledger.png" alt="Contradictions-first ledger with verified source excerpts" width="920" /></p>
<p align="center"><img src="docs/images/decision-memo.png" alt="Decision memo with source links, uncertainty, and review gate" width="920" /></p>

### Settings and disclosure

Model calls and measured tokens are recorded per project when the provider returns successfully. Guest mode and local deterministic analysis work without SMTP or a model key.

<p align="center"><img src="docs/images/settings.png" alt="Settings with model disclosure, project audit trail, and deletion controls" width="920" /></p>

## Discovery workflow

1. **Start as a guest.** Open the sample without an account or create a private project.
2. **Pre-register.** Add a hypothesis, expected outcome, and prior confidence; seal it into an append-only SHA-256 chain.
3. **Review and redact.** Paste or upload TXT, MD, VTT, or SRT (up to 2 MB). Preview redactions and confirm consent before submit.
4. **Analyze.** Use local rules or optionally provide your own Groq key. A durable job queue reports progress over SSE with polling fallback.
5. **Verify and weigh.** Candidate quotes must match the specified transcript turn. Invalid quotes are dropped and counted. Fixed weights feed deterministic Beta-Binomial posterior intervals.
6. **Challenge evidence.** Contradictions appear first. Accept or dispute each; disputes require a written reason.
7. **Plan the next conversation.** Review interviewer-bias flags and the next-interview prompt targeting uncertainty.
8. **Export and retain control.** Export Markdown or print to PDF. Source links open highlighted transcript text. Delete a project or let it expire after 30 days.

## Quick start

Requirements: Node.js 22.13 or later, npm, and write access for `data/plumbline.sqlite`.

```sh
npm ci
npm run dev
```

Open the Vite URL printed in the terminal (normally `http://localhost:5173`). The development command starts the API on port 8787 and proxies `/api`. Select **Explore a guided sample** to inspect a finished illustrative ledger without signup or a provider key.

### Verify locally

```sh
npm run verify
```

This checks the provider policy, runs deterministic tests, type-checks, and builds the production assets. To serve that build, run `npm run build` then `npm run api` and open `http://localhost:8787`.

## Docker Compose

The Compose file runs the architecture implemented here: one Node process, SQLite, and a persistent Docker volume. It does not start PostgreSQL or Redis because the current app does not use them.

```sh
docker compose up --build
```

Open `http://localhost:8787`. To enable email, copy `.env.example` to `.env`, configure SMTP, and set `APP_ORIGIN=http://localhost:8787`. For public deployment, configure TLS at a reverse proxy and use the public origin.

## Email sign-in

Guest access always works. To enable one-time email links, copy `.env.example` to `.env` and configure `APP_ORIGIN`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM`. Links expire after 15 minutes, are single-use, and transfer current guest projects to the verified account. Without SMTP, the UI explains that email sign-in is unavailable.

## Optional model-assisted extraction

Plumbline does not ship a shared model key. If you choose model extraction, use your own key and confirm the provider allocation is free with billing disabled. Plumbline cannot inspect your plan or quota. The key stays in browser and queued-job memory and is not written to SQLite or application logs.

The only runtime endpoint is Groq's OpenAI-compatible chat endpoint, restricted to `openai/gpt-oss-20b` and `openai/gpt-oss-120b`. The provider receives redacted turns and hypotheses and may apply its own retention terms. Local deterministic rules run without a key or after provider failure. See [AI Disclosure](docs/ai-disclosure.md) and [Privacy](PRIVACY.md).

## Architecture

The API, worker loop, and SQLite storage run in one Node process. Jobs are persistent and retryable, but this is a single-instance design, not the PRD's proposed distributed PostgreSQL/Redis deployment.

```mermaid
flowchart LR
  Browser[React + TypeScript] -->|Same-origin session| API[Node HTTP API]
  API --> DB[(SQLite: projects, claims, jobs, audit)]
  API --> Worker[Durable in-process worker]
  Worker -->|Optional redacted text + BYOK| Groq[Groq model API]
  Worker -->|Verify quotes and score locally| DB
  API -->|SSE + polling fallback| Browser
  API --> SMTP[Optional SMTP]
```

See [Architecture and data flow](docs/architecture.md) for the pipeline, trust boundaries, and scaling notes.

<p align="center"><img src="docs/images/architecture.svg" alt="Plumbline architecture from the browser through the API, SQLite queue, worker, verifier, and optional providers" width="920" /></p>

## API overview

The API is same-origin and JSON-based. Protected routes require a valid session cookie. Foreign or unknown project IDs are returned as not found.

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | Basic health, SQLite storage mode, and allowed model IDs. |
| `GET /api/session`, `POST /api/session`, `DELETE /api/session` | Inspect, create, or revoke a browser session. |
| `POST /api/auth/magic-link`, `GET /api/auth/verify` | Request and consume an optional email sign-in link. |
| `GET/POST /api/projects`, `POST /api/projects/sample` | List/create owner-scoped projects or create the bundled sample. |
| `GET/DELETE /api/projects/:id` | Read or delete a project and dependent records. |
| `POST /api/projects/:id/hypotheses`, `POST /api/projects/:id/seal` | Append predictions and seal a hash-chain entry. |
| `POST /api/transcripts/preview`, `POST /api/projects/:id/interviews` | Preview redaction or queue an idempotent interview analysis. |
| `GET /api/jobs/:id`, `GET /api/jobs/:id/events` | Poll or stream job progress. |
| `POST /api/claims/:id/review` | Accept or dispute a claim. |
| `GET /api/projects/:id/memo`, `POST /api/projects/:id/mind` | Export a gate-checked memo or save the founder's change-mind note. |
| `GET /api/projects/:id/audit`, `GET /api/projects/:id/disclosure` | Inspect audit history and recorded provider calls. |

The client contract and server handlers are the source of truth; this table is a reader's overview, not a generated OpenAPI schema.

## Deployment and operations

The current supported deployment is one app instance on persistent local storage. Before exposing it publicly, configure TLS, secure environment secrets, SMTP (if using accounts), persistent encrypted backups, monitoring, and restore/deletion procedures. See [docs/deployment.md](docs/deployment.md). The app has a basic `/api/health` route, not a full monitoring or alerting service.

## Privacy and responsible AI

- Consent is required before interview submission.
- Common email, URL, phone, and full-name speaker-label patterns are redacted before persistence or model calls. Detection is incomplete: names in transcript sentences and other identifiers can remain. Inspect the preview.
- Only redacted text and parsed turns are stored. The original draft stays in the browser until submission or tab close.
- Model output is a proposal. Deterministic code verifies, weighs, and scores; founders review contradictions.
- A quote matching its source does not prove the interpretation is correct or the speaker told the truth.
- The app does not recommend a pivot, contact participants, or take external actions.
- Projects expire after 30 days and can be deleted immediately. Backups and provider records may have separate retention.
- Not for medical, legal, hiring, or other high-stakes decisions.

Read [PRIVACY.md](PRIVACY.md), [SECURITY.md](SECURITY.md), and [AI Disclosure](docs/ai-disclosure.md) before using real interviews.

## Verification and evaluation

`npm test` includes 13 deterministic tests for parsing, common redactions, source-quote verification and highlight offsets, fake-quote rejection, posterior determinism, local extraction, bias flags, model allowlisting, and a memory-database API flow through sealing, idempotent upload, SSE completion, contradiction review, ownership isolation, and deletion. CI also checks provider policy, builds the product, audits production dependencies, scans for secrets, and runs CodeQL.

These checks do not measure model precision/recall, human agreement, time saved, or usability. The labeled transcript evaluation, time-saved study, and unaided usability study have not been run; no quality or productivity result is claimed. See [docs/evaluation.md](docs/evaluation.md).

## Challenge rubric map

The HETIC PRD weights business/time saved (25%), human judgment (20%), agent reliability (20%), frugality/accessibility (15%), user experience (10%), and documentation/responsible AI (10%). [docs/rubric-map.md](docs/rubric-map.md) maps implementation evidence and remaining human validation. Participant studies, labeled evaluation, and worker/provider failure-injection results remain to be run before claiming those outcomes.

## Known limitations

- Single Node process with SQLite/local disk; no PostgreSQL RLS, Redis, shared scheduler, distributed quota service, or horizontal scaling.
- Pattern-based PII redaction misses some identifiers.
- Quote matching uses normalized exact substring matching; the PRD's bounded fuzzy fallback is not implemented.
- No content-hash model cache, quota-aware scheduler, guest daily budget, provider quota dashboard, or circuit breaker.
- Local extraction and bias flags are simple, unvalidated heuristics. Slang, poor transcription, sarcasm, context gaps, and cultural differences can degrade results.
- No user study, labeled model evaluation, independent security review, or production penetration test has been completed.
- Email sign-in requires SMTP. Hosted multi-tenant operation needs more operational controls.
- P2 features (Ollama, theme clustering, and calibration scoreboard) are not implemented.

## Repository layout

```text
plumbline/
├── .github/                  # CI, CodeQL, Dependabot, issue and PR templates
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   └── config.yml
│   ├── workflows/
│   │   ├── ci.yml
│   │   └── codeql.yml
│   ├── dependabot.yml
│   └── pull_request_template.md
├── docs/                     # Architecture, evaluation, AI disclosure, rubric, screenshots
│   ├── images/
│   │   ├── architecture.svg
│   │   ├── decision-memo.png
│   │   ├── evidence-ledger.png
│   │   ├── hypotheses.png
│   │   ├── interviews.png
│   │   ├── landing.png
│   │   ├── overview.png
│   │   └── settings.png
│   ├── ai-disclosure.md
│   ├── architecture.md
│   ├── demo-script.md
│   ├── deployment.md
│   ├── evaluation.md
│   └── rubric-map.md
├── public/                   # Static favicon
│   └── favicon.svg
├── scripts/                  # Dev launcher and provider policy check
│   ├── check-providers.mjs
│   └── dev.mjs
├── server/                   # Node API, SQLite storage, analysis, optional SMTP
│   ├── analysis.mjs
│   ├── api.mjs
│   ├── db.mjs
│   ├── email.mjs
│   └── env.mjs
├── src/                      # React UI, typed API client, styles
│   ├── api.ts
│   ├── App.tsx
│   ├── main.tsx
│   └── styles.css
├── tests/                    # Deterministic analysis and API-flow tests
│   ├── analysis.test.mjs
│   └── api-flow.test.mjs
├── .dockerignore
├── .env.example
├── .gitignore
├── CHANGELOG.md
├── CODE_OF_CONDUCT.md
├── CONTRIBUTING.md
├── compose.yaml
├── Dockerfile
├── index.html
├── package-lock.json
├── package.json
├── PRIVACY.md
├── README.md
├── SECURITY.md
├── server.mjs                # HTTP server and built frontend
├── tsconfig.json
└── vite.config.ts
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Preserve owner-scoped access, transcript privacy, verified quotes, visible uncertainty, and founder control. Never commit real interview data or keys.

## Policies and documents

- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)
- [Privacy Notice](PRIVACY.md)
- [AI Disclosure](docs/ai-disclosure.md)
- [Architecture and data flow](docs/architecture.md)
- [Evaluation protocol and current evidence](docs/evaluation.md)
- [Challenge rubric map](docs/rubric-map.md)
- [Deployment and operations](docs/deployment.md)
- [Demo recording outline](docs/demo-script.md)
- [Changelog](CHANGELOG.md)
- [Environment configuration](.env.example)

## Demo recording outline

[docs/demo-script.md](docs/demo-script.md) contains a three-minute, captioned walkthrough. It prioritizes the product's differentiator: sealed predictions, redaction review, verified quotes, contradictions, and the founder checkpoint. It is a plan; a video still needs to be recorded.

## Hackathon submission checklist

Repository work does not complete the human or Devpost submission. The PRD says a 2-4 person college-student team is required and calls for a public repo, guest sample, architecture visual, captioned demo of at most three minutes, AI disclosure, responsible-AI section, and measured time-saved report. Confirm official rules, IP/licensing, affiliation requirements, provider terms, and the deadline with HETIC/Devpost.

- [ ] Confirm eligible 2-4 person team and affiliations.
- [ ] Make the repository public and replace repository URL placeholders after publishing.
- [ ] Test the deployed judge path in a clean browser without signup or paid keys.
- [ ] Run and publish the labeled transcript evaluation and failure examples.
- [ ] Run and publish the counterbalanced time-saved study, including review time.
- [ ] Run unaided task completion with at least three participants.
- [ ] Record a captioned three-minute demo showing the full contradiction gate.
- [ ] Confirm current free-tier terms and disclose calls/tokens from the live run.
- [ ] Verify consent and remove secrets from transcripts, screenshots, and video.
- [ ] Submit early and follow the official challenge rules.

## Acknowledgements and licensing

Plumbline follows the supplied HETIC challenge PRD. The guided interview examples are synthetic. The implementation uses React, TypeScript, Vite, Node.js, SQLite, Lucide, and optional Nodemailer SMTP.

No `LICENSE` file has been selected. GitHub's default copyright applies and reuse is not granted until the owner selects a license. Check hackathon IP rules before choosing a license or publishing participant-created content.
