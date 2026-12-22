# Infinity Creators — Phase 5 Route Migration Report

## Verified module migration status

| Module | Status | Evidence |
|---|---|---|
| `src/appointments/routes.js` | PostgreSQL-compatible with SQLite fallback | Async route helpers, `$1+` PostgreSQL SQL, PostgreSQL transaction branch, and synthetic route tests pass |
| `src/customer/routes.js` | PostgreSQL-compatible with SQLite fallback | Async wallet/vault route helpers and PostgreSQL synthetic tests pass |
| `src/app.js` | Central migration in progress | Explicit PostgreSQL/SQLite runtime selection; CRM, authentication/identity, Owner Setup and other central groups use async PostgreSQL branches with SQLite-only fallbacks |
| `src/analytics/routes.js` | PostgreSQL-compatible with SQLite fallback | 9 routes use async PostgreSQL helpers and passed 4 synthetic analytics tests plus integration coverage |
| `src/customer/referral-loyalty-routes.js` | PostgreSQL-compatible with SQLite fallback | 19 routes use async PostgreSQL helpers and passed 3 synthetic referral tests |
| `src/support/routes.js` | PostgreSQL-compatible with SQLite fallback | Async support handlers and dbCall adapter; targeted support tests pass |
| `src/support/sla.js` | PostgreSQL-compatible with SQLite fallback | Async SLA queries and sweep; targeted SLA tests pass |
| `src/ai/routes.js` | PostgreSQL-compatible with SQLite fallback | Async database helpers, sessions, audit, cleanup and route operations; AI tests pass |
| `src/ai/service.js` | PostgreSQL-compatible with SQLite fallback | Async knowledge sync/search helpers and PostgreSQL tests pass |
| `src/creative/routes.js` | PostgreSQL-compatible with SQLite fallback | Async 33-route module; Phase 9 lifecycle and synthetic creative tests pass |
| Remaining central `src/app.js` routes | Verification in progress | 342 HTTP route declarations; current raw source has 59 `db.prepare()` and 3 `db.exec()` calls, all in explicit SQLite branches |

## Dependency counts

- Source modules inspected: 29
- Express route declarations: 522
- Database-dependent modules: 14
- Initial direct `db.prepare()` calls: 1,719
- Initial direct `db.exec()` calls: 283
- Production-candidate synchronous calls: 1,222
- SQLite compatibility calls: 10
- Central `src/app.js` direct `db.prepare()` calls: 1,029
- Central `src/app.js` direct `db.exec()` calls: 140
- Verified PostgreSQL-compatible modules: appointments, customer, analytics, referral/loyalty, support, SLA, AI, creative
- Route declarations directly covered by verified migration: 173

## Tests

- Central auth/workflow batch: passed
- Appointment and customer synthetic tests: passed
- Analytics synthetic tests: 4 passed
- Referral synthetic tests: 3 passed
- PGlite PostgreSQL adapter test: passed
- Earlier baseline full suite: 111 tests passed, 0 failed; see latest full-suite result below

## Final central-app reconciliation

## Continuation reconciliation — 2026-12-22

- Exact HTTP route declarations in `src/app.js`: 342.
- Express route/middleware match count: 356.
- Exact remaining direct `db.prepare()` calls: 1,029.
- Exact remaining direct `db.exec()` calls: 140.
- Exact remaining direct central database-call total: 1,169.
- The first continuation batch migrated central admin dashboard, admin analytics overview/export, and admin recipient inventory paths to `centralOne`, `centralAll`, and parameterized PostgreSQL SQL.
- SQLite development fallback remains available and was exercised by the complete suite.
- Added one focused central database-mode test.
- Complete suite after the batch: 120 tests passed, 0 failed.
- Real PostgreSQL server verification remains unavailable; PGlite/adapter verification is synthetic only.

### Migrated central route groups in this continuation
- Authentication/session/CSRF and profile/admin-profile paths (previous batch)
- Public verification/public profile and workspace project/task/comment/update paths (previous batch)
- Admin dashboard
- Admin analytics overview and CSV export
- Admin recipient inventory

### Unmigrated central route groups
- Documents and certificate file workflows
- Academy learning, assignment, examination, instructor, attendance and certificate workflows
- Finance, accounting, payroll, budgets and refund workflows
- CRM and order/project workflows not already moved to dedicated modules
- Organization/HR workflows
- Remaining admin management and owner setup workflows
- Remaining notification, certificate and support-adjacent central helpers

- Exact current `src/app.js` count: 1,029 `db.prepare()` calls.
- Exact current `src/app.js` `db.exec()` count: 140.
- Exact current central direct-call total: 1,169.
- Historical 1,210-call and 1,222-candidate counts are superseded by the exact current recount.
- Central HTTP route declarations: 342.
- Migrated and verified central batches: authentication/session, profile/admin profile, public verification/public profile, workspace projects/tasks/comments/updates/health, admin dashboard/analytics/recipient inventory.
- Full suite: 120 tests passed, 0 failed.

## Remaining production blocker

The majority of `src/app.js` still contains synchronous database calls in finance, accounting, CRM, Academy, organization, certificates, admin management and remaining routes. PostgreSQL production workflows are not complete until these central route groups are migrated and verified against a real PostgreSQL test server.

## Known blockers

- A real PostgreSQL server test database is unavailable locally.
- The central `src/app.js` module still contains the majority of database operations.
- Central `src/app.js` remains the dominant migration surface.
- Private upload/download routes remain local-filesystem-backed until adapter wiring is completed.

## External authorization

External authorization is still required only for a disposable PostgreSQL test database and private object-storage test bucket. No live data, paid resource, deployment, or provider account has been used.

## Document and certificate migration continuation — 2026-12-22

### Exact current central inventory

| Metric | Current count |
|---|---:|
| HTTP route declarations in `src/app.js` | 342 |
| Express route/middleware matches in `src/app.js` | 356 |
| Direct `db.prepare()` calls in `src/app.js` | 926 |
| Direct `db.exec()` calls in `src/app.js` | 127 |
| Direct `db.prepare()` plus `db.exec()` call sites | 1,053 |
| Direct SQLite call sites outside explicit compatibility branches | 994 |
| Explicit SQLite fallback direct calls | 56 `db.prepare()` + 3 `db.exec()` |
| Shared central-helper SQLite fallback calls | 5 `connection.prepare()` call sites |

The explicit-fallback split counts the SQLite arms of `postgresDatabaseMode` branches, including the early-return SQLite branches for session creation/lookup/destruction and administrator lookup. It is a source call-site inventory, not a count of calls executed during a test. The shared helper fallbacks use a generic `connection` receiver and are not included in the literal `db.prepare()` count. Production mode selects PostgreSQL, and the existing startup guard refuses to start the application while central routes remain incomplete; therefore none of the 994 unguarded synchronous call sites is verified as a working production PostgreSQL workflow.

### Migrated route groups

This continuation converted 29 route declarations or directly dependent handlers in `src/app.js`:

- 10 generic document and correction routes: admin list/create/approve/reject/revoke/QR/file, recipient file, correction submission, and admin correction listing.
- 12 Academy certificate/result routes: enrollment-result list/finalization, eligibility, certificate list/recalculation/issue/revoke/admin view/download, and recipient certificate list/view/download.
- 5 Academy programme routes: programme list/create/requirements/student assignment and recipient progress.
- 2 attendance mutation routes used by certificate eligibility.
- Central helpers for certificate eligibility, result calculation, course/programme progress, automatic issuance, private file delivery, and audit writes now use async central repository operations.
- Previously migrated public verification and recipient credential listing remain PostgreSQL-compatible with explicit SQLite development paths.

Every migrated database-backed handler uses `centralOne`, `centralAll`, `centralRun`, `centralInsertReturning`, or `centralTransaction`; certificate revocation and document lifecycle mutations use transactions. Course-scoped checks are enforced for certificate viewing, issuance, and revocation. No endpoint or response shape was intentionally removed.

### Storage and frontend compatibility

- Document uploads are received in memory and stored through `createPrivateStorage` under the private `private-documents` category. File extension, signature, and MIME type must agree.
- SQLite development mode uses local private storage at the configured upload directory. Legacy local document reads are restricted to SQLite mode and validated storage-key names.
- PostgreSQL document files require `PRIVATE_STORAGE_PROVIDER=s3` with configured S3-compatible credentials and endpoint; without it, uploads/downloads return an explicit 503. PostgreSQL mode never silently reads local files.
- Generated Academy certificates remain generated on demand; no public storage URL or filesystem path is exposed.
- Frontend document upload, verification, wallet download, and Academy certificate consumers retain their existing URLs and response contracts.
- The conversion project has no authorized durable object-storage resource, so S3 upload/download behavior against a real provider remains unverified.

### Verification

- Targeted `tests/portal.test.js`: 27 passed, 0 failed. Coverage includes document upload validation, storage-key privacy, approval, owner-only download, unauthorized rejection, certificate issue/list/view/download/revoke, and public verification.
- Full target suite (`npm.cmd test`): 120 passed, 0 failed.
- Existing PGlite tests verify the adapter, schema migration, and rollback synthetically. They do not execute the central Express document/certificate routes against PostgreSQL.
- SQLite development fallback is exercised by the portal integration suite.
- No real PostgreSQL server or external storage provider was used.

### Remaining work and blockers

- Phase 5 is not complete. The startup guard correctly blocks PostgreSQL production startup while the central app still contains 994 unguarded synchronous SQLite call sites.
- Remaining central groups include Academy learning/enrollment/exam/assignment operations, Finance/accounting/payroll, CRM/workspace, Organization/HR, admin search/dashboard paths, and other administrative workflows. Some certificate-adjacent admin search/summary consumers remain in these unmigrated groups.
- Real PostgreSQL workflow verification and durable private-object-storage verification are pending authorization/configuration; no public deployment was attempted.
- Exact source totals above supersede the earlier 1,029/140 central counts for the current source revision.

## Academy and central search/dashboard continuation

### Current source inventory

Counts are exact lexical call occurrences in the current `src/app.js` source; HTTP declarations count `app.get/post/put/patch/delete/options/head`, while Express matches additionally include `app.use`.

| Metric | Current count |
|---|---:|
| HTTP route declarations | 342 |
| Express route/middleware matches | 356 |
| Direct `db.prepare()` calls | 655 |
| Direct `db.exec()` calls | 111 |
| Direct central database calls | 766 |
| Explicit SQLite-compatibility direct calls | 56 `db.prepare()` + 3 `db.exec()` |
| Unguarded synchronous direct calls | 599 `db.prepare()` + 108 `db.exec()` = 707 |
| Shared generic SQLite fallback call sites | 5 `connection/database.prepare()` and 6 transaction `exec()` statements, counted separately |

The explicit-compatibility split carries forward the source review that counted the SQLite arms of PostgreSQL-mode branches. The 707 remaining unguarded central direct calls are not verified PostgreSQL workflows; the startup guard continues to block production startup while this central migration remains incomplete.

### Completed in this continuation

- Converted Academy enrollment, student learning access/progress, assignment listing/submission, grading/review, instructor management, course/module/lesson administration, readiness, exam/question-bank/student exam flows, attendance reporting, and sandbox payment processing to async repository calls.
- Multi-write operations for lesson progress, assignment submission/version/file metadata, exam answer grading, question/options changes, exam-question linkage, course ordering, instructor creation, assignment grading/resubmission, and sandbox payment confirmation use repository transactions.
- Academy uploads/downloads now use the provider-independent private storage interface. SQLite development mode stores locally under the conversion project's `data` directory. PostgreSQL mode only enables explicitly configured S3-compatible storage; otherwise private upload/download operations return an explicit 503. SQLite-only legacy file reads remain SQLite-only.
- Student and instructor download authorization, course ownership checks, session/CSRF/permission checks, upload validation, URLs, and JSON response contracts were retained.
- Converted `/api/search` to async central queries and retained case-insensitive filtering using portable `LOWER(...) LIKE LOWER(?)` predicates.
- Converted `/api/dashboard` and `/api/preferences` reads/writes to async central repository operations, including document/certificate summary counts.
- Continued with read-only Finance routes: account listing and finance overview now use async central queries and asynchronous department-scope authorization.
- Removed unused synchronous Academy course-permission helpers; active call sites use the async versions.
- The Academy route block has zero literal direct `db.prepare()` or `db.exec()` calls. This statement concerns the migrated Academy route block, not the remaining central application.
- Frontend assets and API consumers were not changed; existing integration tests continue to exercise their current endpoints and response shapes.

### Verification and limitations

- `node --check src/app.js`: passed.
- Targeted Academy/portal/database tests: 30 passed, 0 failed; targeted preferences/Academy batch: 34 passed, 0 failed.
- Final complete suite (`npm test` from the conversion project): 120 passed, 0 failed.
- SQLite development behavior is covered by the application integration suite. PGlite/adapter tests are synthetic and verify repository/transaction behavior; they do not prove the migrated Express Academy routes against a real PostgreSQL server.
- No real PostgreSQL server or S3-compatible provider was used. Durable production object storage and real-server workflow verification remain pending authorized configuration.

### Remaining migration work

- Phase 5 is not complete. PostgreSQL startup remains guarded; 707 unguarded direct synchronous central calls remain outside the migrated Academy block.
- Remaining central groups include finance/accounting/payroll, CRM/workspace, organization/HR, authentication/identity/session and remaining administration/owner setup helpers.
- Admin document listing/review/file/correction routes, central admin dashboard metrics, public document search, and dashboard document/certificate summaries use async central queries; remaining non-migrated document and certificate consumers must still be checked during subsequent central batches.
- Next technical task: migrate the remaining Finance/accounting and organization/HR central route groups, starting with their read-only reports and then transaction-bearing mutations while preserving department scope and rollback behavior.

## Phase 5 Finance and Organization continuation

This section supersedes the earlier snapshot counts and remaining-work statements above.

### Authoritative `src/app.js` inventory

Counts are exact lexical occurrences. HTTP declarations count `app.get/post/put/patch/delete/options/head`; Express matches additionally count `app.use`.

| Metric | Current count |
|---|---:|
| HTTP route declarations | 342 |
| Express route/middleware matches | 356 |
| Direct `db.prepare()` calls | 434 |
| Direct `db.exec()` calls | 28 |
| Direct call sites combined | 462 |
| Explicit SQLite compatibility calls | 56 `db.prepare()` + 3 `db.exec()` |
| Unguarded synchronous calls | 378 `db.prepare()` + 25 `db.exec()` = 403 |
| Generic `connection.prepare()` fallback sites in the central helpers | 5 |

Compatibility counts retain the previously source-reviewed SQLite arms of PostgreSQL-mode branches; neither those branches nor the helper fallbacks were changed in this continuation. These are source call sites, not executed-call totals. The 403 unguarded calls remain production-candidate synchronous SQLite dependencies; the existing PostgreSQL startup guard remains in place. Real PostgreSQL execution of the central application has not been verified.

### Finance migration

- All 57 central Finance URL declarations in `src/app.js` now use the asynchronous central repository path; that route block contains zero direct `db.prepare()` or `db.exec()` calls.
- Migrated the remaining Finance reads embedded in recipient CRM order detail and the recipient CRM dashboard. Order detail now loads its payment history asynchronously alongside its order, project, quotation, and document data. Dashboard invoice balances and identity/notification reads also use the async repository.
- Preserved invoice/payment/refund, accounting, budget, period, journal, expense and payroll workflows, authorization and department scope, transaction boundaries, response keys, and existing API URLs.
- Finance route group remaining: none identified in the `/api/admin/finance` and `/api/recipient/finance` central route block. This does not mean the whole central application is migrated; 403 unguarded direct synchronous calls remain elsewhere.
- The frontend Finance API consumers continue to use existing endpoints and response fields.

### Organization and HR read-route batch

Converted 11 read routes to asynchronous repository queries while retaining session and `account.view` permissions and response shapes:

- Organization dashboard summary.
- Department, position, staff and task lists.
- Approval lists and approval history.
- Internal document and meeting lists.
- Leave and announcement lists.

PostgreSQL aggregate values are normalized to numeric response values where the prior SQLite behavior returned numbers. Organization writes, approval lifecycle mutations and approval-document storage/downloads remain for the next migration batch.

### Verification and limitations

- `node --check src/app.js`: passed.
- Targeted Finance and CRM regression tests: 5 passed, 0 failed.
- Targeted Organization/approval tests: 2 passed, 0 failed.
- Central database-mode and route invariant tests: 5 passed, 0 failed; the invariant checks cover all 57 Finance routes and the 11 migrated Organization read routes.
- Complete suite, run sequentially from the conversion project: 121 tests, 118 passed, 3 failed. The failures are file-download 404s in `tests/phase9.test.js` and two Support evidence tests in `tests/portal.test.js`; the Phase 9 failure reproduces when run alone. These are outside the Finance and Organization routes changed here and remain unresolved.
- PGlite, mock-adapter and SQLite fallback tests are synthetic/local. No real PostgreSQL server or external storage provider was used.
- PostgreSQL-mode private file workflows still require configured durable S3-compatible private storage; no provider was authorized or created.

### Remaining work

- Phase 5 remains incomplete. The startup guard must remain active while 403 unguarded synchronous call sites remain in `src/app.js`.
- Next central batch: migrate Organization/HR write workflows using async transactions, starting with department/staff/task and leave mutations, then approval decisions and assignment. Move approval-document upload/download onto the private storage interface without weakening ownership checks.
- Investigate and resolve the three existing Creative/Support private-file 404 test failures so the complete suite can pass.
- Real PostgreSQL route verification and durable object-storage verification remain pending authorized configuration.

## Phase 5 Organization/HR and private-download continuation

### Download regression diagnosis and fix

- Reproduced all three failures independently and together. The database rows, authorization checks, valid 48-character storage keys, and isolated files were present.
- Root cause: the three `res.download()` delivery paths were unreliable in this isolated/private-storage setup and returned Express `sendFile` 404 responses even though route-authorized files existed.
- Fixed Creative, recipient Support ticket, recipient Support complaint, and corresponding admin Creative/Support download routes to set private download headers and send the authorized file buffer explicitly.
- Genuinely missing files and unauthorized resource requests continue to return 404; private paths and storage keys remain absent from responses.
- `phase9.test.js`, both Support evidence tests, and all three runs together passed after the fix.

### Organization/HR migrations

- Migrated read and write Organization/HR routes to `centralOne`, `centralAll`, `centralRun`, `centralInsertReturning`, and `centralTransaction`.
- Department create/update, position create, staff create, task create, leave application, leave decision, announcement, and meeting workflows now use async repository operations.
- Department/staff/task writes preserve duplicate checks, foreign-key relationships, history/audit writes, membership assignment, and transaction rollback.
- Leave decisions use conditional status updates so concurrent or duplicate decisions cannot overwrite a completed decision.
- Approval creation, assignment, decision, resubmission, cancellation, history, notification and document metadata writes use async transactions.
- Approval document upload/download now use `academyStorageProvider`, which is local only in explicit SQLite development mode and S3-only in PostgreSQL mode when configured. PostgreSQL returns 503 when no durable private provider is configured.
- Uploaded organization approval files are removed when a transaction fails.

### Authoritative inventory after this continuation

| Metric | Current count |
|---|---:|
| HTTP route declarations | 342 |
| Express route/middleware matches | 356 |
| Direct `db.prepare()` calls | 367 |
| Direct `db.exec()` calls | 28 |
| Direct call sites combined | 395 |
| Explicit SQLite compatibility calls | 56 `db.prepare()` + 3 `db.exec()` |
| Unguarded synchronous call sites | 311 `db.prepare()` + 25 `db.exec()` = 336 |
| Generic `connection.prepare()` fallback sites | 5 |

The 395 combined direct call sites reconcile as 59 compatibility call sites plus 336 unguarded call sites. The startup guard remains active. Generic helper fallbacks are counted separately.

### Verification

- `node --check src/app.js`: passed.
- Download regressions independently and together: 3 passed.
- Organization/approval workflows: 2 passed.
- Central database-mode and route invariants: 7 passed.
- Finance targeted suites: 2 suites passed.
- Complete sequential suite: 122 tests passed, 0 failed.
- PGlite/mocked adapter and SQLite tests are synthetic/local; no real PostgreSQL server was used.
- No external object-storage provider or real customer data was used.

### Remaining work

- Phase 5 remains open because 336 unguarded synchronous central call sites remain.
- Organization staff/task update endpoints are not present in the current central route surface; existing create/list and leave/approval mutations are migrated.
- Next central migration batch should be selected from remaining routes in `src/app.js`, prioritizing the remaining CRM/admin and authentication/identity or owner-management groups.

## Latest CRM, authentication/identity and Owner continuation

This section supersedes earlier central-call inventories above for the current source revision. Prior sections remain historical snapshots.

### Completed in this continuation

- Converted central CRM catalogue, overview, customer/order listings, project details, reporting and CSV exports to asynchronous central repository calls.
- Converted CRM order status transitions, staff assignment, customer/staff messaging, project status changes, delivery decisions and delivery audit/history writes to async transactions. Status and assignment races now reject stale updates instead of overwriting them.
- Converted quotation listing, publish and customer-decision workflows to async repository queries/transactions; quotation notifications and order state/history are committed with the decision.
- CRM delivery uploads and downloads now use the existing private-storage provider. PostgreSQL mode returns 503 when durable storage is not configured; private downloads retain authentication, ownership/scope checks, opaque storage keys, private cache headers and 404 handling for missing or unauthorized records.
- Converted CRM delivery-history response assembly to await repository results instead of serializing unresolved promises.
- Migrated central admin identity list/detail/suspend/restore/manual-verification handlers and completed registration/password/session identity paths begun earlier. The admin-verification audit remains in the same transaction as the state change.
- Updated async identity consumers in AI, Creative, Support and referral/loyalty routes so PostgreSQL identity lookups are awaited.
- Owner Setup remains protected by `requireSuperAdmin`; its prior async reads and transactional update/audit behavior were preserved.
- Added central database-mode route invariants for the migrated CRM routes and identity consumers.

### Current `src/app.js` inventory

| Metric | Exact current count |
|---|---:|
| Express HTTP route declarations (`app.get/post/put/patch/delete`) | 342 |
| Route declarations with a literal path argument | 340 |
| Express route/middleware matches including `app.use` | 356 |
| Direct `db.prepare()` calls | 174 |
| Direct `db.exec()` calls | 9 |
| Direct synchronous calls combined | 183 |
| Explicit SQLite fallback calls | 56 `db.prepare()` + 3 `db.exec()` = 59 |
| Remaining unguarded direct synchronous calls | 118 `db.prepare()` + 6 `db.exec()` = 124 |
| Generic `connection.prepare()` fallback sites | 5 |

The route/middleware total is 342 route declarations plus 14 `app.use` calls. Two route declarations use non-literal path arguments and therefore are not included in the 340 literal-path subset. Explicit fallbacks comprise 52 direct calls in PostgreSQL-mode `else` branches, three session-operation fallbacks, one administrator lookup fallback, and three SQLite-only transaction operations. The 183 direct call sites reconcile as 59 explicit SQLite fallbacks plus 124 unguarded calls. The five generic helper fallbacks use `connection.prepare()` and are counted separately.

The 124 unguarded direct calls are conservatively treated as remaining production-candidate synchronous dependencies until each route/helper is migrated or proven unreachable. The enabled production startup guard prevents these source candidates from being treated as PostgreSQL-ready. Source counts alone do not prove which call sites execute at runtime.

### Still unmigrated / Phase 5 remains open

- CRM catalogue mutations; project/milestone/task creation and editing; CRM notes; customer order creation/list/detail/cancel and customer document upload/download/delete; quotation create/edit/convert/details/PDF; package/version operations; and other CRM handlers still contain synchronous database calls.
- CRM order attachments and customer documents still have legacy local-filesystem paths. Only CRM project delivery storage was switched to the configured private provider in this batch.
- Remaining central synchronous calls in workspace, document/certificate, Academy, Finance-adjacent helpers, Organization/admin management and other shared paths require route-by-route classification and migration. Do not infer completion from the decreased aggregate count.
- No production PostgreSQL instance or external S3-compatible provider was configured. Application-level route verification in this batch used isolated SQLite tests; previous PGlite/adapter evidence is synthetic only.

### Verification

- Syntax checks passed for `src/app.js`, `src/creative/routes.js`, `src/ai/routes.js` and `src/customer/referral-loyalty-routes.js`.
- Targeted CRM/auth/Owner/database-mode tests: 13 passed, 0 failed.
- Full sequential suite from the conversion project: 124 passed, 0 failed.
- Expected invalid/oversized upload cases emitted their normal request-error logs while their tests passed.
- No real PostgreSQL server, customer data, external storage service, paid resource or deployment was used.

### Exact next technical task

Continue the CRM central migration: convert customer order create/list/detail/cancel and customer document storage/download/delete to async repository/private-storage operations, then migrate quotation and project/task/catalogue mutations. Keep Phase 5 open and preserve the PostgreSQL startup guard until the remaining 124 unguarded direct call sites and shared helper paths have been reconciled.

## CRM continuation — recipient orders and private attachments

This section supersedes the earlier CRM continuation inventory and next-task statement above.

### Completed

- Migrated recipient CRM order creation, listing and detail retrieval to asynchronous central repository operations. Creation writes the order, status history and uploaded attachment metadata in a transaction; PostgreSQL order-number allocation is serialized with a transaction-scoped advisory lock.
- Migrated recipient order cancellation to a locked, conditional transaction that writes status history and rejects duplicate or disallowed transitions with the existing conflict response.
- Migrated recipient and admin customer-document downloads to async lookups with recipient/order ownership checks or admin CRM scope checks. Files are served privately with `no-store` and `nosniff` headers; missing records/files remain 404.
- Migrated customer-document deletion to a transaction that verifies order ownership and eligibility before removing metadata, then removes the private object. Durable storage errors remain explicit; PostgreSQL mode has no local-file fallback.
- New uploads use the existing private-storage provider. SQLite retains an explicitly gated legacy local-file read/remove fallback for existing records. PostgreSQL mode returns 503 when S3-compatible private storage is not configured.
- Preserved the existing frontend detail response (`order`, `history`, `quotations`, `documents`, `project`) and download URLs used by the customer CRM pages.
- Added integration coverage for cancellation, duplicate cancellation, attachment ownership rejection, deletion, and 404 after deletion, plus route-level assertions for the async create/delete paths.

### Current source inventory

| Metric | Exact count |
|---|---:|
| HTTP route declarations in `src/app.js` | 342 |
| Literal-path route declarations | 340 |
| Express route/middleware matches including `app.use` | 356 |
| Direct `db.prepare()` calls | 151 |
| Direct `db.exec()` calls | 9 |
| Explicit SQLite compatibility calls | 56 prepares + 3 execs = 59 |
| Unguarded synchronous call sites | 95 prepares + 6 execs = 101 |
| Generic `connection.prepare()` fallback sites | 5 |

The 356 matches are 342 route declarations plus 14 `app.use` registrations. The 340 literal-path subset excludes two declarations with non-literal path arguments. The 160 direct synchronous call sites reconcile as 59 explicit SQLite compatibility calls plus 101 unguarded candidates. Generic `connection.prepare()` helper fallbacks are counted separately. The 101 unguarded candidates remain production-active until their real execution paths are migrated or proven unreachable; the PostgreSQL startup guard stays enabled.

### Verification and limitations

- `node --check` passed for `src/app.js` and the changed CRM/database-mode test files.
- Focused CRM and database-mode tests passed: 9 passed, 0 failed. The expected oversized-upload case logged its normal Multer error while passing its assertion.
- Full sequential test suite: **pending at the time of this report update**.
- Route integration used isolated SQLite test databases. PGlite/adapter checks are synthetic; no real PostgreSQL server or S3-compatible provider was configured or tested.
- No live customer data, paid resources, external provider authorization or deployment was used.

### Next technical task

Continue the CRM migration with quotation create/edit/convert/details/history/PDF operations, followed by project, milestone, task, catalogue, notes, package and version mutations. Then continue route-by-route through the remaining 101 unguarded direct calls and shared helper paths. Phase 5 remains open.

## Latest continuation — audit callback repair and current inventory

This section supersedes the earlier CRM inventory and next-task statements above.

### Completed

- Restored the shared `audit` callback contract used by AI, creative and customer route modules. PostgreSQL mode delegates to the asynchronous `auditAsync` writer; synchronous `db.prepare()` remains only in the explicit SQLite development branch.
- Updated all route-module audit call sites to await the callback so PostgreSQL audit failures are not left as unhandled promises.
- Verified the Owner Setup GET and update routes continue to use async central repository helpers, `centralTransaction`, and `requireSuperAdmin`; role-matrix tests retain 401/403/200 coverage.
- Added a central database-mode regression test for PostgreSQL audit dispatch and awaited route-module callers.

### Authoritative current inventory

| Metric | Current exact count |
|---|---:|
| HTTP route declarations in `src/app.js` | 342 |
| Literal-path route declarations | 340 |
| `app.use` registrations | 14 |
| Route declarations plus middleware matches | 356 |
| Direct `db.prepare()` calls in `src/app.js` | 59 |
| Direct `db.exec()` calls in `src/app.js` | 3 |
| Combined direct calls in `src/app.js` | 62 |
| Explicit SQLite compatibility calls in `src/app.js` | 62 |
| Unguarded synchronous calls in `src/app.js` | 0 identified |
| Production-active synchronous SQLite dependencies in `src/app.js` | 0 identified |
| Generic `connection.prepare()` fallbacks in `src/app.js` | 5 |

All 59 central direct prepares are in PostgreSQL-mode branches' SQLite alternatives; the three direct `db.exec()` calls are inside the SQLite transaction branch. The five generic helper fallbacks select PostgreSQL query helpers when PostgreSQL mode is active.

For context, a raw scan of JavaScript under `src/` finds 173 `db.prepare()` calls, 103 `db.exec()` calls and 9 `connection.prepare()` calls. The raw total includes 167 SQLite runtime/schema implementation calls in `src/db/database.js` and 3 conversion-tool calls in `src/db/postgres/sqlite-to-postgresql.js`. The remaining production route/helper modules contain 22 direct prepares, 22 direct execs and 4 generic connection fallbacks; source inspection and module tests confirm these are explicit SQLite fallback branches. This raw source count is not a count of production-active synchronous calls.

### Migrated route groups and remaining work

- CRM order, customer-document, quotation, project/task/milestone/subtask, notes, catalogue/package/version, reporting and workspace paths use asynchronous repository operations, with transaction-backed multi-write workflows and existing access checks.
- Authentication, identity, sessions, profiles, and Owner Setup have PostgreSQL query paths; existing password, session, CSRF, role and SUPER_ADMIN protections remain in place. SQLite queries remain explicit development fallbacks.
- No production-active direct synchronous SQLite call was identified in the current `src/app.js` or inspected production route/helper modules. Phase 5 remains open because real PostgreSQL application-level verification and durable production private-storage verification have not occurred.
- The production startup guard remains enabled. No deployment, external provider authorization, paid service or real customer data was used.

### Verification

- Syntax checks passed for `src/app.js`, `src/ai/routes.js`, `src/creative/routes.js` and `src/customer/routes.js`.
- Affected audit/dashboard/CRM/auth/Owner test batch: 46 passed, 0 failed.
- Central database-mode regression tests: 10 passed, 0 failed.
- Complete sequential suite: **126 passed, 0 failed**.
- PostgreSQL adapter/PGlite checks are synthetic. No real PostgreSQL server or S3-compatible storage service was configured or tested.

### Exact next technical task

Run the CRM, authentication/session, audit and Owner Setup route workflows against an authorized isolated real PostgreSQL server, including rollback/error cases. Until that is available, keep the production startup guard enabled and Phase 5 open; continue local route-contract and private-storage verification without accessing external services.

## Real PostgreSQL integration verification — 2026-12-23

### Authorization and infrastructure status

- No authorized real PostgreSQL test URL was present in the process environment.
- `psql` was unavailable locally.
- No `.env` real-server connection file was found.
- No external database resource was created, no live customer record was accessed, and no credentials were printed.
- Real-server verification is therefore **BLOCKED**.

### Safe preparation completed

- Added an opt-in real PostgreSQL verifier: `scripts/verify-real-postgres.js`.
- Added package command `npm run postgres:verify:real`.
- Added gated test `tests/real-postgres-integration.test.js`.
- The harness requires `RUN_REAL_POSTGRES_TESTS=1`, `REAL_POSTGRES_AUTHORIZED=1`, and `TEST_DATABASE_URL`.
- It refuses missing authorization, non-test database names, non-empty public schemas, and supplies no credential output.
- It applies the 208-table generated PostgreSQL scaffold, trigger SQL and full-text-search SQL to an empty isolated test database.
- It prepares synthetic CRM, recipient, SUPER_ADMIN, session, audit and Owner Setup records and checks injected CRM rollback.
- Real schema, trigger, FTS, workflow and rollback results remain unexecuted until an authorized database is supplied.

### PostgreSQL compatibility fix

- Fixed PostgreSQL conversion of uppercase string defaults. Bare and quoted uppercase defaults now emit PostgreSQL single-quoted string defaults.
- Corrected `owner_setup_items.evidence_source` in the generated scaffold to use `'OWNER_REPORTED'`.
- Added a converter regression test.

### Inventory reconciliation

| Metric | Exact current count |
|---|---:|
| HTTP route declarations | 342 |
| Express route/middleware matches | 356 |
| `db.prepare()` calls in `src/app.js` | 59 |
| `db.exec()` calls in `src/app.js` | 3 |
| Explicit SQLite compatibility calls | 62 |
| Unguarded synchronous calls | 0 identified |
| Generic `connection.prepare()` fallbacks | 5 |

The five generic fallbacks use PostgreSQL-mode branches and are separate from direct central call counts.

### Verification

- Targeted PostgreSQL converter, adapter, PGlite, auth and gated real-server tests: 11 passed, 0 failed, 1 explicitly skipped.
- Complete sequential suite: **127 passed, 0 failed, 1 real-server test skipped**.
- PGlite and mock adapter results are synthetic only.
- No real PostgreSQL server verification is claimed.

### Remaining blockers

- Authorized isolated `TEST_DATABASE_URL`.
- Explicit `REAL_POSTGRES_AUTHORIZED=1`.
- Real-server schema application and 208-table verification.
- Real-server CRM, authentication/session, audit and Owner Setup workflow verification.
- Real-server transaction rollback and trigger/FTS verification.

## Master conversion continuation — Netlify, storage, jobs and frontend

### Completed

- Production configuration validates PostgreSQL, private S3 storage and scheduled-job authorization.
- Local and S3 private-storage adapters are prepared; production PostgreSQL mode does not silently use local storage.
- Netlify build configuration, live Express entry and scheduled-jobs function are prepared.
- Production servers no longer rely on process-local SLA/analytics timers.
- Internal scheduled-job processing is secret-protected.
- Legacy registration links were replaced with active `/register`, `/account`, `/services` routes.
- PWA manifest and service worker now use `index.html` instead of the removed legacy root file.
- Static build produced 108 files and local-link verification found 24 HTML files with zero missing targets.

### Verification

- Complete sequential suite: **129 passed, 0 failed, 1 real PostgreSQL test skipped**.
- Targeted Netlify/configuration/storage tests passed.
- Static build and frontend link checks passed.
- Real PostgreSQL, real object storage and real Netlify deployment remain unverified.

### Deployment readiness

Code conversion is locally complete. External verification and deployment remain pending. The PostgreSQL startup guard and the private-storage configuration guard remain enabled.

## Final independent audit — 2026-12-23

- Complete sequential suite: **132 passed, 0 failed, 1 real-provider test skipped**.
- All five central `connection.prepare()` fallback sites were inspected; they are PostgreSQL guarded or SQLite-only development helpers.
- Synthetic SQLite backup/restore passed integrity, foreign-key and joined-row checks.
- PWA manifest and service-worker entries were corrected and tested.
- Static build and frontend link checks passed.
- No real PostgreSQL, real private object storage or real scheduled-function invocation is claimed.

## Phase 13 external integration state

- Real PostgreSQL harness: prepared and gated; no credentials or server available.
- Real private-storage harness: prepared and gated; no credentials or bucket available.
- Netlify Server entry/configuration: locally prepared; account eligibility and deployment authorization unavailable.
- Scheduled function: locally prepared; actual execution unverified.
