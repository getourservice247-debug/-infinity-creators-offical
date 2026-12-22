const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('node:http');
const { parseAllowedOrigins, createOriginGuard } = require('../src/config/origins');

function requestWithHeaders(url, method, headers) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method, headers }, response => {
      response.resume();
      response.on('end', () => resolve(response));
    });
    request.on('error', reject);
    request.end();
  });
}

test('configured production origins are exact and do not inherit localhost origins', () => {
  const origins = parseAllowedOrigins({
    nodeEnv: 'production',
    appUrl: 'https://portal.example.test/app',
    allowedOrigins: 'https://frontend.example.test, https://admin.example.test',
    port: '1000'
  });

  assert.deepEqual([...origins].sort(), [
    'https://admin.example.test',
    'https://frontend.example.test',
    'https://portal.example.test'
  ]);
});

test('wildcard origins are rejected in every environment', () => {
  assert.throws(
    () => parseAllowedOrigins({ nodeEnv: 'development', appUrl: 'http://localhost:1000', allowedOrigins: '*' }),
    /Wildcard ALLOWED_ORIGINS is not allowed/
  );
  assert.throws(
    () => parseAllowedOrigins({ nodeEnv: 'production', appUrl: 'https://portal.example.test', allowedOrigins: '*' }),
    /Wildcard ALLOWED_ORIGINS is not allowed/
  );
});

test('configured production origins receive credentialed CORS without admitting unknown origins', async () => {
  const app = express();
  app.use(createOriginGuard({
    nodeEnv: 'production',
    appUrl: 'https://portal.example.test',
    allowedOrigins: 'https://frontend.example.test'
  }));
  app.post('/api/test', (req, res) => res.json({ ok: true }));
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const preflight = await fetch(`${base}/api/test`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://frontend.example.test',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type'
      }
    });

    test('same-origin registration works on localhost and LAN hosts without relaxing cross-origin mutations', async () => {
      const app = express();
      app.use(createOriginGuard({
        nodeEnv: 'development',
        appUrl: 'http://127.0.0.1:1000',
        allowedOrigins: ''
      }));
      app.post('/api/recipient/register', (req, res) => res.status(201).json({ ok: true }));
      app.post('/api/admin/users', (req, res) => res.json({ ok: true }));
      const server = app.listen(0, '127.0.0.1');
      await new Promise(resolve => server.once('listening', resolve));
      const base = `http://127.0.0.1:${server.address().port}`;

      try {
        for (const origin of ['http://localhost:1000', 'http://192.168.18.12:1000']) {
          const host = new URL(origin).host;
          const preflight = await requestWithHeaders(`${base}/api/recipient/register`, 'OPTIONS', {
            Origin: origin,
            Host: host,
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'content-type'
          });
          assert.equal(preflight.statusCode, 204, `${origin} preflight should pass`);
          assert.equal(preflight.headers['access-control-allow-origin'], origin);
          assert.equal(preflight.headers['access-control-allow-credentials'], 'true');
          assert.notEqual(preflight.headers['access-control-allow-origin'], '*');

          const registration = await requestWithHeaders(`${base}/api/recipient/register`, 'POST', {
            Origin: origin,
            Host: host,
            'Content-Type': 'application/json'
          });
          assert.equal(registration.statusCode, 201, `${origin} registration should reach the endpoint`);
          assert.equal(registration.headers['access-control-allow-origin'], origin);
          assert.equal(registration.headers['access-control-allow-credentials'], 'true');
        }

        const blockedPrivateMutation = await requestWithHeaders(`${base}/api/admin/users`, 'POST', {
          Origin: 'https://untrusted.example.test',
          Host: '192.168.18.12:1000',
          'Content-Type': 'application/json'
        });
        assert.equal(blockedPrivateMutation.statusCode, 403);
        assert.equal(blockedPrivateMutation.headers['access-control-allow-origin'], undefined);

        const blockedUnknownHost = await requestWithHeaders(`${base}/api/admin/users`, 'POST', {
          Origin: 'http://attacker.example.test',
          Host: 'attacker.example.test',
          'Content-Type': 'application/json'
        });
        assert.equal(blockedUnknownHost.statusCode, 403);
        assert.equal(blockedUnknownHost.headers['access-control-allow-origin'], undefined);
      } finally {
        await new Promise(resolve => server.close(resolve));
      }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://frontend.example.test');
    assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');

    const rejected = await fetch(`${base}/api/test`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://untrusted.example.test',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type'
      }
    });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.headers.get('access-control-allow-origin'), null);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
