# Phase 5 Actual Route Migration Plan

## Batch 1: Database foundation

1. `src/db/database.js` - preserve SQLite initialization and in-memory fallback.
2. `src/db/postgres/adapter.js` - production async PostgreSQL pool and transactions.
3. `src/db/runtime.js` - explicit SQLite/PostgreSQL mode selection.
4. `src/db/postgres/auth-repository.js` - sessions and recipient/admin identity lookup.

## Batch 2: Authentication and shared middleware

1. Migrate session lookup/create/destroy in `src/app.js`.
2. Migrate CSRF, permission, role, unified identity, and audit helpers.
3. Remove synchronous database access from those middleware functions.

## Batch 3: Customer and appointment workflows

1. `src/appointments/routes.js`
2. `src/customer/routes.js`
3. `src/customer/referral-loyalty-routes.js`
4. Verify registrations, wallet, vault metadata, referrals, loyalty, promotions, and appointments.

## Batch 4: Shared and scheduled services

1. `src/support/sla.js`
2. `src/ai/service.js`
3. `src/analytics/routes.js`
4. `src/support/routes.js`
5. `src/creative/routes.js`
6. `src/ai/routes.js`

## Batch 5: Central admin application

1. `src/app.js` is the central 356-route module.
2. Split helpers by authentication, CRM, finance, accounting, Academy, certificates, organization, support, uploads, and public verification.
3. Convert route handlers in dependency order.
4. Replace no route-level SQLite assumptions in PostgreSQL mode.

## Batch 6: Verification

1. Run module tests after every batch.
2. Run PGlite workflows for SQL transactions and FTS.
3. Run the complete copied suite.
4. Stop short of live PostgreSQL completion if no real PostgreSQL server is available.
