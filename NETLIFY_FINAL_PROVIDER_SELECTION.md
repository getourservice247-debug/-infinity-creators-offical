# Infinity Creators — Final Provider Selection

**Status: BLOCKED — no final provider selected**  
**Evidence reviewed:** official provider documentation accessed 2026-12-21  
**Implementation status:** planning only; no accounts or services created

> **Superseding update:** The Phase 3 follow-up report, `NETLIFY_PHASE_3_PROVIDER_SELECTION_REPORT.md`, verifies that Neon now offers Functions and Object Storage on Free. The update does not remove the selection blocker: Neon Functions are not a drop-in host for this Express/SQLite application, and no complete cardless frontend/backend combination is verified.

## Decision

There is not enough verified evidence to select a complete deployment stack that satisfies all of the required conditions: Netlify-compatible Express hosting, persistent relational data, private persistent files, no mandatory card, no mandatory paid upgrade, and acceptable recovery/availability.

The Phase 2 architecture remains the technical direction: one same-origin Netlify site and Express server, persistent PostgreSQL, private object storage, and durable scheduled jobs. It is not yet a verified zero-budget production solution.

### Conditional technical candidate (not approved for production)

- **Application and static hosting:** Netlify Server, using the existing Express app after adapting its lifecycle.
- **Database:** Netlify Database (PostgreSQL) if its documented quotas and recovery limits are acceptable; otherwise Neon Postgres.
- **Private file storage:** server-gated Netlify Blobs or a private Neon Object Storage bucket.

Netlify documents existing Express support. However, Server remains in Early Access, has one instance on Free, stops after five idle minutes, is replaced after eight hours, and uses the shared monthly credits. Free projects pause when credits are exhausted. The card requirement and Early Access eligibility for the actual account have not been verified. This is not a suitable confirmed production selection yet.

Neon Free is explicitly documented as requiring no credit card, but it does not by itself host this Express application. Its Free database is capped at 1 GB per project with 100 CU-hours, 5 GB egress, and a five-minute scale-to-zero. Free recovery is limited (six-hour history window, one manual snapshot, no scheduled snapshots listed), it has no uptime SLA, and object storage has a 5 GB/project allowance. The ability to keep the entire app on Netlify without a card remains unknown.

## Verified provider comparison

| Service | Verified public Free facts | Card / eligibility evidence | Assessment |
|---|---|---|---|
| **Netlify Free + Server** | $0 Free plan, 300 monthly credits, hard limit; projects pause at exhaustion. Server costs 3 credits per reserved GB-hour, uses one instance on Free, stops after five idle minutes, and is replaced after eight hours. A small 1 GB instance running two hours/day consumes about 180 credits/month, before deploys, requests, bandwidth, database, or other usage. | Public docs reviewed do not state whether signup or this account's Server Early Access access requires a card. Server Early Access is available on credit-based and Enterprise plans. Accounts created on/after Dec 16, 2026 are charged for Server usage from first use; earlier accounts have a free EA period until Jan 7, 2027. Actual account status is unknown. | Technically compatible, but eligibility/card requirement is unverified and a quota pause can take the public application offline. |
| **Netlify Database** | Free: up to 3 databases, 5 GB/database, 48 compute units/database/month, 5 GB writes and 5 GB outbound bandwidth/database/month, one compute unit, 5-minute sleep, three days of scheduled backup retention, and a backup of the last published deploy. DB compute and bandwidth consume Netlify credits. | Account/card requirement is not established by reviewed docs. | Integrated PostgreSQL option, but compute quota and short retention do not establish an adequate business recovery plan. Do not store/process/transmit PCI-regulated cardholder data in it. |
| **Netlify Blobs** | Plan lists file/blob storage. The exact Free storage quota and independent backup/restore guarantees were not established in the reviewed official docs. Server-side authorization can gate access if every private object is served through protected Express routes. | Account/card requirement is not established by reviewed docs. | Possible storage adapter only after quota, access and recovery behavior are verified. No direct public URLs for private customer files. |
| **Neon Free Postgres + Object Storage** | Free: 100 projects, 10 branches/project, 100 CU-hours/project, 1 GB Postgres/project (20 GB account total), 5 GB egress/project, 5 GB object storage/project, 5-minute scale-to-zero; one manual snapshot and up to six hours of history (up to 1 GB changes); no Free SLA. Object storage supports private buckets. | **Verified no credit card required for Neon Free** on its official pricing page. This only establishes the Neon Free signup claim, not Netlify. | Best verified cardless database/storage candidate, but it does not host the Express application and its recovery/availability limits may be unacceptable. |
| **Supabase Free** | 500 MB database/project, 1 GB file storage, 5 GB egress, two active projects, pauses after one week of inactivity; no automatic Free database backups. Storage objects are not included in database backups. | Card requirement was not stated by the official pages reviewed; treat as unknown. | Not selected; lower capacity and pause/backup limitations, with card eligibility unverified. |

No other provider has been selected. Moving to a different application host would require a separate current official check for persistent Node runtime, card requirements, hard spend controls, durable disk/database, private storage, and recovery. No such facts are assumed.

## Phase 3 follow-up: Neon Functions and schema verification

Current official Neon documentation now describes Neon Functions (Node.js 24) and Object Storage on the Free plan. Neon explicitly states that Free requires no credit card. This makes Neon a stronger backend candidate than the prior data-only assessment, but not a complete deployment selection:

- Neon Functions do not host websites and expect a fetch-style handler. The project currently uses an Express `app.listen` server and synchronous SQLite. No compatibility adapter has been implemented or tested.
- A separate static-site host is required; its card requirement and free-tier suitability are not verified.
- Free Postgres/object/function quotas, short recovery history, scale-to-zero, and no Free SLA may not meet the business workload; live volumes and load were not inspected.
- Neon AI Gateway's Free tier requires prepaid credits and a card, so it is not assumed to preserve the existing AI capability.

The database count discrepancy is reconciled in `NETLIFY_PHASE_3_PROVIDER_SELECTION_REPORT.md`: 189 base application tables + 19 migration-created tables = 208 application tables; six FTS objects are additional SQLite support objects. The 118 count is explicit index DDL; 141 SQLite-generated indexes bring the initialized per-table index total to 259. The existing source inventory was matched with zero final mismatches.

**Current decision remains BLOCKED.** No accounts, projects, resources, billing, or deployments were created.

## Why Phase 3 is blocked

1. Netlify's public Free plan is credit-limited and may pause all projects when the credits are exhausted; measured app usage is not available.
2. Netlify's card requirement, the specific account's Server access, and any account-specific restrictions have not been verified.
3. No acceptable recovery point/time, retention, private-file backup destination, or region has been approved.
4. Neon verifies a cardless data tier, not a fully hosted Netlify-compatible application at zero cost.
5. Free plan allowances and documented features are not an uptime commitment or proof of account eligibility.

## Required user-side verification

Without providing credentials, confirm in the intended Netlify account:

- The account can use Netlify Server and Netlify Database on its current plan.
- Whether a payment card is required to activate those features.
- The account creation date category for Early Access billing.
- The Free plan's hard monthly credit cap and pause behavior are acceptable.
- The intended hosting/data region and a recovery plan exist.

Do not send account passwords, tokens, payment details, connection strings, or secret values. Once this is verified, update this report and the master progress file before treating Phase 3 as complete.

## Official sources

Reviewed 2026-12-21:

- Netlify pricing: <https://www.netlify.com/pricing/>
- Netlify Server availability, credit billing, and Early Access: <https://docs.netlify.com/build/server/> and <https://docs.netlify.com/build/server/limits/>
- Netlify credit limits and pause behavior: <https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/how-credits-work/>
- Netlify Database quotas and backups: <https://docs.netlify.com/build/data-and-storage/netlify-database/billing-and-usage/>
- Netlify Blobs: <https://docs.netlify.com/build/data-and-storage/netlify-blobs/>
- Neon Free card statement and plan quotas: <https://neon.com/pricing> and <https://neon.com/docs/introduction/plans>
- Neon Object Storage and private buckets: <https://neon.com/docs/storage/overview> and <https://neon.com/docs/storage/buckets>
- Neon backup/recovery: <https://neon.com/docs/guides/backup-restore>
- Supabase Free quotas: <https://supabase.com/pricing>
- Supabase backup limits: <https://supabase.com/docs/guides/platform/backups>
