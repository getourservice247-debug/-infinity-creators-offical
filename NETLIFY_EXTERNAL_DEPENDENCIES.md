# Infinity Creators — External Dependencies

**Status:** Inventory only. No account, project, bucket, billing, or external connection was created.

| Dependency | Needed for | Current status | Action/approval required |
|---|---|---|---|
| Netlify account and Netlify Server Early Access | Hosting Express and static assets | No account access or eligibility verified | Owner must verify Server availability and card requirements in their own account; do not share credentials. |
| Netlify credits / usage controls | Server, deploys, requests, database, bandwidth | Free plan documents a hard 300-credit/month limit and project pause at exhaustion | Owner must accept the outage risk and establish a usage-monitoring plan before any public deployment. No paid upgrade or auto-recharge is authorized. |
| Persistent PostgreSQL | Sessions, users, business/finance/Academy records | No provider selected or database created | Complete provider selection and run schema/query migration only against isolated development targets first. |
| Private object storage | Customer/student documents, certificates, generated files | No provider selected or bucket created | Verify private access, storage quotas, export/recovery, region, and cost; retain authorization in Express. |
| Backup destination | Database and object recovery | No external destination, retention, RPO, or RTO provided | Owner must choose an appropriate destination and approve its handling; do not upload existing data or backups. |
| Production origin/domain | Secure cookies, CSRF, redirects, CSP, CORS if cross-origin | No public HTTPS URL provided | Keep values unconfigured until the owner provides/approves the final URL. |
| Netlify Server Node runtime | Express 5 hosting | Official docs specify Node 24+; original manifest specifies `>=22` | Validate the actual application on Node 24 before changing its engine or deploying. |
| Scheduled invocation/monitoring | SLA and analytics processing | Netlify Server instances are ephemeral; no scheduler configured | Implement durable idempotency and verify schedule cadence/limits after architecture approval. |
| Existing service integrations | AI, email, payment providers and other external APIs | Credentials/availability were not inspected or disclosed | Inventory variable names and integration contracts without printing values; owner supplies secrets through provider controls only. |

## Secret-handling boundary

Never put credentials, connection strings, API keys, session secrets, or private access tokens in frontend assets, generated reports, source control, or chat. Any future configuration should use the selected provider's server-side secret manager. No actual values are required for this report.
