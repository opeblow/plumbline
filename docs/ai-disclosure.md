# AI Disclosure

## Runtime model use

| Provider | Model IDs | Allocation | Purpose | Data sent |
| --- | --- | --- | --- | --- |
| Groq API (optional BYOK) | `openai/gpt-oss-20b`, `openai/gpt-oss-120b` | User-supplied key; user must confirm their provider account is using a free allocation and billing is disabled | Propose hypothesis-linked quotes, directions, and evidence classes | Redacted transcript turns and registered hypothesis text |
| Local deterministic rules | `local-evidence-rules-v1` | No provider, no token cost | Fallback evidence proposals and all quote verification/scoring | No network data |

Plumbline does not ship a shared provider key and cannot inspect the user's provider plan, quota, or billing state. Free-tier terms can change. The product does not promise that a user's account is free or that the provider retains no inputs. Confirm current provider terms before using sensitive interviews.

The model has no tools and cannot contact participants or take external actions. It only proposes structured evidence. Server code validates the hypothesis and source turn, verifies the quoted text, discards invalid proposals, assigns the fixed class weight, computes posterior statistics, and requires the founder to review contradictions.

Provider, model, measured token counts, and call timestamps are recorded in `llm_calls` when a provider response returns successfully. The project Settings AI Disclosure panel can export the recorded calls. Failed or local-only calls are not counted as successful model calls.

## AI-assisted development

The provided challenge PRD identifies Claude as an authoring assistant. The repository implementation, code changes, and documentation were produced with OpenAI Codex assistance. Generated work still requires maintainer review; this statement is not a claim that an AI system independently validated the product.

## Limitations

No labeled-set precision/recall, annotator-agreement, time-saved, or user-study result has been measured. See [Evaluation](evaluation.md). The synthetic guided sample is illustrative and must not be presented as participant research.
