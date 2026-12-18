# Privacy Notice

**Last updated: December 18, 2026**

This notice explains what the Plumbline software stores and sends. A self-hosted operator is responsible for the deployment, access controls, backups, and any legal notices needed for its use. Plumbline is a research and product-discovery aid, not a source of verified facts about a person.

## Data you provide

- Project names, hypotheses, predictions, confidence values, review decisions, dispute reasons, and founder notes.
- Interview labels and transcript text that you paste or upload. The browser shows a redaction preview before submission. The server stores the redacted transcript, parsed turns, and verified evidence claims.
- An email address and a one-time sign-in token when email sign-in is enabled.
- A Groq API key only if you choose model-assisted extraction.

## Where data goes

Guest projects and account projects are stored in the operator's SQLite database on local disk by default. Email addresses and magic-link tokens are stored by the app when email sign-in is configured. The sign-in message and address pass through the configured SMTP provider.

Without a user-supplied key, analysis uses local deterministic rules. If the user supplies a Groq key, Plumbline sends the redacted transcript and registered hypotheses to Groq for structured quote proposals. The provider can have its own retention and processing terms; review those terms before sending sensitive content. The key is not written to the database or application logs and is discarded from the worker's in-memory job after processing.

Plumbline does not fetch URLs found in transcripts and does not contact interview participants.

## Redaction and accuracy

Redaction detects common email addresses, URLs, phone numbers (preserving ISO dates like `2026-11-20`), and full names in speaker labels (`[SPEAKER 1]`, `[SPEAKER 2]`, including WebVTT `<v Name>` tags). It does not reliably detect names or other identifiers inside transcript sentences, all address or account identifiers, sensitive attributes, or every locale's phone format. Inspect the preview and edit the transcript box above before submitting. Do not upload information you are not authorized to process.

Models may misclassify evidence, omit relevant claims, or fail on slang, non-native English, poor transcription, sarcasm, and cultural differences. Quote verification ensures a displayed quote matches stored source text; it does not ensure the interpretation is correct or that the speaker's statement is true. Human review is required.

## Retention and deletion

Projects are scheduled for deletion 30 days after their retention deadline. The application periodically removes expired project rows and dependent records. Select **Delete project** to remove a project immediately from the active database. Filesystem backups, SMTP records, or provider records may have separate retention periods controlled by the operator or provider; deleting an app project cannot erase those copies.

The browser holds the unredacted draft only while the upload form remains open. Close or refresh the tab to discard that draft. The server does not store the original transcript.

## Cookies and account access

Plumbline uses a random session cookie marked HttpOnly, SameSite=Lax, and Secure when served over HTTPS (or behind a reverse proxy setting `x-forwarded-proto: https`). The server stores a hash of the session token and its owner association. Session cookies expire after 30 days. Email sign-in links are single-use and expire after 15 minutes, and migrate guest projects only when opened in the same browser session.

## Your choices

Use guest mode without an email account or model provider. Leave the optional model key blank to use local rules. Delete projects from Settings. A self-hosted operator can configure a shorter retention period by changing the application policy before deployment.

## Contact

For privacy questions, contact the repository owner through the contact method on the project's GitHub profile. For security issues, use the private process in [SECURITY.md](SECURITY.md).
