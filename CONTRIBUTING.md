# Contributing to Plumbline

Thanks for helping improve Plumbline. Contributions should preserve the product's central promise: claims remain tied to source text, uncertainty stays visible, and people make the decisions.

## Before you start

- Read the [README](README.md), [Privacy Notice](PRIVACY.md), [Security Policy](SECURITY.md), and [Architecture](docs/architecture.md).
- For a large or behavior-changing proposal, open an issue first so the product contract can be discussed.
- Never add real interview transcripts, personal information, credentials, provider keys, or private user data to an issue, test fixture, screenshot, or commit.

## Local setup

Requirements: Node.js 22.13 or later and npm.

```sh
git clone https://github.com/opeblow/plumbline.git
cd plumbline
npm ci
Copy-Item .env.example .env # PowerShell; optional email settings
npm run dev
```

The app uses SQLite at `data/plumbline.sqlite` by default. Guest mode works without SMTP. Email sign-in needs the optional SMTP settings described in `.env.example`.

## Change workflow

1. Create a focused branch from `main`.
2. Make the smallest coherent change and add or update deterministic tests for behavior that can be tested without external services.
3. Run `npm run verify` before opening a pull request.
4. Update the README or relevant policy docs when behavior, data flow, provider use, deployment, or known limitations change.
5. For UI changes, include a screenshot using synthetic sample data and describe the viewport.
6. Open a pull request using the repository template. Explain user impact, data impact, risks, and rollback steps.

## Product and engineering rules

- Do not add paid or unapproved runtime model providers. Update the explicit provider allowlist and AI disclosure together if the project owner approves a provider change.
- The model proposes evidence; deterministic server code verifies quote text and calculates weights and scores.
- Redact before persistence or provider transmission. Keep the original transcript only in browser memory while the user reviews the preview.
- Escape transcript-derived content. Never render model or user text as HTML.
- Keep mutation routes owner-scoped and retry-safe. Add a test for authorization or idempotency changes.
- Preserve accessible labels, keyboard focus visibility, responsive layouts, and the light visual system.
- Do not claim quality, time savings, compliance, or safety results without a documented evaluation and its limitations.

## Commit and review

Use clear commit messages that state the change. Pull requests need passing CI and a review from a maintainer before merge. A maintainer may request changes when behavior is unclear, evidence is missing, privacy could regress, or the change cannot be reproduced.

No repository license has been selected. A contribution does not transfer your copyright or authorize unrelated reuse. Discuss licensing with the project owner before contributing code that you cannot make available under a license the project later adopts.
