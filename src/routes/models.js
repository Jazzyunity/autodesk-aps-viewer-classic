import path from 'node:path';
import { Router } from 'express';
import { config, decodeUrn } from '../config.js';
import {
  clearAutoTriggeredStage,
  deleteManifest,
  getManifestStatus,
  getSupportedFormats,
  maybeTriggerOptimizedStage,
  translateFastPreview,
  translateObject,
} from '../services/apsDerivatives.js';
import {
  completeSignedUpload,
  deleteObject,
  getSignedUploadUrls,
  listObjects,
} from '../services/apsOss.js';
import {
  deleteStoredModel,
  findModelByHash,
  findModelByUrn,
  listStoredModels,
  updateModelStatus,
  upsertModel,
} from '../services/modelStore.js';
import { buildXlsxBuffer } from '../services/xlsxBuilder.js';

const router = Router();

function computeOssExpiry(policy = config.aps.bucketPolicy) {
  if (policy === 'transient') return Date.now() + 24 * 60 * 60 * 1000;
  if (policy === 'temporary') return Date.now() + 30 * 24 * 60 * 60 * 1000;
  return null;
}

function sanitizeFilename(name) {
  return path.basename(String(name || 'model')).replace(/[^a-zA-Z0-9._-]/g, '_');
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

router.get('/', async (_req, res, next) => {
  try {
    const stored = listStoredModels();
    const byUrn = new Map(stored.map((m) => [m.urn, m]));

    if (config.isConfigured) {
      try {
        const ossObjects = await listObjects();
        for (const obj of ossObjects) {
          if (!byUrn.has(obj.urn)) {
            const inserted = upsertModel({
              urn: obj.urn,
              objectKey: obj.objectKey,
              name: obj.name,
              size: obj.size,
              status: 'n/a',
              progress: '0%',
              bucketPolicy: config.aps.bucketPolicy,
              ossExpiresAt: computeOssExpiry(),
            });
            byUrn.set(obj.urn, inserted);
          }
        }
      } catch {
        // Keep serving locally cached models even if OSS listing fails
      }
    }

    const models = Array.from(byUrn.values());

    // Refresh manifest status for models not yet in full SVF2 optimized quality
    if (config.isConfigured) {
      const pending = models.filter((m) => m.quality !== 'optimized');
      await mapWithConcurrency(pending, 5, async (model) => {
        try {
          const manifest = await getManifestStatus(model.urn);
          await maybeTriggerOptimizedStage(model.urn, manifest, model.rootFilename);
          if (
            manifest.status !== model.status ||
            manifest.progress !== model.progress ||
            manifest.quality !== model.quality ||
            manifest.optimized.status !== model.optimizedStatus
          ) {
            const updated = updateModelStatus(model.urn, manifest);
            if (updated) Object.assign(model, updated);
          }
        } catch {
          // Preserve stored status if manifest query fails transiently
        }
      });
    }

    models.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return res.json(models);
  } catch (err) {
    return next(err);
  }
});

router.get('/formats', async (_req, res, next) => {
  try {
    const formats = await getSupportedFormats();
    return res.json({ formats });
  } catch (err) {
    return next(err);
  }
});

router.post('/upload/init', async (req, res, next) => {
  try {
    const {
      fileName,
      fileSize = 0,
      fileHash = '',
      parts = 1,
      firstPart = 1,
      uploadKey,
      objectKey: requestedObjectKey,
    } = req.body || {};

    if (!fileName || typeof fileName !== 'string') {
      return res.status(400).json({
        error: 'fileName is required.',
        code: 'MISSING_FILENAME',
      });
    }

    if (config.maxUploadBytes > 0 && Number(fileSize) > config.maxUploadBytes) {
      return res.status(413).json({
        error: `File exceeds maximum allowed upload size of ${config.maxUploadMb} MB.`,
        code: 'LIMIT_FILE_SIZE',
      });
    }

    if (!uploadKey && fileHash) {
      const existing = findModelByHash(String(fileHash));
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
    }

    const objectKey =
      requestedObjectKey && typeof requestedObjectKey === 'string'
        ? requestedObjectKey
        : `${Date.now()}-${sanitizeFilename(fileName)}`;

    const signed = await getSignedUploadUrls(objectKey, {
      parts,
      firstPart,
      uploadKey,
    });

    return res.json({
      cached: false,
      ...signed,
      fileName: path.basename(fileName),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * Finalizes Direct-to-S3 upload and starts Stage 1 (Fast Preview SVF) immediately.
 */
router.post('/upload/complete', async (req, res, next) => {
  try {
    const {
      objectKey,
      fileName,
      fileSize = 0,
      fileHash = '',
      uploadKey,
      eTags,
      rootFilename = '',
    } = req.body || {};

    if (!objectKey || !uploadKey) {
      return res.status(400).json({
        error: 'objectKey and uploadKey are required to finalize upload.',
        code: 'MISSING_UPLOAD_PARAMS',
      });
    }

    const uploaded = await completeSignedUpload(objectKey, {
      uploadKey,
      size: fileSize,
      eTags,
    });

    const effectiveName = path.basename(String(fileName || uploaded.name));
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
      size: Number(fileSize) || uploaded.size || 0,
      fileHash: fileHash ? String(fileHash) : null,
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

    return res.status(201).json(model);
  } catch (err) {
    return next(err);
  }
});

router.get('/:urn/status', async (req, res, next) => {
  try {
    const stored = findModelByUrn(req.params.urn);
    const manifest = await getManifestStatus(req.params.urn);
    await maybeTriggerOptimizedStage(req.params.urn, manifest, stored?.rootFilename);

    if (stored) {
      updateModelStatus(req.params.urn, manifest);
    }
    return res.json(manifest);
  } catch (err) {
    return next(err);
  }
});

router.post('/:urn/translate', async (req, res, next) => {
  try {
    const stored = findModelByUrn(req.params.urn);
    const { rootFilename, force = false, mode = 'optimized' } = req.body || {};
    const effectiveRoot = rootFilename || stored?.rootFilename || undefined;

    if (force) {
      clearAutoTriggeredStage(req.params.urn);
    }

    const job = await translateObject(
      req.params.urn,
      effectiveRoot,
      Boolean(force),
      mode === 'fast' ? 'fast' : 'optimized',
      stored?.name || ''
    );

    if (stored) {
      updateModelStatus(req.params.urn, {
        status: stored.previewStatus === 'success' && mode !== 'fast' ? 'preview' : 'inprogress',
        progress: '0%',
        previewStatus: mode === 'fast' ? 'inprogress' : stored.previewStatus,
        optimizedStatus: mode === 'fast' ? stored.optimizedStatus : 'inprogress',
        hasThumbnail: stored.hasThumbnail,
      });
    }

    return res.json({
      urn: req.params.urn,
      result: job?.result || 'created',
      mode,
      status: 'inprogress',
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/export-xlsx', (req, res, next) => {
  try {
    const { filename, modelName, sheets } = req.body || {};
    if (!Array.isArray(sheets) || sheets.length === 0) {
      return res.status(400).json({
        error: 'Non-empty sheets array is required to generate an Excel workbook.',
        code: 'INVALID_WORKSHEET_PAYLOAD',
      });
    }

    const rawBase = String(filename || modelName || 'revit-worksheet')
      .replace(/\.(rvt|xlsx)$/i, '')
      .trim();
    const safeBase = sanitizeFilename(rawBase || 'revit-worksheet');
    const buffer = buildXlsxBuffer(sheets);

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${safeBase}.xlsx"`);
    return res.status(200).send(buffer);
  } catch (err) {
    return next(err);
  }
});

router.delete('/:urn', async (req, res, next) => {
  try {
    const { urn } = req.params;
    const stored = findModelByUrn(urn);
    let objectName = (
      req.query.objectName ||
      req.body?.objectName ||
      stored?.objectKey ||
      ''
    )
      .toString()
      .trim();

    if (!objectName) {
      const decoded = decodeUrn(urn);
      const slashIndex = decoded.indexOf('/');
      if (slashIndex !== -1) {
        objectName = decoded.slice(slashIndex + 1);
      }
    }

    clearAutoTriggeredStage(urn);
    if (config.isConfigured) {
      await deleteManifest(urn).catch(() => {});
      if (objectName) {
        await deleteObject(objectName).catch(() => {});
      }
    }

    deleteStoredModel(urn);
    return res.json({ ok: true, name: objectName || stored?.name || urn, urn });
  } catch (err) {
    return next(err);
  }
});

export default router;
