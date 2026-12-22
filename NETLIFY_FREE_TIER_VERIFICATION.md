# Infinity Creators — Free-Tier Verification

**Evidence date:** 2026-12-21  
**Status:** Public plan terms checked; account-specific eligibility and card requirements remain unknown.

## Netlify

- Free plan: $0, 300 monthly credits, hard limit. When exhausted, all projects pause until the next billing cycle or an upgrade.
- Production deploy: 15 credits. Web requests: 2 credits per 10,000. Bandwidth: 20 credits/GB.
- Netlify Server: 3 credits per reserved GB-hour. A small instance reserves 1 GB; it stops after five idle minutes. Free permits one running instance, with a 20-second response-header timeout, 30-minute request duration, and forced replacement after eight hours.
- Netlify Server is in Early Access through the documented GA date of Jan 7, 2027. Accounts created before Dec 16, 2026 have a documented free Server period through GA; accounts created on/after that date have Server usage charged from first use. Usage is credit-metered; the Free plan has a hard limit and pauses projects at exhaustion.
- Netlify Database Free: 5 GB max stored per database; 48 compute units, 5 GB data written and 5 GB outbound bandwidth per database/month; one compute unit and five-minute inactivity sleep; three-day scheduled backup retention plus backup for the last published deploy.
- Database compute and bandwidth use credits. A 48-unit allowance does not mean 48 units are included free of the shared credit budget.
- Netlify Blobs are included as a feature on the plan page, but the reviewed official sources did not establish a numeric Free storage allowance or an independent backup/restore guarantee.
- **Payment card:** neither the public pricing page nor the reviewed product documentation establishes whether this specific account requires a card. Unknown, not “no card.”

### Netlify workload sensitivity (not a forecast)

At the published small-instance rate, one server instance running two hours/day for 30 days consumes 180 credits, before idle minutes, requests, deploys, database use, bandwidth, or other services. An always-on small instance would consume about 2,160 credits/month and cannot fit in Free. Since this application has unknown traffic, route duration, database workload, private file sizes, and page/request counts, Free-tier sufficiency cannot be declared.

## Neon

- Free plan: $0/month, 100 projects, 10 branches/project, 100 CU-hours/project, up to 2 CU, 1 GB Postgres/project (20 GB total account storage), 5 GB public egress/project, 5 GB object storage/project, and scale-to-zero after five minutes.
- Free recovery: six-hour history window (up to 1 GB changes), one manual snapshot; scheduled backups are not listed as a Free feature. No Free uptime SLA.
- Private buckets are supported. A private bucket requires valid credentials; keep credentials server-only and authorize by application record ownership before object access.
- **Payment card:** Neon official pricing explicitly says no credit card is required for Free. This statement applies to Neon, not to Netlify or another host.
- Neon Functions are also included on Free: 10 active/400 waiting Capacity-Hours and 1 million invocations/project. Functions run JavaScript/TypeScript on Node.js 24, have 2 GiB memory and an account-wide default 100-concurrent-invocation limit, and may be evicted/restarted. They do not host websites and are not documented as a drop-in Express `app.listen` host.
- Neon Functions expose a public URL; application authentication/authorization must be enforced by the handler. Direct browser calls require deliberate CORS and session/token design.
- A separate static host remains necessary. The current app's Express adaptation, synchronous SQLite-to-Postgres conversion, and local-filesystem-to-private-object-storage conversion are untested. The Free plan has no uptime SLA; its history window is six hours, one manual snapshot, with no scheduled snapshots listed. Object Storage backup/restore is not established by the reviewed documentation.

## Supabase

- Free plan: 500 MB database/project, 1 GB storage, 5 GB egress, two active projects, and pausing after one week of inactivity.
- Free projects have no automatic database backups; official docs recommend regular CLI exports and off-site backups. Database backups do not include Storage objects.
- **Payment card:** not documented in the official pages reviewed; unknown.
- A pause after inactivity and absent managed backup do not meet an assumed always-available/recoverable production objective without additional measures.

## Verification result

No full provider combination is verified to meet all of: Netlify-compatible Express runtime, persistent Postgres, private persistent files, no card, no required paid upgrade, adequate backup, and acceptable availability. Netlify account access/card requirements and actual usage remain unresolved. Do not treat this report as authorization to create an account or service.

### Updated Phase 3 decision

Neon is now a verified cardless candidate for a cloud backend composed of Postgres, Functions, and private Object Storage. It is not a complete solution for this application because it does not host the website, does not directly run the current Express/SQLite/filesystem architecture, and its Free production suitability has not been established. The card requirement of any separate static host is unknown. See `NETLIFY_PHASE_3_PROVIDER_SELECTION_REPORT.md` for current compatibility, schema, and approval details.

## Official sources

- Netlify plans: <https://www.netlify.com/pricing/>
- Netlify Server: <https://docs.netlify.com/build/server/>; <https://docs.netlify.com/build/server/limits/>
- Credits: <https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/how-credits-work/>
- Database limits: <https://docs.netlify.com/build/data-and-storage/netlify-database/billing-and-usage/>
- Blobs: <https://docs.netlify.com/build/data-and-storage/netlify-blobs/>
- Neon: <https://neon.com/pricing>; <https://neon.com/docs/introduction/plans>; <https://neon.com/docs/storage/overview>
- Neon Functions: <https://neon.com/docs/compute/functions/overview>; <https://neon.com/docs/compute/functions/reference/runtime-limits>; <https://neon.com/docs/compute/functions/authentication>
- Supabase: <https://supabase.com/pricing>; <https://supabase.com/docs/guides/platform/backups>
