import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config();

const clientId = (process.env.APS_CLIENT_ID || '').trim();
const clientSecret = (process.env.APS_CLIENT_SECRET || '').trim();
const nodeEnv = process.env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';

const rawRegion = (process.env.APS_REGION || 'US').trim().toUpperCase();
const region = rawRegion === 'EMEA' ? 'EMEA' : 'US';

const VALID_POLICIES = new Set(['transient', 'temporary', 'persistent']);
const rawPolicy = (process.env.APS_BUCKET_POLICY || 'transient').trim().toLowerCase();
const bucketPolicy = VALID_POLICIES.has(rawPolicy) ? rawPolicy : 'transient';

const defaultBucket = clientId
  ? `${clientId.toLowerCase().replace(/[^a-z0-9._-]/g, '')}-${bucketPolicy}-viewer`
  : '';
const bucket = (process.env.APS_BUCKET || defaultBucket).trim().toLowerCase();

let sessionSecret = (process.env.SESSION_SECRET || '').trim();
if (!sessionSecret) {
  sessionSecret = crypto.randomBytes(32).toString('hex');
  if (isProd) {
    console.warn('[config] WARNING: SESSION_SECRET is not set in production. Generated an ephemeral secret.');
  }
}

const shareSecret = (process.env.SHARE_SECRET || '').trim() || sessionSecret;
const parsedMaxUpload = Number.parseInt(process.env.MAX_UPLOAD_MB ?? '0', 10);
const maxUploadMb = Number.isFinite(parsedMaxUpload) && parsedMaxUpload > 0 ? parsedMaxUpload : 0;
const dbPath = (process.env.DB_PATH || './data/models.sqlite').trim();
const port = Number.parseInt(process.env.PORT || '8080', 10) || 8080;
const callbackUrl = (process.env.APS_CALLBACK_URL || `http://localhost:${port}/api/auth/callback`).trim();

const googleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
const googleClientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
const googleRedirectUri = (
  process.env.GOOGLE_REDIRECT_URI || `http://localhost:${port}/api/google/callback`
).trim();

export const config = {
  port,
  nodeEnv,
  isProd,
  sessionSecret,
  shareSecret,
  dbPath,
  maxUploadMb,
  maxUploadBytes: maxUploadMb > 0 ? maxUploadMb * 1024 * 1024 : 0,
  aps: {
    clientId,
    clientSecret,
    callbackUrl,
    bucket,
    bucketPolicy,
    region,
    viewerEnv: 'AutodeskProduction2',
    viewerApi: region === 'EMEA' ? 'streamingV2_EU' : 'streamingV2',
  },
  google: {
    clientId: googleClientId,
    clientSecret: googleClientSecret,
    redirectUri: googleRedirectUri,
    isConfigured: Boolean(googleClientId && googleClientSecret),
  },
  isConfigured: Boolean(clientId && clientSecret),
  isHubsConfigured: Boolean(clientId && clientSecret && callbackUrl),
};

/**
 * Returns safe public configuration details exposed to the browser client.
 */
export function getConfigStatus() {
  return {
    configured: config.isConfigured,
    hubsEnabled: config.isHubsConfigured,
    googleEnabled: config.google.isConfigured,
    region: config.aps.region,
    bucketPolicy: config.aps.bucketPolicy,
    viewerEnv: config.aps.viewerEnv,
    viewerApi: config.aps.viewerApi,
    maxUploadMb: config.maxUploadMb,
    bucketConfigured: Boolean(config.aps.bucket),
  };
}

/**
 * Encodes an APS object ID into a URL-safe unpadded Base64 URN.
 * @param {string} id
 * @returns {string}
 */
export function urnify(id) {
  return Buffer.from(id, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Decodes a URL-safe Base64 URN back to its raw string identifier.
 * @param {string} urn
 * @returns {string}
 */
export function decodeUrn(urn) {
  const normalized = urn.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + padding, 'base64').toString('utf8');
}
