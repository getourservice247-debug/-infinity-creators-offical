const { URL } = require('node:url');
const { isIP } = require('node:net');

function normalizeOrigin(value) {
  try {
    const url = new URL(String(value).trim());
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.origin;
  } catch (_) {
    return null;
  }
}

function isLocalOrigin(origin) {
  const hostname = new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;

  const addressType = isIP(hostname);
  if (addressType === 4) {
    const [first, second] = hostname.split('.').map(Number);
    return first === 10 || first === 127 || (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) || (first === 169 && second === 254);
  }
  if (addressType === 6) {
    return hostname === '::1' || /^(?:fc|fd|fe[89ab])/i.test(hostname);
  }
  return false;
}

function parseAllowedOrigins({
  nodeEnv = process.env.NODE_ENV,
  appUrl = process.env.APP_URL,
  allowedOrigins = process.env.ALLOWED_ORIGINS,
  port = process.env.PORT
} = {}) {
  const configured = String(allowedOrigins || '').split(',').map(value => value.trim()).filter(Boolean);
  if (configured.includes('*')) throw new Error('Wildcard ALLOWED_ORIGINS is not allowed');
  if (nodeEnv === 'production') {
    if (!configured.length) throw new Error('Production ALLOWED_ORIGINS must contain the exact HTTPS application origins');
  }
  const origins = new Set();
  const appOrigin = normalizeOrigin(appUrl);
  if (nodeEnv === 'production') {
    if (!appOrigin || new URL(appUrl).protocol !== 'https:') {
      throw new Error('Production APP_URL must use HTTPS');
    }
  }
  if (appOrigin) origins.add(appOrigin);
  for (const value of configured) {
    const origin = normalizeOrigin(value);
    if (!origin) throw new Error(`Invalid ALLOWED_ORIGINS entry: ${value}`);
    if (nodeEnv === 'production' && new URL(value).protocol !== 'https:') {
      throw new Error('Production ALLOWED_ORIGINS entries must use HTTPS');
    }
    origins.add(origin);
  }
  if (nodeEnv !== 'production') {
    ['http://127.0.0.1:3000','http://localhost:3000','http://127.0.0.1:3100','http://localhost:3100']
      .forEach(origin => origins.add(origin));
    const activePort = Number(port);
    if (Number.isInteger(activePort) && activePort > 0 && activePort <= 65535) {
      ['127.0.0.1', 'localhost'].forEach(host => origins.add(`http://${host}:${activePort}`));
    }
  }
  return origins;
}

function createOriginGuard({ nodeEnv = process.env.NODE_ENV, appUrl = process.env.APP_URL, allowedOrigins = process.env.ALLOWED_ORIGINS, port = process.env.PORT } = {}) {
  const origins = parseAllowedOrigins({ nodeEnv, appUrl, allowedOrigins, port });
  const stateChangingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
  const corsMethods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
  const corsHeaders = new Set(['content-type', 'x-csrf-token']);

  return function originGuard(req, res, next) {
    const rawOrigin = req.get('Origin');
    const requestedMethod = req.method === 'OPTIONS' ? req.get('Access-Control-Request-Method') : null;
    if (!rawOrigin) {
      if (requestedMethod) return res.status(403).json({ error: 'Origin is required' });
      return next();
    }

    const origin = normalizeOrigin(rawOrigin);
    if (!origin) return res.status(403).json({ error: 'Invalid Origin header' });

    const requestOrigin = normalizeOrigin(`${req.protocol}://${req.get('host')}`);
    const originAllowed = origins.has(origin) || (origin === requestOrigin && isLocalOrigin(origin));
    const isPreflight = Boolean(requestedMethod);
    if (!originAllowed && (isPreflight || stateChangingMethods.has(req.method))) {
      return res.status(403).json({ error: 'Origin is not allowed' });
    }

    if (originAllowed) {
      res.vary('Origin');
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Credentials', 'true');
    }

    if (isPreflight) {
      const method = String(requestedMethod).toUpperCase();
      if (!corsMethods.has(method)) return res.status(403).json({ error: 'Requested method is not allowed' });

      const requestedHeaders = String(req.get('Access-Control-Request-Headers') || '')
        .split(',')
        .map(header => header.trim().toLowerCase())
        .filter(Boolean);
      if (requestedHeaders.some(header => !corsHeaders.has(header))) {
        return res.status(403).json({ error: 'Requested header is not allowed' });
      }

      res.set('Access-Control-Allow-Methods', [...corsMethods].join(', '));
      if (requestedHeaders.length) res.set('Access-Control-Allow-Headers', requestedHeaders.join(', '));
      res.set('Access-Control-Max-Age', '600');
      return res.status(204).end();
    }

    next();
  };
}

module.exports = { normalizeOrigin, parseAllowedOrigins, createOriginGuard };
