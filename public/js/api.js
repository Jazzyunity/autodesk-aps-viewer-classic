const CHUNK_SIZE = 25 * 1024 * 1024; // 25 MB per S3 part (above S3 5 MB minimum)
const MAX_URLS_PER_BATCH = 25;
const PARALLEL_CHUNKS = 3;

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
  });

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    const err = new Error(data?.error || `Request failed with status ${response.status}`);
    err.status = response.status;
    err.code = data?.code || 'HTTP_ERROR';
    err.data = data;
    throw err;
  }

  return data;
}

function bufferToHex(arrayBuffer) {
  return Array.from(new Uint8Array(arrayBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Computes a fast deterministic fingerprint for deduplicating models against the local DB.
 * Uses full SHA-256 for files <= 100 MB, and sampled SHA-256 (size + head/mid/tail) for larger CAD files.
 * @param {File} file
 */
export async function computeFileHash(file) {
  if (!window.crypto?.subtle) {
    return `meta:${file.name}:${file.size}:${file.lastModified}`;
  }

  if (file.size <= 100 * 1024 * 1024) {
    const buffer = await file.arrayBuffer();
    const digest = await window.crypto.subtle.digest('SHA-256', buffer);
    return `sha256:${bufferToHex(digest)}`;
  }

  const sampleSize = 4 * 1024 * 1024;
  const midStart = Math.max(0, Math.floor(file.size / 2 - sampleSize / 2));
  const tailStart = Math.max(0, file.size - sampleSize);

  const [head, mid, tail] = await Promise.all([
    file.slice(0, sampleSize).arrayBuffer(),
    file.slice(midStart, midStart + sampleSize).arrayBuffer(),
    file.slice(tailStart, file.size).arrayBuffer(),
  ]);

  const sizeBuf = new ArrayBuffer(8);
  new DataView(sizeBuf).setBigUint64(0, BigInt(file.size));

  const combined = new Uint8Array(8 + head.byteLength + mid.byteLength + tail.byteLength);
  let offset = 0;
  for (const part of [sizeBuf, head, mid, tail]) {
    combined.set(new Uint8Array(part), offset);
    offset += part.byteLength;
  }

  const digest = await window.crypto.subtle.digest('SHA-256', combined);
  return `fast-sha256:${bufferToHex(digest)}`;
}

function putChunkToS3(url, blob, onByteProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && typeof onByteProgress === 'function') {
        onByteProgress(evt.loaded);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const rawEtag = xhr.getResponseHeader('ETag') || xhr.getResponseHeader('etag') || '';
        resolve(rawEtag.replace(/"/g, '').trim());
      } else {
        reject(new Error(`S3 chunk upload failed with HTTP ${xhr.status}`));
      }
    };

    xhr.onerror = () => reject(new Error('Network error during Direct-to-S3 upload.'));
    xhr.send(blob);
  });
}

async function putChunkWithRetry(url, blob, onByteProgress, maxRetries = 3) {
  let attempt = 0;
  while (true) {
    try {
      return await putChunkToS3(url, blob, onByteProgress);
    } catch (err) {
      attempt += 1;
      if (attempt >= maxRetries) throw err;
      onByteProgress(0);
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
}

export const api = {
  getConfig: () => requestJson('/api/config'),
  getHealth: () => requestJson('/api/health'),

  // Auth
  getProfile: () => requestJson('/api/auth/profile'),
  logout: () => requestJson('/api/auth/logout', { method: 'POST' }),
  getViewerToken: (source = 'public') =>
    requestJson(`/api/auth/token?source=${encodeURIComponent(source)}`),

  // Google Drive
  getGoogleProfile: () => requestJson('/api/google/profile'),
  logoutGoogle: () => requestJson('/api/google/logout', { method: 'POST' }),
  getGoogleTree: ({ id = '#', driveId = '', search = '' } = {}) => {
    const qs = new URLSearchParams({ id });
    if (driveId) qs.set('driveId', driveId);
    if (search) qs.set('search', search);
    return requestJson(`/api/google/tree?${qs.toString()}`);
  },
  translateGoogleFile: (payload) =>
    requestJson('/api/google/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  exportRevitWorksheetToDrive: (payload) =>
    requestJson('/api/google/export-worksheet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  downloadXlsxWorkbook: async (payload) => {
    const resp = await fetch('/api/models/export-xlsx', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const data = await resp.json().catch(() => ({}));
      const err = new Error(data.error || `Excel export failed (${resp.status})`);
      err.status = resp.status;
      throw err;
    }
    return resp.blob();
  },

  // OSS Models & Local SQLite Registry
  listModels: () => requestJson('/api/models'),
  getFormats: () => requestJson('/api/models/formats'),
  getModelStatus: (urn) => requestJson(`/api/models/${encodeURIComponent(urn)}/status`),
  translateModel: (urn, { rootFilename, force = false } = {}) =>
    requestJson(`/api/models/${encodeURIComponent(urn)}/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootFilename, force }),
    }),
  deleteModel: (urn, objectName = '') =>
    requestJson(`/api/models/${encodeURIComponent(urn)}?objectName=${encodeURIComponent(objectName)}`, {
      method: 'DELETE',
    }),

  /**
   * Direct-to-S3 multipart upload with client-side hash deduplication against local DB.
   */
  uploadModelDirect: async (file, { rootFilename = '', onProgress, onStatus } = {}) => {
    onStatus?.('Computing file fingerprint...');
    const fileHash = await computeFileHash(file);

    const totalParts = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
    const firstBatchSize = Math.min(MAX_URLS_PER_BATCH, totalParts);

    const init = await requestJson('/api/models/upload/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: file.name,
        fileSize: file.size,
        fileHash,
        parts: firstBatchSize,
        firstPart: 1,
      }),
    });

    if (init.cached && init.model) {
      return { cached: true, model: init.model };
    }

    const { uploadKey, objectKey } = init;
    const allUrls = [...(init.urls || [])];

    // Fetch additional signed URL batches for multi-GB files (> 625 MB)
    for (let nextPart = firstBatchSize + 1; nextPart <= totalParts; nextPart += MAX_URLS_PER_BATCH) {
      const batchParts = Math.min(MAX_URLS_PER_BATCH, totalParts - nextPart + 1);
      const nextBatch = await requestJson('/api/models/upload/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: file.name,
          fileSize: file.size,
          parts: batchParts,
          firstPart: nextPart,
          uploadKey,
          objectKey,
        }),
      });
      allUrls.push(...(nextBatch.urls || []));
    }

    const partBytes = new Array(totalParts).fill(0);
    const eTags = new Array(totalParts).fill('');
    let cursor = 0;

    const reportProgress = () => {
      if (typeof onProgress !== 'function') return;
      const uploadedBytes = partBytes.reduce((sum, v) => sum + v, 0);
      const pct = file.size > 0 ? Math.min(100, Math.round((uploadedBytes / file.size) * 100)) : 100;
      onProgress(pct);
    };

    const worker = async () => {
      while (cursor < totalParts) {
        const index = cursor++;
        const start = index * CHUNK_SIZE;
        const end = Math.min(file.size, start + CHUNK_SIZE);
        const chunkBlob = file.slice(start, end);

        const etag = await putChunkWithRetry(allUrls[index], chunkBlob, (loaded) => {
          partBytes[index] = loaded;
          reportProgress();
        });
        partBytes[index] = chunkBlob.size;
        eTags[index] = etag;
        reportProgress();
      }
    };

    onStatus?.(`Uploading directly to Autodesk S3 (${totalParts} part${totalParts > 1 ? 's' : ''})...`);
    const workers = Array.from({ length: Math.min(PARALLEL_CHUNKS, totalParts) }, () => worker());
    await Promise.all(workers);

    onStatus?.('Finalizing S3 upload & starting SVF2 translation...');
    const validEtags = eTags.every(Boolean) ? eTags : undefined;

    const model = await requestJson('/api/models/upload/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        objectKey,
        fileName: file.name,
        fileSize: file.size,
        fileHash,
        uploadKey,
        eTags: validEtags,
        rootFilename,
      }),
    });

    return { cached: false, model };
  },

  // Hubs (3-legged)
  getHubs: () => requestJson('/api/hubs'),
  getProjects: (hubId) => requestJson(`/api/hubs/${encodeURIComponent(hubId)}/projects`),
  getTopFolders: (hubId, projectId) =>
    requestJson(`/api/hubs/${encodeURIComponent(hubId)}/projects/${encodeURIComponent(projectId)}/folders`),
  getFolderContents: (projectId, folderId) =>
    requestJson(`/api/hubs/projects/${encodeURIComponent(projectId)}/folders/${encodeURIComponent(folderId)}/contents`),
  getItemVersions: (projectId, itemId) =>
    requestJson(`/api/hubs/projects/${encodeURIComponent(projectId)}/items/${encodeURIComponent(itemId)}/versions`),

  // Share Links
  createShareLink: (payload) =>
    requestJson('/api/share', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  inspectShareToken: (token) =>
    requestJson(`/api/share/inspect?token=${encodeURIComponent(token)}`),
  unlockShareToken: (token, password) =>
    requestJson('/api/share/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password }),
    }),

  // Local SQLite 3D Part Issues & Comments
  listIssues: (urn, { dbId, status } = {}) => {
    const qs = new URLSearchParams({ urn });
    if (dbId !== undefined && dbId !== null && dbId !== '') qs.set('dbId', String(dbId));
    if (status && status !== 'all') qs.set('status', status);
    return requestJson(`/api/issues?${qs.toString()}`);
  },
  getIssue: (id) => requestJson(`/api/issues/${encodeURIComponent(id)}`),
  createIssue: (payload) =>
    requestJson('/api/issues', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  updateIssue: (id, payload) =>
    requestJson(`/api/issues/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  deleteIssue: (id) =>
    requestJson(`/api/issues/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  addIssueComment: (issueId, payload) =>
    requestJson(`/api/issues/${encodeURIComponent(issueId)}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  deleteIssueComment: (issueId, commentId) =>
    requestJson(
      `/api/issues/${encodeURIComponent(issueId)}/comments/${encodeURIComponent(commentId)}`,
      { method: 'DELETE' }
    ),
};
