import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { config } from '../config.js';

const EXPIRATION_MAP = new Set(['1h', '24h', '3d', '7d', '30d']);

function getSigningKey() {
  return new TextEncoder().encode(config.shareSecret);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return { salt, hash };
}

function verifyPasswordHash(password, salt, expectedHash) {
  const derived = crypto.scryptSync(password, salt, 32);
  const expected = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function makeError(message, status, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

/**
 * Creates a signed JWT share token with optional salted scrypt password protection.
 * @param {{ urn: string, name?: string, password?: string, expiresIn?: string }} params
 * @returns {Promise<string>}
 */
export async function createShareToken({
  urn,
  name = 'Shared Model',
  password = '',
  expiresIn = '3d',
  format = 'svf2',
}) {
  if (!urn || typeof urn !== 'string' || !urn.trim()) {
    throw makeError('A valid model URN is required to create a share link.', 400, 'INVALID_URN');
  }
  const normalizedExpiry = EXPIRATION_MAP.has(expiresIn) ? expiresIn : '3d';
  const normalizedFormat = format === 'svf' ? 'svf' : 'svf2';
  const trimmedPassword = typeof password === 'string' ? password.trim() : '';

  if (trimmedPassword && trimmedPassword.length < 4) {
    throw makeError('Share password must be at least 4 characters long.', 400, 'WEAK_PASSWORD');
  }

  const payload = {
    urn: urn.trim(),
    name: String(name || 'Shared Model').slice(0, 140),
    fmt: normalizedFormat,
    pw: trimmedPassword ? hashPassword(trimmedPassword) : null,
  };

  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(normalizedExpiry)
    .sign(getSigningKey());
}

/**
 * Inspects a share token without exposing the URN if password-protected.
 * @param {string} token
 */
export async function inspectShareToken(token) {
  if (!token || typeof token !== 'string') {
    throw makeError('Share token is missing.', 400, 'MISSING_TOKEN');
  }

  try {
    const { payload } = await jwtVerify(token, getSigningKey());
    const passwordProtected = Boolean(payload.pw);
    return {
      valid: true,
      passwordProtected,
      name: payload.name || 'Shared Model',
      format: payload.fmt === 'svf' ? 'svf' : 'svf2',
      exp: payload.exp ? payload.exp * 1000 : null,
      urn: passwordProtected ? undefined : payload.urn,
    };
  } catch (err) {
    throw makeError('This share link is invalid or has expired.', 401, 'INVALID_SHARE_TOKEN');
  }
}

/**
 * Unlocks a share token (verifying password if protected) and returns its URN.
 * @param {string} token
 * @param {string} [password]
 */
export async function verifyShareToken(token, password = '') {
  if (!token || typeof token !== 'string') {
    throw makeError('Share token is missing.', 400, 'MISSING_TOKEN');
  }

  let payload;
  try {
    ({ payload } = await jwtVerify(token, getSigningKey()));
  } catch {
    throw makeError('This share link is invalid or has expired.', 401, 'INVALID_SHARE_TOKEN');
  }

  const passwordProtected = Boolean(payload.pw);
  if (passwordProtected) {
    const candidate = typeof password === 'string' ? password.trim() : '';
    if (!candidate) {
      throw makeError('Password is required to open this shared model.', 401, 'PASSWORD_REQUIRED');
    }
    const ok = verifyPasswordHash(candidate, payload.pw.salt, payload.pw.hash);
    if (!ok) {
      throw makeError('Incorrect password.', 401, 'INVALID_PASSWORD');
    }
  }

  return {
    urn: payload.urn,
    name: payload.name || 'Shared Model',
    format: payload.fmt === 'svf' ? 'svf' : 'svf2',
    exp: payload.exp ? payload.exp * 1000 : null,
    passwordProtected,
  };
}
