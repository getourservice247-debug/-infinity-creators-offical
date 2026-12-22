const { normalizeConnectionString } = require('../src/db/postgres/adapter');

const PLACEHOLDER = /(?:replace|placeholder|change-me|example\.test|synthetic(?:-|\b))/i;

function nonPlaceholder(env, name) {
  const value = String(env[name] || '').trim();
  if (!value) return { ok: false, message: `${name} is missing` };
  if (PLACEHOLDER.test(value)) return { ok: false, message: `${name} contains a placeholder value` };
  return { ok: true };
}

function validateProductionConfig(env = process.env) {
  const issues = [];
  for (const name of ['APP_URL', 'ALLOWED_ORIGINS', 'DATABASE_URL', 'SESSION_SECRET', 'TRUST_PROXY', 'PRIVATE_STORAGE_PROVIDER', 'JOBS_SECRET']) {
    const check = nonPlaceholder(env, name);
    if (!check.ok) issues.push(check.message);
  }

  if (env.APP_URL) {
    try {
      const appUrl = new URL(env.APP_URL);
      if (appUrl.protocol !== 'https:' || appUrl.username || appUrl.password || appUrl.search || appUrl.hash || appUrl.pathname !== '/') {
        issues.push('APP_URL must be an exact HTTPS origin');
      }
    } catch (_) {
      issues.push('APP_URL must be a valid HTTPS URL');
    }
  }

  if (env.ALLOWED_ORIGINS) {
    const origins = String(env.ALLOWED_ORIGINS).split(',').map(value => value.trim()).filter(Boolean);
    if (!origins.length || origins.includes('*')) {
      issues.push('ALLOWED_ORIGINS must contain exact origins and must not include *');
    } else {
      for (const origin of origins) {
        try {
          const parsed = new URL(origin);
          if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
            issues.push('ALLOWED_ORIGINS contains an invalid origin');
            break;
          }
        } catch (_) {
          issues.push('ALLOWED_ORIGINS contains an invalid origin');
          break;
        }
      }
      if (env.APP_URL && !origins.includes(env.APP_URL)) issues.push('ALLOWED_ORIGINS must include APP_URL');
    }
  }

  if (env.DATABASE_URL) {
    try {
      const normalized = normalizeConnectionString(env.DATABASE_URL);
      const parsed = new URL(normalized);
      const sslMode = parsed.searchParams.get('sslmode');
      if (!sslMode) issues.push('DATABASE_URL must specify sslmode=require or another TLS mode');
      if (!['require', 'verify-ca', 'verify-full'].includes(String(sslMode).toLowerCase())) {
        issues.push('DATABASE_URL uses a weak or unsupported sslmode');
      }
      if (/\.neon\.tech$/i.test(parsed.hostname) && String(sslMode).toLowerCase() !== 'require') {
        issues.push('Neon DATABASE_URL must use sslmode=require');
      }
    } catch (_) {
      issues.push('DATABASE_URL must be a valid PostgreSQL URL');
    }
  }

  if (String(env.PRIVATE_STORAGE_PROVIDER || '').toLowerCase() !== 's3') {
    issues.push('PRIVATE_STORAGE_PROVIDER must be s3 in production');
  } else {
    const bucket = nonPlaceholder(env, 'PRIVATE_OBJECT_STORAGE_BUCKET');
    if (!bucket.ok) issues.push(bucket.message);
    const endpoint = env.PRIVATE_OBJECT_STORAGE_ENDPOINT || env.NEON_OBJECT_STORAGE_ENDPOINT;
    const accessKeyId = env.PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID || env.NEON_OBJECT_STORAGE_ACCESS_KEY_ID;
    const secretAccessKey = env.PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY || env.NEON_OBJECT_STORAGE_SECRET_ACCESS_KEY;
    if (!endpoint) issues.push('PRIVATE_OBJECT_STORAGE_ENDPOINT or NEON_OBJECT_STORAGE_ENDPOINT is missing');
    else {
      try {
        const parsed = new URL(endpoint);
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) issues.push('Private storage endpoint must use HTTPS without embedded credentials');
      } catch (_) {
        issues.push('Private storage endpoint must be a valid HTTPS URL');
      }
    }
    if (!accessKeyId) issues.push('PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID or NEON_OBJECT_STORAGE_ACCESS_KEY_ID is missing');
    if (!secretAccessKey) issues.push('PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY or NEON_OBJECT_STORAGE_SECRET_ACCESS_KEY is missing');
  }

  if (env.SESSION_SECRET && (String(env.SESSION_SECRET).length < 32 || PLACEHOLDER.test(env.SESSION_SECRET))) {
    issues.push('SESSION_SECRET must be at least 32 characters and must not contain placeholders');
  }
  if (env.JOBS_SECRET && (String(env.JOBS_SECRET).length < 32 || PLACEHOLDER.test(env.JOBS_SECRET))) {
    issues.push('JOBS_SECRET must be at least 32 characters and must not contain placeholders');
  }
  if (env.TRUST_PROXY && !/^(loopback|linklocal|uniquelocal|(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?|[0-9a-fA-F:]+(?:\/\d{1,3})?(?:,\s*(?:loopback|linklocal|uniquelocal|(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?|[0-9a-fA-F:]+(?:\/\d{1,3})?))*)$/.test(env.TRUST_PROXY)) {
    issues.push('TRUST_PROXY must use a safe preset or exact IP/CIDR');
  }

  return { valid: issues.length === 0, issues: [...new Set(issues)] };
}

function main() {
  const result = validateProductionConfig();
  console.log(JSON.stringify({
    status: result.valid ? 'READY_FOR_REVIEW' : 'CONFIGURATION_INCOMPLETE',
    valid: result.valid,
    issues: result.issues
  }, null, 2));
  if (!result.valid) process.exitCode = 1;
}

if (require.main === module) main();

module.exports = { validateProductionConfig, nonPlaceholder };
