const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const { isIP } = require('node:net');
const { parseAllowedOrigins } = require('./origins');

const projectRoot = path.resolve(__dirname, '..', '..');
const envPath = fs.existsSync(path.join(projectRoot, '.env'))
  ? path.join(projectRoot, '.env')
  : fs.existsSync(path.join(projectRoot, '.env.txt'))
    ? path.join(projectRoot, '.env.txt')
    : path.join(projectRoot, '.env');

const result = dotenv.config({ path: envPath, quiet: true });

function normalizeHttpsOrigin(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== '/') return null;
    return url.origin;
  } catch (_) {
    return null;
  }
}

function validateTrustProxySetting(value) {
  const setting = String(value || '').trim();
  if (!setting || /^(?:true|false|\*|all)$/i.test(setting)) return null;
  const presets = new Set(['loopback', 'linklocal', 'uniquelocal']);
  const entries = setting.split(',').map(entry => entry.trim()).filter(Boolean);
  if (!entries.length) return null;
  for (const entry of entries) {
    if (presets.has(entry.toLowerCase())) continue;
    const slash = entry.indexOf('/');
    const address = slash >= 0 ? entry.slice(0, slash) : entry;
    const prefix = slash >= 0 ? entry.slice(slash + 1) : null;
    const addressType = isIP(address);
    if (!addressType) return null;
    if (prefix !== null) {
      if (!/^\d+$/.test(prefix)) return null;
      const prefixNumber = Number(prefix);
      if (prefixNumber < 0 || prefixNumber > (addressType === 4 ? 32 : 128)) return null;
    }
  }
  return setting;
}

function getTrustProxySetting() {
  if (process.env.NODE_ENV === 'production') {
    return validateTrustProxySetting(process.env.TRUST_PROXY);
  }
  return validateTrustProxySetting(process.env.TRUST_PROXY) || 'loopback';
}

function sandboxPaymentsEnabled() {
  return process.env.NODE_ENV !== 'production' &&
    String(process.env.ALLOW_SANDBOX_PAYMENT_ROUTES || '').toLowerCase() === 'true';
}

function validateProductionConfiguration() {
  if (process.env.NODE_ENV !== 'production') return;
  const required = ['APP_URL','ALLOWED_ORIGINS','DATABASE_URL','SESSION_SECRET','TRUST_PROXY','PRIVATE_STORAGE_PROVIDER','JOBS_SECRET'];
  const missing = required.filter(name => !String(process.env[name] || '').trim());
  if (missing.length) throw new Error(`Production configuration missing required variables: ${missing.join(', ')}`);

  if (String(process.env.PRIVATE_STORAGE_PROVIDER).trim().toLowerCase() !== 's3') {
    throw new Error('Production PostgreSQL private storage must use PRIVATE_STORAGE_PROVIDER=s3');
  }
  const storageRequired = [
    'PRIVATE_OBJECT_STORAGE_BUCKET',
  ];
  if (!process.env.PRIVATE_OBJECT_STORAGE_ENDPOINT && !process.env.NEON_OBJECT_STORAGE_ENDPOINT) storageRequired.push('PRIVATE_OBJECT_STORAGE_ENDPOINT');
  if (!process.env.PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID && !process.env.NEON_OBJECT_STORAGE_ACCESS_KEY_ID) storageRequired.push('PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID');
  if (!process.env.PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY && !process.env.NEON_OBJECT_STORAGE_SECRET_ACCESS_KEY) storageRequired.push('PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY');
  const missingStorage = storageRequired.filter(name => !String(process.env[name] || '').trim());
  if (missingStorage.length) {
    throw new Error(`Production private storage missing required variables: ${missingStorage.join(', ')}`);
  }
  const jobsSecret = process.env.JOBS_SECRET;
  if (jobsSecret.length < 32 || /replace|placeholder|change-me/i.test(jobsSecret)) {
    throw new Error('Production JOBS_SECRET must be unique and at least 32 characters');
  }

  const secret = process.env.SESSION_SECRET;
  if (secret.length < 32 || /replace|placeholder|change-me/i.test(secret)) {
    throw new Error('Production SESSION_SECRET must be unique and at least 32 characters');
  }

  const appOrigin = normalizeHttpsOrigin(process.env.APP_URL);
  if (!appOrigin) {
    throw new Error('Production APP_URL must be an exact HTTPS origin without a path, query, or fragment');
  }

  const configuredOrigins = String(process.env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  if (!configuredOrigins.length) throw new Error('Production ALLOWED_ORIGINS must contain the exact HTTPS application origins');
  if (configuredOrigins.includes('*')) throw new Error('Wildcard ALLOWED_ORIGINS is not allowed');
  const normalizedOrigins = [];
  for (const origin of configuredOrigins) {
    const normalized = normalizeHttpsOrigin(origin);
    if (!normalized) throw new Error('Production ALLOWED_ORIGINS entries must be exact HTTPS origins');
    normalizedOrigins.push(normalized);
  }
  if (!normalizedOrigins.includes(appOrigin)) {
    throw new Error('Production ALLOWED_ORIGINS must include the APP_URL HTTPS origin');
  }

  parseAllowedOrigins();

  if (!validateTrustProxySetting(process.env.TRUST_PROXY)) {
    throw new Error('Production TRUST_PROXY must be a safe proxy preset or exact proxy IP/CIDR list');
  }

  if (String(process.env.ALLOW_SANDBOX_PAYMENT_ROUTES || '').toLowerCase() === 'true') {
    throw new Error('Sandbox payment routes must be disabled in production');
  }
}

module.exports = {
  projectRoot,
  envPath,
  loaded: !result.error,
  validateProductionConfiguration,
  validateTrustProxySetting,
  getTrustProxySetting,
  sandboxPaymentsEnabled,
  normalizeHttpsOrigin
};
