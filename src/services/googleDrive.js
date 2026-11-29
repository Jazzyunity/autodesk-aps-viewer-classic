import { config } from '../config.js';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const GOOGLE_DRIVE_API = 'https://www.googleapis.com/drive/v3';

const TOKEN_REFRESH_MARGIN_MS = 60_000;
const pendingRefreshes = new Map();

const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

function assertGoogleConfigured() {
  if (!config.google.isConfigured) {
    const err = new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured in .env');
    err.status = 503;
    err.code = 'GOOGLE_NOT_CONFIGURED';
    throw err;
  }
}

/**
 * Generates the Google OAuth 2.0 consent URL.
 * @param {string} state
 */
export function getGoogleAuthUrl(state) {
  assertGoogleConfigured();
  const params = new URLSearchParams({
    client_id: config.google.clientId,
    redirect_uri: config.google.redirectUri,
    response_type: 'code',
    scope: GOOGLE_SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    state,
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

/**
 * Exchanges a Google OAuth authorization code for access & refresh tokens.
 * @param {string} code
 */
export async function exchangeGoogleCode(code) {
  assertGoogleConfigured();
  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: config.google.clientId,
      client_secret: config.google.clientSecret,
      redirect_uri: config.google.redirectUri,
      grant_type: 'authorization_code',
    }),
  });

  const data = await resp.json();
  if (!resp.ok) {
    const err = new Error(data.error_description || data.error || 'Google OAuth token exchange failed.');
    err.status = resp.status;
    err.code = 'GOOGLE_OAUTH_FAILED';
    throw err;
  }

  const expiresIn = Number(data.expires_in) || 3600;
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_in: expiresIn,
    expires_at: Date.now() + expiresIn * 1000,
  };
}

/**
 * Refreshes an expired Google access token using a refresh token (deduplicated).
 * @param {string} refreshToken
 */
export async function refreshGoogleToken(refreshToken) {
  assertGoogleConfigured();
  if (pendingRefreshes.has(refreshToken)) {
    return pendingRefreshes.get(refreshToken);
  }

  const promise = (async () => {
    try {
      const resp = await fetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          refresh_token: refreshToken,
          client_id: config.google.clientId,
          client_secret: config.google.clientSecret,
          grant_type: 'refresh_token',
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        const err = new Error(data.error_description || data.error || 'Google token refresh failed.');
        err.status = 401;
        err.code = 'GOOGLE_AUTH_EXPIRED';
        throw err;
      }
      const expiresIn = Number(data.expires_in) || 3600;
      return {
        access_token: data.access_token,
        refresh_token: data.refresh_token || refreshToken,
        expires_in: expiresIn,
        expires_at: Date.now() + expiresIn * 1000,
      };
    } finally {
      pendingRefreshes.delete(refreshToken);
    }
  })();

  pendingRefreshes.set(refreshToken, promise);
  return promise;
}

/**
 * Fetches basic profile info for the signed-in Google user.
 * @param {string} accessToken
 */
export async function getGoogleProfile(accessToken) {
  const resp = await fetch(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!resp.ok) {
    return { name: 'Google User', email: '', picture: '' };
  }
  const data = await resp.json();
  return {
    name: data.name || data.email || 'Google User',
    email: data.email || '',
    picture: data.picture || '',
  };
}

/**
 * Returns a valid Google OAuth token from the session, refreshing if near expiry.
 * @param {import('express').Request} req
 */
export async function getSessionGoogleToken(req) {
  const auth = req.session?.googleAuth;
  if (!auth?.access_token) return null;

  const now = Date.now();
  if (auth.expires_at - TOKEN_REFRESH_MARGIN_MS > now) {
    return auth;
  }

  if (!auth.refresh_token) return null;
  const refreshed = await refreshGoogleToken(auth.refresh_token);
  req.session.googleAuth = {
    ...auth,
    ...refreshed,
  };
  return req.session.googleAuth;
}

/**
 * Express middleware enforcing a valid Google Drive OAuth session.
 */
export async function ensureGoogleAuth(req, res, next) {
  try {
    const token = await getSessionGoogleToken(req);
    if (!token) {
      return res.status(401).json({
        error: 'Google Drive sign-in required.',
        code: 'GOOGLE_AUTH_REQUIRED',
      });
    }
    req.googleToken = token;
    return next();
  } catch {
    if (req.session) delete req.session.googleAuth;
    return res.status(401).json({
      error: 'Google Drive session expired. Please sign in again.',
      code: 'GOOGLE_AUTH_EXPIRED',
    });
  }
}

async function driveJson(url, accessToken) {
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data?.error?.message || `Google Drive API error (${resp.status})`);
    err.status = resp.status;
    err.code = 'GOOGLE_DRIVE_ERROR';
    throw err;
  }
  return data;
}

/**
 * Lists top-level Google Drive containers: My Drive, Shared with me, and Shared Drives.
 * @param {string} accessToken
 */
export async function listRootContainers(accessToken) {
  const roots = [
    { id: 'root', name: 'My Drive', type: 'drive-root', hasChildren: true },
    { id: 'shared-with-me', name: 'Shared with me', type: 'shared-root', hasChildren: true },
  ];

  try {
    const data = await driveJson(`${GOOGLE_DRIVE_API}/drives?pageSize=100`, accessToken);
    for (const drive of data.drives || []) {
      roots.push({
        id: drive.id,
        driveId: drive.id,
        name: drive.name,
        type: 'shared-drive',
        hasChildren: true,
      });
    }
  } catch {
    // Shared drives might not be available on personal accounts; ignore cleanly
  }

  return roots;
}

/**
 * Lists folders/files inside a Google Drive folder, Shared Drive, or search query.
 * @param {string} accessToken
 * @param {{ folderId?: string, driveId?: string, search?: string }} params
 */
export async function listDriveChildren(accessToken, { folderId = 'root', driveId = '', search = '' } = {}) {
  const params = new URLSearchParams({
    pageSize: '200',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    fields: 'files(id,name,mimeType,size,md5Checksum,modifiedTime,webViewLink,driveId)',
    orderBy: 'folder,name',
  });

  const cleanSearch = String(search || '').trim();
  if (cleanSearch) {
    const escaped = cleanSearch.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    params.set('q', `name contains '${escaped}' and trashed = false`);
    params.set('corpora', 'allDrives');
  } else if (folderId === 'shared-with-me') {
    params.set('q', 'sharedWithMe = true and trashed = false');
    params.set('corpora', 'user');
  } else {
    const targetParent = folderId || 'root';
    params.set('q', `'${targetParent.replace(/'/g, "\\'")}' in parents and trashed = false`);
    if (driveId) {
      params.set('corpora', 'drive');
      params.set('driveId', driveId);
    } else {
      params.set('corpora', 'user');
    }
  }

  const data = await driveJson(`${GOOGLE_DRIVE_API}/files?${params.toString()}`, accessToken);
  return (data.files || []).map((file) => {
    const isFolder = file.mimeType === 'application/vnd.google-apps.folder';
    const isGoogleWorkspaceDoc =
      !isFolder && String(file.mimeType || '').startsWith('application/vnd.google-apps.');

    return {
      id: file.id,
      driveId: file.driveId || driveId || '',
      name: file.name,
      type: isFolder ? 'folder' : 'file',
      mimeType: file.mimeType || '',
      isGoogleWorkspaceDoc,
      size: Number(file.size) || 0,
      md5Checksum: file.md5Checksum || '',
      modifiedTime: file.modifiedTime || '',
      webViewLink: file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`,
      hasChildren: isFolder,
    };
  });
}

/**
 * Retrieves Drive file metadata including size and md5Checksum.
 * @param {string} accessToken
 * @param {string} fileId
 */
export async function getDriveFileMetadata(accessToken, fileId) {
  const params = new URLSearchParams({
    supportsAllDrives: 'true',
    fields: 'id,name,mimeType,size,md5Checksum,webViewLink',
  });
  return driveJson(
    `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
    accessToken
  );
}

/**
 * Opens a streaming download from Google Drive (zero temporary disk usage).
 * @param {string} accessToken
 * @param {string} fileId
 */
export async function downloadDriveFileStream(accessToken, fileId) {
  const resp = await fetch(
    `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!resp.ok || !resp.body) {
    const errText = await resp.text().catch(() => '');
    const err = new Error(errText || `Failed to download Google Drive file (${resp.status})`);
    err.status = resp.status;
    err.code = 'GOOGLE_DOWNLOAD_FAILED';
    throw err;
  }

  const contentLength = Number(resp.headers.get('content-length')) || 0;
  return { stream: resp.body, contentLength };
}
