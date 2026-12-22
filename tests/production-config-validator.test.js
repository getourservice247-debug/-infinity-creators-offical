const test = require('node:test');
const assert = require('node:assert/strict');
const { validateProductionConfig } = require('../scripts/validate-production-config');

function validEnv() {
  return {
    APP_URL: 'https://infinity.example.com',
    ALLOWED_ORIGINS: 'https://infinity.example.com',
    DATABASE_URL: 'postgres://test-user:test-password@db.example.com:5432/infinity_test?sslmode=require',
    SESSION_SECRET: 'a'.repeat(40),
    TRUST_PROXY: 'loopback',
    PRIVATE_STORAGE_PROVIDER: 's3',
    PRIVATE_OBJECT_STORAGE_BUCKET: 'private-files',
    PRIVATE_OBJECT_STORAGE_ENDPOINT: 'https://objects.example.com',
    PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID: 'isolated-access',
    PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY: 'isolated-secret',
    JOBS_SECRET: 'b'.repeat(40)
  };
}

test('production configuration validator accepts complete HTTPS/TLS configuration', () => {
  const result = validateProductionConfig(validEnv());
  assert.equal(result.valid, true);
  assert.deepEqual(result.issues, []);
});

test('production configuration validator reports missing and placeholder values without secrets', () => {
  const env = validEnv();
  env.DATABASE_URL = '';
  env.PRIVATE_OBJECT_STORAGE_ENDPOINT = 'http://objects.example.com';
  env.SESSION_SECRET = 'replace-with-a-unique-random-secret';
  const result = validateProductionConfig(env);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(issue => issue.includes('DATABASE_URL')));
  assert.ok(result.issues.some(issue => issue.includes('HTTPS')));
  assert.ok(result.issues.some(issue => issue.includes('SESSION_SECRET')));
  assert.doesNotMatch(JSON.stringify(result), /a{40}|isolated-secret|test-password/);
});

test('production configuration validator requires PostgreSQL TLS and Neon sslmode=require', () => {
  const env = validEnv();
  env.DATABASE_URL = 'postgres://test:test@db.example.com:5432/infinity_test';
  let result = validateProductionConfig(env);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(issue => issue.includes('sslmode')));

  env.DATABASE_URL = 'postgres://test:test@ep-example.neon.tech:5432/infinity_test?sslmode=prefer';
  result = validateProductionConfig(env);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(issue => issue.includes('Neon')));
});
