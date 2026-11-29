import { ModelDerivativeClient, OutputType, Region, View } from '@aps_sdk/model-derivative';
import { config } from '../config.js';
import { getInternalToken, sdkManager } from './apsAuth.js';

const modelDerivativeClient = new ModelDerivativeClient({ sdkManager });
const TWO_D_EXTENSIONS = new Set(['dwg', 'dxf', 'pdf', 'dgn', 'idw']);
const autoTriggeredOptimized = new Set();

let formatsCache = {
  expiresAt: 0,
  formats: [],
};

function resolveDerivativeRegion() {
  return config.aps.region === 'EMEA' ? Region.Emea : Region.Us;
}

function getHttpStatus(err) {
  return err?.axiosError?.response?.status ?? err?.response?.status ?? err?.statusCode ?? err?.status;
}

export function isLikely2DOnly(filename = '') {
  const ext = String(filename || '').split('.').pop()?.toLowerCase() || '';
  return TWO_D_EXTENSIONS.has(ext);
}

/**
 * Stage 1 (Fast Preview): Translates to SVF (3D only for 3D models, 2D+3D for drawings),
 * omitting master views and SVF2 mesh packing for fastest initial display.
 * @param {string} urn
 * @param {{ rootFilename?: string, fileName?: string, force?: boolean }} [opts]
 */
export async function translateFastPreview(urn, { rootFilename, fileName = '', force = false } = {}) {
  const { access_token: accessToken } = await getInternalToken();
  const input = { urn };
  if (rootFilename) {
    input.compressedUrn = true;
    input.rootFilename = rootFilename;
  }

  const views = isLikely2DOnly(fileName || rootFilename) ? [View._2d, View._3d] : [View._3d];

  const jobPayload = {
    input,
    output: {
      formats: [
        {
          type: OutputType.Svf,
          views,
        },
      ],
    },
  };

  return modelDerivativeClient.startJob(jobPayload, {
    region: resolveDerivativeRegion(),
    xAdsForce: force,
    accessToken,
  });
}

/**
 * Stage 2 (Optimized Full Quality): Translates to SVF2 with 2D + 3D views + Master Views.
 * Uses xAdsForce=false by default so an active SVF preview stays available while SVF2 builds.
 * @param {string} urn
 * @param {{ rootFilename?: string, force?: boolean }} [opts]
 */
export async function translateOptimizedSvf2(urn, { rootFilename, force = false } = {}) {
  const { access_token: accessToken } = await getInternalToken();
  const input = { urn };
  if (rootFilename) {
    input.compressedUrn = true;
    input.rootFilename = rootFilename;
  }

  const jobPayload = {
    input,
    output: {
      formats: [
        {
          type: OutputType.Svf2,
          views: [View._2d, View._3d],
          advanced: {
            generateMasterViews: true,
          },
        },
      ],
    },
  };

  return modelDerivativeClient.startJob(jobPayload, {
    region: resolveDerivativeRegion(),
    xAdsForce: force,
    accessToken,
  });
}

/**
 * Dispatches either 'fast' (SVF preview) or 'optimized' (SVF2 full quality) translation.
 * @param {string} urn
 * @param {string} [rootFilename]
 * @param {boolean} [force=false]
 * @param {'fast'|'optimized'} [mode='optimized']
 * @param {string} [fileName='']
 */
export async function translateObject(
  urn,
  rootFilename,
  force = false,
  mode = 'optimized',
  fileName = ''
) {
  if (mode === 'fast') {
    return translateFastPreview(urn, { rootFilename, fileName, force });
  }
  return translateOptimizedSvf2(urn, { rootFilename, force });
}

/**
 * Pure parser separating Stage 1 (SVF preview) and Stage 2 (SVF2 optimized) status from an APS Manifest.
 * @param {import('@aps_sdk/model-derivative').Manifest | null} manifest
 */
export function parseManifestDerivatives(manifest) {
  if (!manifest) {
    return {
      status: 'n/a',
      progress: '0%',
      quality: 'none',
      preview: { format: 'svf', status: 'n/a', progress: '0%' },
      optimized: { format: 'svf2', status: 'n/a', progress: '0%' },
      hasThumbnail: false,
      messages: [],
    };
  }

  const derivatives = manifest.derivatives || [];
  const svfDeriv = derivatives.find((d) => String(d.outputType || '').toLowerCase() === 'svf');
  const svf2Deriv = derivatives.find((d) => String(d.outputType || '').toLowerCase() === 'svf2');

  const previewStatus = svfDeriv?.status || 'n/a';
  const previewProgress = svfDeriv?.progress || (previewStatus === 'success' ? 'complete' : '0%');
  const optimizedStatus = svf2Deriv?.status || 'n/a';
  const optimizedProgress = svf2Deriv?.progress || (optimizedStatus === 'success' ? 'complete' : '0%');

  const messages = [];
  for (const derivative of derivatives) {
    for (const msg of derivative?.messages || []) {
      messages.push({
        type: msg.type || 'info',
        code: msg.code || '',
        message: Array.isArray(msg.message) ? msg.message.join(' ') : String(msg.message || ''),
      });
    }
    for (const child of derivative?.children || []) {
      for (const msg of child?.messages || []) {
        messages.push({
          type: msg.type || 'info',
          code: msg.code || '',
          message: Array.isArray(msg.message) ? msg.message.join(' ') : String(msg.message || ''),
        });
      }
    }
  }

  let quality = 'none';
  let status = manifest.status || 'n/a';
  let progress = manifest.progress || '0%';

  if (optimizedStatus === 'success') {
    quality = 'optimized';
    status = 'success';
    progress = 'complete';
  } else if (previewStatus === 'success') {
    quality = 'preview';
    status = 'preview';
    progress = optimizedStatus !== 'n/a' ? optimizedProgress : 'complete';
  } else if (svfDeriv) {
    status = previewStatus;
    progress = previewProgress;
  } else if (svf2Deriv) {
    status = optimizedStatus;
    progress = optimizedProgress;
  }

  return {
    status,
    progress,
    quality,
    preview: {
      format: 'svf',
      status: previewStatus,
      progress: previewProgress,
    },
    optimized: {
      format: 'svf2',
      status: optimizedStatus,
      progress: optimizedProgress,
    },
    hasThumbnail: manifest.hasThumbnail === 'true',
    messages,
  };
}

/**
 * Fetches and normalizes the translation manifest status for a URN.
 * @param {string} urn
 */
export async function getManifestStatus(urn) {
  const { access_token: accessToken } = await getInternalToken();
  try {
    const manifest = await modelDerivativeClient.getManifest(urn, {
      region: resolveDerivativeRegion(),
      accessToken,
    });
    return parseManifestDerivatives(manifest);
  } catch (err) {
    if (getHttpStatus(err) === 404) {
      return parseManifestDerivatives(null);
    }
    throw err;
  }
}

/**
 * Automatically fires Stage 2 (SVF2 optimized) once Stage 1 (SVF preview) completes,
 * guarded by an in-memory Set to prevent duplicate job submissions.
 */
export async function maybeTriggerOptimizedStage(urn, manifest, rootFilename) {
  if (
    manifest?.preview?.status === 'success' &&
    manifest?.optimized?.status === 'n/a' &&
    !autoTriggeredOptimized.has(urn)
  ) {
    autoTriggeredOptimized.add(urn);
    try {
      await translateOptimizedSvf2(urn, {
        rootFilename: rootFilename || undefined,
        force: false,
      });
      manifest.optimized.status = 'inprogress';
      manifest.optimized.progress = '0%';
    } catch {
      autoTriggeredOptimized.delete(urn);
    }
  }
  return manifest;
}

export function clearAutoTriggeredStage(urn) {
  autoTriggeredOptimized.delete(urn);
}

/**
 * Deletes the translation manifest and derivatives for a URN.
 * @param {string} urn
 */
export async function deleteManifest(urn) {
  const { access_token: accessToken } = await getInternalToken();
  try {
    await modelDerivativeClient.deleteManifest(urn, {
      region: resolveDerivativeRegion(),
      accessToken,
    });
  } catch (err) {
    if (getHttpStatus(err) !== 404) {
      throw err;
    }
  }
}

/**
 * Retrieves supported SVF2/SVF input extensions, cached for 1 hour.
 * @returns {Promise<string[]>}
 */
export async function getSupportedFormats() {
  if (formatsCache.expiresAt > Date.now() && formatsCache.formats.length > 0) {
    return formatsCache.formats;
  }

  const { access_token: accessToken } = await getInternalToken();
  const resp = await modelDerivativeClient.getFormats({ accessToken });
  const svf2Formats = resp?.formats?.svf2 || [];
  const svfFormats = resp?.formats?.svf || [];
  const merged = Array.from(new Set([...svf2Formats, ...svfFormats])).sort();

  formatsCache = {
    expiresAt: Date.now() + 60 * 60 * 1000,
    formats: merged,
  };
  return merged;
}
