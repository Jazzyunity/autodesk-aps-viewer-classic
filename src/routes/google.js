import crypto from 'node:crypto';
import path from 'node:path';
import { Router } from 'express';
import { config } from '../config.js';
import {
  clearAutoTriggeredStage,
  getManifestStatus,
  maybeTriggerOptimizedStage,
  translateFastPreview,
} from '../services/apsDerivatives.js';
import { uploadStreamToSignedS3 } from '../services/apsOss.js';
import {
  downloadDriveFileStream,
  ensureGoogleAuth,
  exchangeGoogleCode,
  getDriveFileMetadata,
  getGoogleAuthUrl,
  getGoogleProfile,
  getSessionGoogleToken,
  listDriveChildren,
  listRootContainers,
} from '../services/googleDrive.js';
import { findModelByHash, updateModelStatus, upsertModel } from '../services/modelStore.js';

const router = Router();

function computeOssExpiry(policy = config.aps.bucketPolicy) {
  if (policy === 'transient') return Date.now() + 24 * 60 * 60 * 1000;
  if (policy === 'temporary') return Date.now() + 30 * 24 * 60 * 60 * 1000;
  return null;
}

function sanitizeFilename(name) {
  return path.basename(String(name || 'model')).replace(/[^a-zA-Z0-9._-]/g, '_');
}

router.get('/login', (req, res, next) => {
  try {
    const state = crypto.randomBytes(16).toString('hex');
    req.session.googleOauthState = state;
    const url = getGoogleAuthUrl(state);
    return res.redirect(url);
  } catch (err) {
    return next(err);
  }
});

router.get('/callback', async (req, res) => {
  try {
    const { code, state, error, error_description: errorDescription } = req.query;
    if (error) {
      return res.redirect(`/?authError=${encodeURIComponent(String(errorDescription || error))}`);
    }
    if (!code || typeof code !== 'string') {
      return res.redirect('/?authError=Google%20authorization%20code%20missing');
    }
    if (!req.session?.googleOauthState || state !== req.session.googleOauthState) {
      return res.redirect('/?authError=Invalid%20Google%20OAuth%20state');
    }

    delete req.session.googleOauthState;
    const tokenBundle = await exchangeGoogleCode(code);
    const profile = await getGoogleProfile(tokenBundle.access_token);

    req.session.googleAuth = {
      ...tokenBundle,
      profile,
    };

    return res.redirect('/?tab=explorer&cloud=google');
  } catch (err) {
    return res.redirect(`/?authError=${encodeURIComponent(err.message)}`);
  }
});

router.post('/logout', (req, res) => {
  if (req.session) {
    delete req.session.googleAuth;
  }
  res.json({ ok: true });
});

router.get('/profile', async (req, res) => {
  try {
    const token = await getSessionGoogleToken(req);
    if (!token) {
      return res.json({
        authenticated: false,
        configured: config.google.isConfigured,
      });
    }
    let profile = token.profile;
    if (!profile) {
      profile = await getGoogleProfile(token.access_token);
      req.session.googleAuth.profile = profile;
    }
    return res.json({
      authenticated: true,
      configured: config.google.isConfigured,
      user: profile,
    });
  } catch {
    if (req.session) delete req.session.googleAuth;
    return res.json({
      authenticated: false,
      configured: config.google.isConfigured,
    });
  }
});

router.use(ensureGoogleAuth);

router.get('/tree', async (req, res, next) => {
  try {
    const id = String(req.query.id || '#');
    const driveId = String(req.query.driveId || '');
    const search = String(req.query.search || '').trim();

    if (search) {
      const results = await listDriveChildren(req.googleToken.access_token, { search });
      return res.json(results);
    }

    if (id === '#') {
      const roots = await listRootContainers(req.googleToken.access_token);
      return res.json(roots);
    }

    const items = await listDriveChildren(req.googleToken.access_token, {
      folderId: id,
      driveId,
    });
    return res.json(items);
  } catch (err) {
    return next(err);
  }
});

router.post('/translate', async (req, res, next) => {
  try {
    const { fileId, fileName, md5Checksum, size, rootFilename = '' } = req.body || {};
    if (!fileId || typeof fileId !== 'string') {
      return res.status(400).json({
        error: 'Google Drive fileId is required.',
        code: 'MISSING_FILE_ID',
      });
    }

    const meta = await getDriveFileMetadata(req.googleToken.access_token, fileId);
    const effectiveName = path.basename(String(fileName || meta.name || 'drive-model'));
    const effectiveSize = Number(size || meta.size || 0);
    const effectiveMd5 = String(md5Checksum || meta.md5Checksum || '').trim();
    const fileHash = effectiveMd5 ? `gdrive-md5:${effectiveMd5}` : `gdrive-id:${fileId}`;

    // Check SQLite cache before transferring anything from Google Drive
    const existing = findModelByHash(fileHash);
    if (existing) {
      if (config.isConfigured && existing.quality !== 'optimized') {
        try {
          const manifest = await getManifestStatus(existing.urn);
          await maybeTriggerOptimizedStage(existing.urn, manifest, existing.rootFilename);
          const updated = updateModelStatus(existing.urn, manifest) || existing;
          if (updated.status !== 'failed' && updated.status !== 'timeout') {
            return res.json({ cached: true, model: updated });
          }
        } catch {
          return res.json({ cached: true, model: existing });
        }
      } else {
        return res.json({ cached: true, model: existing });
      }
    }

    const { stream, contentLength } = await downloadDriveFileStream(
      req.googleToken.access_token,
      fileId
    );
    const objectKey = `${Date.now()}-${sanitizeFilename(effectiveName)}`;
    const uploaded = await uploadStreamToSignedS3(
      objectKey,
      stream,
      effectiveSize || contentLength
    );

    const cleanRoot = typeof rootFilename === 'string' ? rootFilename.trim() : '';
    clearAutoTriggeredStage(uploaded.urn);
    await translateFastPreview(uploaded.urn, {
      rootFilename: cleanRoot || undefined,
      fileName: effectiveName,
      force: false,
    });

    const model = upsertModel({
      urn: uploaded.urn,
      objectKey: uploaded.objectKey,
      name: effectiveName,
      size: effectiveSize || uploaded.size || 0,
      fileHash,
      rootFilename: cleanRoot || null,
      status: 'inprogress',
      progress: '0%',
      quality: 'none',
      previewStatus: 'inprogress',
      optimizedStatus: 'n/a',
      hasThumbnail: false,
      bucketPolicy: config.aps.bucketPolicy,
      ossExpiresAt: computeOssExpiry(),
    });

    return res.status(201).json({ cached: false, model });
  } catch (err) {
    return next(err);
  }
});

export default router;
