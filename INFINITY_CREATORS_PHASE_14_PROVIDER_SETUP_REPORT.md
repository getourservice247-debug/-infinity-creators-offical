# Infinity Creators — Phase 14 Provider Setup Report

**Status:** External provider setup pending authorized owner configuration.

**Evidence date:** 2026-12-23

## Provider compatibility

| Provider | PostgreSQL | Private storage | Free/card status | Application compatibility |
|---|---|---|---|---|
| Neon | Free permanent PostgreSQL tier; scale-to-zero; 100 CU-hours/project; 1 GB/project; 5 GB/project egress | 5 GB/project S3-compatible object storage; private buckets and signed access | No credit card required according to current official pricing; account creation required | PostgreSQL adapter and S3-style adapter are designed for this model; not verified against a real account |
| Netlify Database + Blobs/Server | Credit-based PostgreSQL | Blobs/private server-side access possible | Free $0 plan has 300 credits; credit and Server eligibility/account requirements must be verified | Express Server entry is prepared; database/storage configuration and deployment remain external |
| Supabase | Free PostgreSQL, 500 MB, project inactivity pause after one week | Storage and 1 GB file-storage quota; S3 compatibility must be checked against the exact configuration | Free $0 tier; card requirement was not established by the reviewed official pricing page | PostgreSQL can be used through `pg`; existing storage adapter may require provider-specific S3 endpoint verification |

AWS S3 is not selected because it is a card/account-dependent commercial service and is not established as a suitable no-card provider. Cloudflare R2 and other S3 alternatives were not promoted without current account/card and compatibility evidence.

## Neon setup requirements

Create the owner-controlled test branch/database only after authorization. Use the Neon connection string as server-side `DATABASE_URL`. Neon URLs normally require TLS and `sslmode=require`.

Required local or provider variables:

- `DATABASE_URL=postgres://.../isolated_test?sslmode=require`
- `APP_URL`
- `ALLOWED_ORIGINS`
- `SESSION_SECRET`
- `TRUST_PROXY`
- `JOBS_SECRET`
- `PRIVATE_STORAGE_PROVIDER=s3`
- `PRIVATE_OBJECT_STORAGE_ENDPOINT`
- `PRIVATE_OBJECT_STORAGE_BUCKET`
- `PRIVATE_OBJECT_STORAGE_REGION`
- `PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID`
- `PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY`

Never paste credentials into chat or source control.

## Migration and verification commands

```text
npm run config:validate
npm run export:postgres
npm run postgres:verify:real
npm run storage:verify:real
npm run netlify:check
```

Real PostgreSQL verification requires:

- `RUN_REAL_POSTGRES_TESTS=1`
- `REAL_POSTGRES_AUTHORIZED=1`
- `TEST_DATABASE_URL`

The harness refuses non-test database names and non-empty public schemas. It drops only the public schema after an isolated empty schema was explicitly verified.

## Storage setup

The existing adapter requires HTTPS, bucket name, region and S3-style credentials. It performs PUT, HEAD, GET, DELETE and signed GET operations. Private object access remains server-authorized; generated presigned URLs are short-lived.

Real storage verification requires separate test variables and authorization:

- `RUN_REAL_STORAGE_TESTS=1`
- `REAL_STORAGE_AUTHORIZED=1`
- `TEST_PRIVATE_OBJECT_STORAGE_ENDPOINT`
- `TEST_PRIVATE_OBJECT_STORAGE_BUCKET`
- `TEST_PRIVATE_OBJECT_STORAGE_REGION`
- `TEST_PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID`
- `TEST_PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY`

## Configuration validator

`npm run config:validate` is safe, does not connect externally, and reports:

- Missing variables
- Placeholder secrets
- Invalid HTTPS origins
- Missing PostgreSQL TLS
- Weak/unsupported `sslmode`
- Missing S3 endpoint/bucket/credentials
- Unsafe proxy settings

The validator does not print secret values.

## Backup and restore

Before real-provider testing, create an isolated database branch/database and isolated object bucket. Export or snapshot synthetic test data only. Restore into a separate target and verify database rows and stored object keys. Never restore over production.

## Phase 14 verification

- Configuration validator tests passed.
- S3 HTTPS/credential-bearing endpoint tests passed.
- Real PostgreSQL cleanup-safety test passed.
- Complete suite: 137 passed, 0 failed, 2 provider-gated tests skipped.
- Real PostgreSQL and real private storage remain unexecuted.
