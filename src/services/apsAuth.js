import { SdkManagerBuilder } from '@aps_sdk/autodesk-sdkmanager';
import { AuthenticationClient, ResponseType, Scopes } from '@aps_sdk/authentication';
import { config } from '../config.js';

export const sdkManager = SdkManagerBuilder.create().build();
let authenticationClient = new AuthenticationClient({ sdkManager });

const TOKEN_REFRESH_MARGIN_MS = 60_000;
const tokenCache = new Map();
const pendingTokenRequests = new Map();
const pendingRefreshRequests = new Map();

/**
 * Allows replacing the AuthenticationClient instance in automated tests.
 * @param {AuthenticationClient} client
 */
export function _setAuthClientForTest(client) {
  authenticationClient = client;
}

export function clearTokenCache() {
  tokenCache.clear();
  pendingTokenRequests.clear();
  pendingRefreshRequests.clear();
}

function assertApsConfigured() {
  if (!config.isConfigured) {
    const err = new Error('APS_CLIENT_ID and APS_CLIENT_SECRET must be configured in .env');
    err.status = 503;
    err.code = 'APS_NOT_CONFIGURED';
    throw err;
  }
}

/**
 * Acquires and caches a 2-legged OAuth token for the requested scopes,
 * deduplicating concurrent in-flight token requests and refreshing before expiry.
 * @param {string[]} scopes
 * @returns {Promise<{ access_token: string, expires_in: number, expires_at: number, token_type?: string }>}
 */
export async function getTwoLeggedToken(scopes) {
  assertApsConfigured();
  const sortedScopes = [...scopes].sort();
  const cacheKey = sortedScopes.join(' ');
  const now = Date.now();

  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expires_at - TOKEN_REFRESH_MARGIN_MS > now) {
    return {
      ...cached,
      expires_in: Math.max(1, Math.floor((cached.expires_at - now) / 1000)),
    };
  }

  if (pendingTokenRequests.has(cacheKey)) {
    return pendingTokenRequests.get(cacheKey);
  }

  const requestPromise = (async () => {
    try {
      const credentials = await authenticationClient.getTwoLeggedToken(
        config.aps.clientId,
        config.aps.clientSecret,
        sortedScopes
      );
      const expiresIn = Number(credentials.expires_in) || 3600;
      const entry = {
        access_token: credentials.access_token,
        token_type: credentials.token_type || 'Bearer',
        expires_in: expiresIn,
        expires_at: Date.now() + expiresIn * 1000,
      };
      tokenCache.set(cacheKey, entry);
      return entry;
    } finally {
      pendingTokenRequests.delete(cacheKey);
    }
  })();

  pendingTokenRequests.set(cacheKey, requestPromise);
  return requestPromise;
}

/**
 * Minimal-privilege 2-legged token for browser APS Viewer streaming.
 */
export async function getPublicToken() {
  return getTwoLeggedToken([Scopes.ViewablesRead]);
}

/**
 * Internal 2-legged token for backend OSS and Model Derivative operations.
 */
export async function getInternalToken() {
  return getTwoLeggedToken([
    Scopes.BucketCreate,
    Scopes.BucketRead,
    Scopes.DataRead,
    Scopes.DataWrite,
    Scopes.DataCreate,
  ]);
}

/**
 * Generates the Autodesk 3-legged OAuth authorization URL.
 * @param {string} state
 * @returns {string}
 */
export function getAuthorizationUrl(state) {
  assertApsConfigured();
  return authenticationClient.authorize(
    config.aps.clientId,
    ResponseType.Code,
    config.aps.callbackUrl,
    [Scopes.DataRead, Scopes.ViewablesRead, Scopes.UserProfileRead],
    { state }
  );
}

/**
 * Exchanges an OAuth authorization code for 3-legged access & refresh tokens.
 * @param {string} code
 */
export async function exchangeCodeForToken(code) {
  assertApsConfigured();
  const credentials = await authenticationClient.getThreeLeggedToken(
    config.aps.clientId,
    code,
    config.aps.callbackUrl,
    { clientSecret: config.aps.clientSecret }
  );
  const expiresIn = Number(credentials.expires_in) || 3600;
  return {
    access_token: credentials.access_token,
    refresh_token: credentials.refresh_token,
    expires_in: expiresIn,
    expires_at: Date.now() + expiresIn * 1000,
  };
}

/**
 * Refreshes an expired or near-expiry 3-legged OAuth token with deduplication.
 * @param {string} refreshToken
 */
export async function refreshThreeLeggedToken(refreshToken) {
  assertApsConfigured();
  if (pendingRefreshRequests.has(refreshToken)) {
    return pendingRefreshRequests.get(refreshToken);
  }

  const refreshPromise = (async () => {
    try {
      const credentials = await authenticationClient.refreshToken(
        refreshToken,
        config.aps.clientId,
        { clientSecret: config.aps.clientSecret }
      );
      const expiresIn = Number(credentials.expires_in) || 3600;
      return {
        access_token: credentials.access_token,
        refresh_token: credentials.refresh_token || refreshToken,
        expires_in: expiresIn,
        expires_at: Date.now() + expiresIn * 1000,
      };
    } finally {
      pendingRefreshRequests.delete(refreshToken);
    }
  })();

  pendingRefreshRequests.set(refreshToken, refreshPromise);
  return refreshPromise;
}

/**
 * Retrieves the authenticated Autodesk user's profile from a 3-legged token.
 * @param {string} accessToken
 */
export async function getUserProfile(accessToken) {
  const userInfo = await authenticationClient.getUserInfo(accessToken);
  return {
    name: userInfo.name || userInfo.preferred_username || 'Autodesk User',
    email: userInfo.email || '',
    picture: userInfo.picture || '',
  };
}

/**
 * Returns a valid 3-legged access token for the current session, refreshing if needed.
 * @param {import('express').Request} req
 */
export async function getSessionUserToken(req) {
  const sessionAuth = req.session?.apsAuth;
  if (!sessionAuth?.access_token) {
    return null;
  }

  const now = Date.now();
  if (sessionAuth.expires_at - TOKEN_REFRESH_MARGIN_MS > now) {
    return {
      ...sessionAuth,
      expires_in: Math.max(1, Math.floor((sessionAuth.expires_at - now) / 1000)),
    };
  }

  if (!sessionAuth.refresh_token) {
    return null;
  }

  const refreshed = await refreshThreeLeggedToken(sessionAuth.refresh_token);
  req.session.apsAuth = {
    ...sessionAuth,
    ...refreshed,
  };
  return refreshed;
}

/**
 * Express middleware enforcing a valid 3-legged APS user session.
 */
export async function ensureUserAuth(req, res, next) {
  try {
    const token = await getSessionUserToken(req);
    if (!token) {
      return res.status(401).json({
        error: 'Autodesk account sign-in required.',
        code: 'AUTH_REQUIRED',
      });
    }
    req.apsToken = token;
    return next();
  } catch (err) {
    req.session = null;
    return res.status(401).json({
      error: 'Autodesk session expired. Please sign in again.',
      code: 'AUTH_EXPIRED',
    });
  }
}
