const crypto = require('node:crypto');
const { PrivateStorageInterface } = require('./interface');

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hmac(key, value) {
  return crypto.createHmac('sha256', key).update(value).digest();
}

function encodePath(pathValue) {
  return String(pathValue).split('/').map(segment =>
    encodeURIComponent(segment).replace(/[!'()*]/g, character =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
  ).join('/');
}

class S3PrivateStorageAdapter extends PrivateStorageInterface {
  constructor({
    endpoint,
    bucket,
    region = 'auto',
    accessKeyId,
    secretAccessKey,
    sessionToken,
    fetchImpl = globalThis.fetch
  }) {
    super();
    for (const [name, value] of Object.entries({ endpoint, bucket, accessKeyId, secretAccessKey })) {
      if (!String(value || '').trim()) throw new Error(`S3 private storage requires ${name}`);
    }
    try {
      const endpointUrl = new URL(String(endpoint));
      if (endpointUrl.protocol !== 'https:' || endpointUrl.username || endpointUrl.password) {
        throw new Error('S3 private storage endpoint must use HTTPS without embedded credentials');
      }
    } catch (error) {
      if (/endpoint must use HTTPS/.test(error.message)) throw error;
      throw new Error('S3 private storage endpoint must be a valid HTTPS URL');
    }
    if (typeof fetchImpl !== 'function') throw new Error('S3 private storage requires fetch');
    this.endpoint = String(endpoint).replace(/\/+$/, '');
    this.bucket = String(bucket);
    this.region = String(region);
    this.accessKeyId = String(accessKeyId);
    this.secretAccessKey = String(secretAccessKey);
    this.sessionToken = sessionToken ? String(sessionToken) : null;
    this.fetchImpl = fetchImpl;
  }

  validate(category, storageKey) {
    if (!/^[a-z0-9-]+$/i.test(String(category || ''))) throw new Error('Invalid storage category');
    if (!/^[a-zA-Z0-9._-]+$/.test(String(storageKey || ''))) throw new Error('Invalid storage key');
  }

  objectKey(category, storageKey) {
    this.validate(category, storageKey);
    return `${String(category).replace(/\/+/g, '-')}/${storageKey}`;
  }

  sign(method, objectKey, query = '', payloadHash = 'UNSIGNED-PAYLOAD') {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const dateStamp = amzDate.slice(0, 8);
    const host = new URL(this.endpoint).host;
    const canonicalUri = `/${encodeURIComponent(this.bucket)}/${encodePath(objectKey)}`;
    const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
    const canonicalRequest = [
      method,
      canonicalUri,
      query,
      canonicalHeaders,
      signedHeaders,
      payloadHash
    ].join('\n');
    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256(canonicalRequest)}`;
    const kDate = hmac(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, this.region);
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    const signature = hmac(kSigning, stringToSign).toString('hex');
    const headers = {
      Host: host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      Authorization: `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
    };
    if (this.sessionToken) headers['x-amz-security-token'] = this.sessionToken;
    return { url: `${this.endpoint}${canonicalUri}`, headers };
  }

  async put({ category, buffer, extension, key }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Invalid upload content');
    if (!/^\.[a-z0-9]{1,10}$/i.test(extension)) throw new Error('Invalid upload extension');
    const storageKey = key || `${crypto.randomBytes(24).toString('hex')}${extension.toLowerCase()}`;
    const objectKey = this.objectKey(category, storageKey);
    const payloadHash = sha256(buffer);
    const signed = this.sign('PUT', objectKey, '', payloadHash);
    const response = await this.fetchImpl(signed.url, { method: 'PUT', headers: signed.headers, body: buffer });
    if (!response.ok) throw new Error(`Private object upload failed: ${response.status}`);
    return { storageKey, filePath: null };
  }

  async get({ category, storageKey }) {
    const objectKey = this.objectKey(category, storageKey);
    const signed = this.sign('GET', objectKey);
    const response = await this.fetchImpl(signed.url, { method: 'GET', headers: signed.headers });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Private object read failed: ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }

  async exists({ category, storageKey }) {
    const objectKey = this.objectKey(category, storageKey);
    const signed = this.sign('HEAD', objectKey);
    const response = await this.fetchImpl(signed.url, { method: 'HEAD', headers: signed.headers });
    if (response.status === 404) return false;
    if (!response.ok) throw new Error(`Private object check failed: ${response.status}`);
    return true;
  }

  async remove({ category, storageKey }) {
    const objectKey = this.objectKey(category, storageKey);
    const signed = this.sign('DELETE', objectKey);
    const response = await this.fetchImpl(signed.url, { method: 'DELETE', headers: signed.headers });
    if (!response.ok && response.status !== 404) throw new Error(`Private object delete failed: ${response.status}`);
  }

  async openStream({ category, storageKey }) {
    const buffer = await this.get({ category, storageKey });
    if (!buffer) return null;
    const { Readable } = require('node:stream');
    return Readable.from(buffer);
  }

  createPresignedGetUrl({ category, storageKey, expiresSeconds = 300 }) {
    this.validate(category, storageKey);
    const expires = Math.min(Math.max(Number(expiresSeconds) || 300, 1), 3600);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const dateStamp = amzDate.slice(0, 8);
    const host = new URL(this.endpoint).host;
    const objectKey = this.objectKey(category, storageKey);
    const canonicalUri = `/${encodeURIComponent(this.bucket)}/${encodePath(objectKey)}`;
    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const queryParams = [
      `X-Amz-Algorithm=AWS4-HMAC-SHA256`,
      `X-Amz-Credential=${encodeURIComponent(`${this.accessKeyId}/${scope}`)}`,
      `X-Amz-Date=${amzDate}`,
      `X-Amz-Expires=${expires}`,
      `X-Amz-SignedHeaders=host`
    ];
    if (this.sessionToken) queryParams.push(`X-Amz-Security-Token=${encodeURIComponent(this.sessionToken)}`);
    const canonicalQuery = queryParams.join('&');
    const canonicalHeaders = `host:${host}\n`;
    const canonicalRequest = `GET\n${canonicalUri}\n${canonicalQuery}\n${canonicalHeaders}\nhost\nUNSIGNED-PAYLOAD`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256(canonicalRequest)}`;
    const kDate = hmac(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, this.region);
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    const signature = hmac(kSigning, stringToSign).toString('hex');
    return `${this.endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  }
}

module.exports = { S3PrivateStorageAdapter };
