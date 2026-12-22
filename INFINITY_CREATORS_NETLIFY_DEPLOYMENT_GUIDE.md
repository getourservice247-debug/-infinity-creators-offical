# Infinity Creators — Netlify Deployment Guide

## Prepared configuration

- `netlify.toml` publishes `dist` and defines the Netlify functions directory.
- Static build command: `npm run build:static`.
- Live Express entry: `netlify/server/index.js`.
- Scheduled function: `netlify/functions/scheduled-jobs.js`.
- Environment placeholders: `.env.example`.

## Required production variables

- `DATABASE_URL`
- `APP_URL`
- `ALLOWED_ORIGINS`
- `SESSION_SECRET`
- `TRUST_PROXY`
- `PRIVATE_STORAGE_PROVIDER=s3`
- `JOBS_SECRET`
- Private object-storage endpoint, bucket, region and credentials.

## Scheduled operations

Configure an hourly Netlify scheduled invocation or an authorized external scheduler. The application also exposes `/api/internal/jobs/process`; it is secret-protected and must not be publicly callable without the scheduler secret.

## Deployment boundary

No public deployment was attempted. Deployment remains blocked until isolated PostgreSQL and private-storage verification, production origin approval and Netlify account eligibility are available.

## Phase 13

The Netlify Server entry and small CMH server configuration are prepared. Netlify account/Server eligibility and HTTPS origin were not authorized or verified, so no deployment is possible from the local environment alone.

## Phase 14 configuration sequence

1. Configure a server-side `.env` or Netlify environment values; never commit secrets.
2. Run `npm run config:validate`.
3. Run isolated real PostgreSQL and storage verifiers only after authorization.
4. Build and verify static assets.
5. Confirm Netlify account/Server eligibility and HTTPS origin.
6. Configure scheduled invocation and backups.
7. Deploy only after explicit owner authorization.
