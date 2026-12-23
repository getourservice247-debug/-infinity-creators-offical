# Infinity Creators — Static Netlify Deployment Guide

## Deployment mode

- Netlify publishes only the generated `dist` directory.
- Static build command: `npm run build:static`.
- Netlify Server startup and Netlify Dev backend startup are not configured.
- The configured Netlify Functions directory is intentionally empty; backend source remains in `src/` and `netlify/` but is not deployed.
- Page-route rewrites map existing clean URLs to static HTML files. API URLs are not rewritten to HTML.

## Backend-dependent functionality

Static page rendering, styling, scripts, images, fonts and other published assets are available from `dist`.

Without the Express backend, API-driven features are unavailable, including:

- Login, registration, sessions, password reset and permission checks.
- Verification lookup, profiles, search and public statistics that require API data.
- Admin and user dashboards, Academy, appointments, support, CRM, finance and analytics workflows.
- Uploads, private downloads, PDF/QR generation, and persistent database operations.
- AI runtime operations and scheduled/background jobs.

No fake credentials or provider settings are required for this static deployment. Do not configure production secrets for backend services that are not being deployed.

## Build and verification

1. Run `npm run build:static`.
2. Verify links with `npm run check:links` and `npm run netlify:check`.
3. Configure Netlify with the repository and static build settings only.
4. No public deployment was performed as part of this configuration change.
