# Verification Division

The Verification Division uses the existing Node.js/SQLite backend in
`src/app.js` and `data/infinity-creators.db`.

## Working server features

- Public ID and verification-code lookup
- Pending, revoked, expired and not-found statuses
- Public privacy and field visibility
- Admin credential creation, approval, rejection and revocation
- QR image endpoint and verification URL generation
- Printable verification PDF report
- Recipient wallet credential history
- Recipient correction requests
- Admin dashboard real database totals and recent verification activity
- Audit logs for administrative operations

## Public pages

- `index.html` - division homepage
- `verify.html` - browser verification entry
- `scan.html` - QR scanning entry

## Administration

Use `/admin` and sign in with a server-created administrator account.

The existing `/api/admin/documents/:id/privacy` endpoint updates public display
and visible fields without exposing private database fields. It requires
`documents:update` permission.

## Private files

Uploads are stored outside public directories. They are not exposed through
static `/assets` routes.

## Remaining external configuration

- Camera QR scanning depends on browser BarcodeDetector support and HTTPS/localhost.
- A provider-specific malware scanner may be integrated before production.
- SMTP notifications require provider credentials.


