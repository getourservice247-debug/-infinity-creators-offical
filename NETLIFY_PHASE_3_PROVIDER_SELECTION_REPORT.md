# Infinity Creators — Phase 3 Provider Selection and Schema Verification

**Status: BLOCKED — no end-to-end provider combination verified**  
**Evidence reviewed:** 2026-12-21 official public documentation and read-only source inspection  
**Scope:** Conversion copy only. The original project and all live data remain untouched.

## Executive decision

No complete architecture has been proven to meet every requirement: a cloud-hosted application independent of the laptop, persistent relational data, secure private file storage, no credit card, no mandatory paid upgrade, and compatibility with the existing application without losing features.

The strongest newly verified backend candidate is **Neon Free: Postgres + Neon Functions + private Object Storage**. Neon publicly states its Free plan is permanent and requires no credit card. Neon Functions run cloud-hosted JavaScript/TypeScript on Node.js 24 and can call the adjacent Postgres and Object Storage services. This is not a drop-in deployment for this project: Neon Functions expect a fetch-style request handler, do not host the website, and the current application is an Express server with synchronous SQLite calls and local-disk storage. A static-site host is still needed, its card requirement is unresolved, and the Neon Free quotas and lack of an SLA have not been shown to be adequate for this business workload.

**Netlify Server** is the closest direct hosting fit for the current Express application, but remains Early Access and credit-metered. The public documents reviewed do not establish that the intended Netlify account can use it without a card. Netlify Free has a hard monthly credit allotment and pauses sites when exhausted. It therefore is not a verified zero-budget production choice.

Provider selection remains blocked. No account, project, database, storage bucket, deployment, or paid resource was created.

## What was inspected

### Phase 1 reports in the original project

- `INFINITY_CREATORS_FINAL_FIREBASE_DEPENDENCY_AUDIT.md`
- `INFINITY_CREATORS_FINAL_PRODUCTION_READINESS_REPORT.md`
- `INFINITY_CREATORS_PRODUCTION_BLOCKER_REMEDIATION_REPORT.md`
- `INFINITY_CREATORS_GITHUB_SECURITY_AUDIT.md`
- `INFINITY_CREATORS_SECURITY_AUDIT_REPORT.md`
- `FILE_ORGANIZATION_REPORT.md`
- `FILE_REFERENCE_AUDIT.md`

### Phase 2 reports in the original project

- `NETLIFY_PHASE_2_MIGRATION_PLAN.md`
- `NETLIFY_BACKEND_ARCHITECTURE_COMPARISON.md`
- `NETLIFY_DATABASE_MIGRATION_MAP.md`
- `NETLIFY_PROVIDER_COMPARISON.md`
- `NETLIFY_FILE_STORAGE_MIGRATION_MAP.md`
- `NETLIFY_BACKGROUND_JOBS_PLAN.md`
- `NETLIFY_FRONTEND_MIGRATION_MAP.md`
- `NETLIFY_SECURITY_MIGRATION_PLAN.md`
- `NETLIFY_IMPLEMENTATION_ROADMAP.md`

The Phase 2 database map is a source inventory in the original project; it was read and validated but not changed. Its table, column, key, and index listings are not a live-database inventory.

### Conversion-copy reports and code

- `INFINITY_CREATORS_MIGRATION_PROGRESS.md`
- `NETLIFY_FINAL_PROVIDER_SELECTION.md`
- `NETLIFY_FREE_TIER_VERIFICATION.md`
- `NETLIFY_EXTERNAL_DEPENDENCIES.md`
- `package.json`, `src/server.js`, `src/app.js`, `src/db/database.js`, `src/config/storage.js`, `src/analytics/routes.js`, and `src/ai/service.js`
- Existing test files and static publishing/lifecycle code

No standalone Phase 3–9 test-log files were found. The progress document records the prior complete copied-suite result: 26 test files, 72 tests, 0 failures. That suite was not rerun for this provider/schema-only review.

## Provider findings

### 1. Neon Functions + Neon Postgres + private Neon Object Storage

**Verified plan facts from current official documentation**

- Neon Free is $0/month, permanent rather than a trial, and explicitly states that no credit card is required.
- Postgres Free allowance: 1 GB per project, 20 GB total per account, 100 CU-hours per project, up to 2 CU, 5 GB public egress per project, and scale-to-zero after five minutes.
- Free database recovery: six-hour history window (up to 1 GB of changes), one manual snapshot, no scheduled snapshots listed, and no Free uptime SLA.
- Private Object Storage buckets are supported. Free allowance is 5 GB per project. Storage is in the project region, has no CDN, and access is credential-based. The reviewed documentation does not establish an independent object-backup/restore guarantee.
- Neon Functions run JavaScript/TypeScript on Node.js 24. The documented runtime has 2 GiB memory, a default account-wide ceiling of 100 concurrent invocations, and a 15-minute time-to-first-byte limit. Idle functions can be evicted/restarted; module memory is not durable.
- Free Functions allowance: 10 active and 400 waiting Capacity-Hours, and 1 million invocations per project.
- Functions are available only in the documented regions (Ohio, Northern Virginia, Frankfurt, Singapore) at this time.
- Functions have a public HTTPS URL and no platform gate in front of the handler. Authentication and authorization must be implemented in the application. Direct browser calls need deliberate CORS and authentication design.
- Functions can have scheduled triggers, but the reviewed material does not prove that the existing 60-second timer cadence is available or suitable. Any replacement must be idempotent and safe under retries/duplicate invocations.
- Neon AI Gateway is not a free, cardless assumption: the official pricing table says its Free AI Gateway requires prepaid credits and a card. It must not be used as an assumed replacement for the existing AI integration.

**Compatibility and suitability**

Neon Functions do not host websites. They are backend primitives for API handlers and expect a fetch-style handler. The existing project instead starts Express with `app.listen`, uses Express middleware throughout, directly uses Node.js built-in `DatabaseSync`, and stores files on the local filesystem. No Express-to-Neon adapter or full-route compatibility test has been performed. A custom bridge or conversion of the API surface is therefore required; it cannot be called a drop-in Express deployment.

The SQLite database layer is synchronous and contains direct `db.prepare()` use throughout the application. Neon Postgres requires a database-driver and SQL migration, including async query handling, transaction, schema, and SQLite-specific-query changes. A private object store likewise requires a storage adapter while retaining the existing ownership checks. None of those changes are implemented.

The 1 GB database, 5 GB private storage, 100 CU-hour compute, egress/function limits, short history window, and absence of an SLA have not been compared against actual application data volumes or load. No live database or uploads were read to estimate fit. Neon Free is therefore a candidate for an isolated compatibility spike, not a verified production plan.

### 2. Netlify static site + Netlify Server + external persistent data

- Netlify Server is documented for existing Node.js servers including Express and supports standard Node server frameworks without requiring a serverless-function conversion. Current getting-started documentation specifically supports a self-starting framework server in `netlify/server/index.js` that listens on `process.env.PORT`, matching the shape of the existing Express `app.listen` entry.
- It is in Early Access. The reviewed documentation lists one running server instance on Free/Personal plans, automatic scale-to-zero after five idle minutes, replacement after eight hours, and a 20-second response-header timeout. The Free plan has 300 monthly credits and a hard limit; when exhausted, all projects pause.
- The docs reviewed do not establish cardless account signup or eligibility for Server Early Access on the intended account.
- Local server disk and memory are not durable; SQLite files, WAL sidecars, uploads, session state, and timer state cannot live only on an instance. Persistent Postgres and private object storage would still be needed. Multiple/replaced instances also require shared server-side session state and durable, idempotent job coordination.

This is the most direct technical route for Express, but its account/card eligibility, actual credit use, outage tolerance, and recovery fit remain unresolved. It is not selected. No `netlify.toml` or Netlify server entry was added: doing so before replacing local SQLite and filesystem persistence could create a misleading, non-durable production path.

### 3. Other considered services

- **Supabase Free:** the existing provider comparison records 500 MB database/project, 1 GB storage, inactivity pausing, and no automatic Free database backups. The card requirement was not established in the official pages reviewed. It is not a verified fit.
- **Cloudflare Workers/D1/R2:** the prior comparison identified a Worker runtime and a relational D1 service, but D1 is not Postgres and the existing SQLite synchronous server is not a direct Worker deployment. The reviewed R2 subscription/setup documentation does not establish a no-card signup or continued-free-use guarantee. No complete cardless stack is verified.
- No alternative was selected based on an assumption about cards, free quotas, inactivity, or backups.

## Reconciliation of database counts

The discrepancy is explained by counting different schema stages and SQLite object classes. A fresh schema was initialized from the conversion copy using an in-memory SQLite database only; source hashes for `DATABASE_SCHEMA.sql` and `src/db/database.js` matched the original project. No on-disk database or customer row was opened.

| Count | Verified meaning |
|---:|---|
| 189 | Application tables created by the base `DATABASE_SCHEMA.sql` before application migrations |
| 19 | Additional application tables created by the migration functions |
| 208 | Total application tables after initialization: 189 + 19 |
| 6 | FTS5 virtual/shadow support table objects, excluded from the application-table count |
| 214 | Total SQLite table objects when the 208 application tables and 6 FTS support objects are counted |
| 14 | Migration functions in the source initializer |
| 1,956 | Application-table columns in the initialized source schema |
| 421 | Foreign-key clauses in the initialized source schema |
| 118 | Explicit `CREATE INDEX` definitions (the earlier report's count) |
| 141 | Additional SQLite-generated index objects for primary-key/unique constraints |
| 259 | Total index entries returned by `PRAGMA index_list` across the 208 application tables |
| 9 | Triggers after initialization: 6 base triggers and 3 FTS triggers |

The 208 count is the post-migration application schema; 189 is the pre-migration base schema. Six FTS support objects are not six missing application tables. The 118 figure counts explicit index DDL, not all physical SQLite index entries; SQLite generates another 141 for declared keys/uniqueness.

### Inventory cross-check result

The existing Phase 2 `NETLIFY_DATABASE_MIGRATION_MAP.md` was compared with the initialized source schema:

- All 208 application-table headings matched.
- All 1,956 columns and their reported key/nullability details matched.
- All 421 foreign-key entries matched.
- All 118 explicit-index names matched.
- Per-table index names and uniqueness flags matched all 259 `PRAGMA index_list` entries, including partial unique indexes; final mismatch count: **0**.

An earlier validation attempt used a pattern that omitted the map's `partial` index descriptor, creating false mismatch results. The comparator was corrected and the complete comparison then returned zero mismatches. This was an audit-script parsing issue, not a schema defect.

This validates the **source schema and migration map**, not the schema or contents of any live customer database. The live database, backups, and customer data were not opened.

## Application-specific migration blockers

1. **Database:** current code depends on synchronous SQLite `DatabaseSync`, SQLite-specific SQL/FTS, and local migrations. Postgres conversion and query-level verification are not implemented.
2. **Private files:** `src/config/storage.js` uses local filesystem storage. An instance-local path is not persistent across serverless/ephemeral lifecycles. Storage access must remain behind existing authenticated ownership checks.
3. **Sessions and origins:** the current server-side session and CSRF model must be moved to shared persistent storage and tested against the chosen topology. A separate static/API origin needs exact CORS, credential, cookie, CSRF, and allowed-origin behavior; no production URL has been supplied.
4. **Authentication/authorization:** preserve existing password/session, role, permission, lockout, and audit behavior. Neon Functions' public URL does not itself authenticate users; no auth redesign is approved.
5. **Payments and finance:** payment confirmation, sandbox protection, and ledger transitions must retain their current server-side authorization and transaction semantics. No client-side or provider default may be treated as settlement evidence.
6. **Background jobs:** `src/server.js` and `src/analytics/routes.js` have recurring 60-second timers. Ephemeral instances do not guarantee a single always-running timer. A replacement needs a verified schedule cadence, durable coordination, idempotency, retry handling, and duplicate-run tests.
7. **AI integration:** source code defaults `AI_OLLAMA_URL` to loopback (`127.0.0.1:11434`) and reads a model path from configuration. The live `.env` and model files were not read, so current availability is unknown. A cloud backend cannot reach a laptop's loopback runtime; a reachable, approved AI runtime/provider must be chosen without assuming Neon AI Gateway is cardless.
8. **Static hosting:** the static builder preserves the current 58 HTML pages, but a separate frontend/API origin has not been configured or verified. Relative `/api` calls, authentication cookies, CSRF, redirects, file downloads, and generated PDFs must all be tested before declaring feature parity.
9. **Capacity and recovery:** actual database size, upload size, request volume, and recovery targets are intentionally unknown because live data was not inspected. Free limits cannot be certified against unknown usage.

## Conditional migration architecture (not approved or implemented)

If the owner accepts the documented limits and authorizes a no-live-data experiment:

1. Keep the existing Express application on Netlify Server if the intended account confirms eligibility and card terms; use Postgres and private object storage as durable state. This minimizes HTTP-route/middleware conversion but still requires SQLite/Postgres and local/object storage adapters.
2. Alternatively, host the existing static output on a cardless-verified frontend host and migrate API behavior into Neon Functions. This requires a tested Express/fetch adapter or route conversion, asynchronous Postgres access, explicit CORS/session/CSRF behavior, and preservation of every existing page and API contract.
3. In either case, perform all development against synthetic data and isolated branches/buckets. Preserve authorization before object access; use private buckets, not public object URLs. Keep secrets server-side.
4. Replace the two timers only after verifying schedule frequency and delivery semantics. Persist job claims/results and make retries safe.
5. Rehearse schema migration, file transfer, and restore with disposable synthetic data. A production cutover would require a separately approved backup, downtime, reconciliation, and rollback plan.

This is a migration direction, not a provider recommendation or authorization to create a project.

## Verification and safety record

### Verified and passed this review

- In-memory source schema/migrations initialized successfully.
- Schema-map comparison completed with zero table, column, foreign-key, or index-catalog mismatches.
- Original and conversion-copy hashes matched for `DATABASE_SCHEMA.sql` and `src/db/database.js`.
- The isolated check used an in-memory SQLite connection and existing installed dependencies; no packages were installed.
- After the prior Phase 3 review, the full copied application suite was rerun: **72 passed, 0 failed**. Expected rejected-upload cases emitted their normal request-error logs while those tests passed.
- The static builder was run to a temporary output inside the conversion copy: **108 files, 58 HTML pages**, and no `REGISTRATION/`, `data/`, `.env`, or `node_modules` path. The temporary output was removed after verification.
- Test initialization created eight empty upload-category directories under the conversion copy's `data/` path. A metadata-only listing confirmed there were no files; the exact empty directories and parent were removed. The conversion copy has no remaining `data/` directory or database file.
- The conversion-copy `data/` directory remains absent; no inventory database was created.
- The original project, `.env`, live database, customer records, uploads, certificates, private documents, and backups were not opened or changed.

### Not run or not verified

- No real Neon/Netlify account eligibility, payment-card flow, deployment runtime, API route, session, storage, backup, or restore test was performed.
- No production-size or load test was possible without provider access and explicit approval.
- No PostgreSQL migration, data transfer, object transfer, or production feature-parity claim is made.
- Netlify CLI/server bundling and the actual hosted request/proxy/session path were not tested. No deployment configuration was added because durable Postgres and private object storage are not implemented.

### Audit-tool notes

The first inventory import could not resolve the conversion copy's `dotenv` dependency; it was rerun using the already-installed original-project dependency tree through a process-scoped `NODE_PATH`. No dependency was installed. The first index comparison pattern did not accept the report's `partial` descriptor; correcting that parser yielded zero mismatches. These were inspection-tool issues, not application test failures.

## Exact remaining blockers to provider selection and launch

1. **Cardless hosting:** no static frontend host has been verified for both signup and continued free operation without a card. Netlify account-specific card and Server Early Access eligibility are unknown.
2. **Provider limits:** no approved decision that 1 GB Postgres, 5 GB object storage, Neon free function quotas, scale-to-zero, short recovery history, or lack of an SLA are acceptable.
3. **Architecture compatibility:** no tested deployment adapter for the existing Express server on Neon Functions; no PostgreSQL or object-storage conversion has been implemented.
4. **Data fit:** live database/upload sizes and permitted residency region have not been checked.
5. **Availability/recovery:** no backup destination, object recovery procedure, RPO/RTO, or monitored restore has been verified for the proposed provider combination.
6. **Production origin:** final HTTPS origin and same-origin versus cross-origin topology remain unspecified.
7. **AI runtime:** cloud-reachable AI service and model hosting are unselected; local loopback cannot serve a cloud backend.
8. **Background timers:** verified scheduler cadence, duplicate-run controls, and durable job state remain unimplemented.

## Exact next step requiring approval

The owner must first choose whether the hard requirement is **“no card for every service, including static hosting”** and whether an intermittently unavailable Free plan with the stated storage/recovery limits is acceptable.

If those constraints remain absolute, approve a **disposable, no-live-data compatibility spike** only after selecting a static host whose cardless terms are documented. That approval would need to explicitly authorize creating a free test project/account and synthetic test resources. The spike should test the actual API runtime, Express adaptation, Postgres connectivity, private object access, session/CSRF/CORS behavior, and scheduler cadence. Do not provide credentials in chat. Until that approval and cardless-host evidence exist, Phase 3 remains blocked and no implementation or migration should begin.

## Official documentation checked

Reviewed 2026-12-21; plan terms can change:

- Neon pricing and card/plan limits: <https://neon.com/pricing>
- Neon plans and billing: <https://neon.com/docs/introduction/plans>
- Neon Functions overview: <https://neon.com/docs/compute/functions/overview>
- Neon Functions runtime limits: <https://neon.com/docs/compute/functions/reference/runtime-limits>
- Neon Functions authentication: <https://neon.com/docs/compute/functions/authentication>
- Neon Function Triggers: <https://neon.com/docs/compute/functions/triggers/overview>
- Neon Object Storage and limits: <https://neon.com/docs/storage/overview>
- Netlify Server / Early Access: <https://docs.netlify.com/build/server/>
- Netlify Server limits: <https://docs.netlify.com/build/server/limits/>
- Netlify Server lifecycle: <https://docs.netlify.com/build/server/lifecycle/>
- Netlify credit allotment and pause behavior: <https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/how-credits-work/>
- Netlify pricing: <https://www.netlify.com/pricing/>
- Supabase Free plan: <https://supabase.com/pricing>
- Supabase backups: <https://supabase.com/docs/guides/platform/backups>
