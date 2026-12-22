# Infinity Creators — Environment Variables

## Required in production

| Variable | Purpose | Required | Secret | Configuration |
|---|---|---:|---:|---|
| `NODE_ENV` | Selects production mode | Yes | No | Set to `production` |
| `APP_URL` | Exact public HTTPS application origin | Yes | No | Netlify environment variable |
| `ALLOWED_ORIGINS` | Exact HTTPS CORS origins, including `APP_URL` | Yes | No | Netlify environment variable |
| `DATABASE_URL` | PostgreSQL connection string with TLS | Yes | Yes | Netlify environment variable from the database provider |
| `SESSION_SECRET` | Session and security signing secret; at least 32 characters | Yes | Yes | Netlify environment variable |
| `TRUST_PROXY` | Safe Netlify proxy trust scope | Yes | No | Usually `loopback` or the provider-documented exact IP/CIDR scope |
| `PRIVATE_STORAGE_PROVIDER` | Private storage backend | Yes | No | Set exactly to `s3` in production |
| `JOBS_SECRET` | Authenticates protected internal jobs; at least 32 characters | Yes | Yes | Netlify environment variable |
| `PRIVATE_OBJECT_STORAGE_ENDPOINT` | S3-compatible HTTPS object API endpoint | Yes for private objects | No | Provider Netlify setting |
| `PRIVATE_OBJECT_STORAGE_BUCKET` | Private object bucket name | Yes | No | Provider Netlify setting |
| `PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID` | S3-compatible access key ID | Yes | Yes | Provider Netlify setting |
| `PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY` | S3-compatible secret access key | Yes | Yes | Provider Netlify setting |

## Optional production variables

| Variable | Purpose | Required | Secret | Configuration |
|---|---|---:|---:|---|
| `PRIVATE_OBJECT_STORAGE_REGION` | S3 signing region | No | No | Defaults to `auto` |
| `PRIVATE_OBJECT_STORAGE_SESSION_TOKEN` | Temporary provider session token | No | Yes | Set when credentials are temporary |
| `NEON_OBJECT_STORAGE_ENDPOINT` | Neon-compatible storage endpoint alias | Alternative | No | Use instead of the primary endpoint |
| `NEON_OBJECT_STORAGE_REGION` | Neon-compatible region alias | No | No | Defaults to `auto` |
| `NEON_OBJECT_STORAGE_ACCESS_KEY_ID` | Neon-compatible access key alias | Alternative | Yes | Use instead of the primary key ID |
| `NEON_OBJECT_STORAGE_SECRET_ACCESS_KEY` | Neon-compatible secret key alias | Alternative | Yes | Use instead of the primary secret |
| `NEON_OBJECT_STORAGE_SESSION_TOKEN` | Neon-compatible temporary session alias | No | Yes | Set when credentials are temporary |
| `PASSWORD_RESET_DELIVERY_WEBHOOK_URL` | HTTPS webhook for password-reset delivery | No | No or secret depends on provider | Netlify environment variable |
| `PASSWORD_RESET_TTL_MINUTES` | Password reset token lifetime | No | No | Integer from 5 to 60; defaults to 30 |
| `PORT` | Local server listen port | No | No | Local/runtime use only |
| `AI_RUNTIME` | AI runtime mode/name | No | No | Optional local or external runtime configuration |
| `AI_OLLAMA_URL` | Ollama-compatible runtime URL | No | No | Local development only |
| `AI_MODEL_PATH` | Local GGUF model path | No | No | Local development only; unavailable on serverless production |
| `AI_MODEL_NAME` | Display/model name | No | No | Optional |

## Development/test variables

| Variable | Purpose | Required | Secret | Configuration |
|---|---|---:|---:|---|
| `DATABASE_PATH` | SQLite file path or `:memory:` | No | No | Local/test only |
| `UPLOAD_DIR` | Local private upload directory | No | No | Local/test only |
| `BACKUP_DIR` | Local backup directory | No | No | Local/test only |
| `ALLOW_SANDBOX_PAYMENT_ROUTES` | Enables controlled sandbox payment routes | No | No | `true` only in controlled test environments |
| `BOOTSTRAP_ADMIN_NAME` | Initial administrator name | Local setup | No | CLI setup only |
| `BOOTSTRAP_ADMIN_EMAIL` | Initial administrator email | Local setup | No | CLI setup only |
| `BOOTSTRAP_ADMIN_PASSWORD` | Initial administrator password | Local setup | Yes | CLI setup only; never commit |

## Real-provider test gates

| Variable | Purpose | Required | Secret |
|---|---|---:|---:|
| `TEST_DATABASE_URL` | Isolated real PostgreSQL test URL | Real test only | Yes |
| `REAL_POSTGRES_AUTHORIZED` | Explicit real PostgreSQL test authorization | Real test only | No |
| `RUN_REAL_POSTGRES_TESTS` | Enables real PostgreSQL test execution | Real test only | No |
| `TEST_PRIVATE_OBJECT_STORAGE_ENDPOINT` | Isolated real storage endpoint | Real test only | No |
| `TEST_PRIVATE_OBJECT_STORAGE_BUCKET` | Isolated real storage bucket | Real test only | No |
| `TEST_PRIVATE_OBJECT_STORAGE_REGION` | Isolated real storage region | Real test only | No |
| `TEST_PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID` | Isolated real storage key ID | Real test only | Yes |
| `TEST_PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY` | Isolated real storage secret | Real test only | Yes |
| `TEST_PRIVATE_OBJECT_STORAGE_SESSION_TOKEN` | Isolated real storage token | Real test only | Yes |
| `REAL_STORAGE_AUTHORIZED` | Explicit real storage test authorization | Real test only | No |
| `RUN_REAL_STORAGE_TESTS` | Enables real storage test execution | Real test only | No |

No credential values are included in this repository or in the Netlify build.
