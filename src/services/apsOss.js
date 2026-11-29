import { OssClient, PolicyKey, Region } from '@aps_sdk/oss';
import { config, urnify } from '../config.js';
import { getInternalToken, sdkManager } from './apsAuth.js';

const ossClient = new OssClient({ sdkManager });
const verifiedBuckets = new Set();

function resolveOssRegion() {
  return config.aps.region === 'EMEA' ? Region.Emea : Region.Us;
}

function resolvePolicyKey() {
  switch (config.aps.bucketPolicy) {
    case 'persistent':
      return PolicyKey.Persistent;
    case 'temporary':
      return PolicyKey.Temporary;
    case 'transient':
    default:
      return PolicyKey.Transient;
  }
}

function getHttpStatus(err) {
  return err?.axiosError?.response?.status ?? err?.response?.status ?? err?.statusCode ?? err?.status;
}

/**
 * Ensures the target OSS bucket exists, caching verification per process lifetime.
 * @param {string} [bucketKey]
 */
export async function ensureBucketExists(bucketKey = config.aps.bucket) {
  if (!bucketKey) {
    const err = new Error('APS_BUCKET or APS_CLIENT_ID must be configured to resolve an OSS bucket.');
    err.status = 503;
    err.code = 'APS_NOT_CONFIGURED';
    throw err;
  }

  if (verifiedBuckets.has(bucketKey)) {
    return bucketKey;
  }

  const { access_token: accessToken } = await getInternalToken();
  try {
    await ossClient.getBucketDetails(bucketKey, { accessToken });
    verifiedBuckets.add(bucketKey);
    return bucketKey;
  } catch (err) {
    if (getHttpStatus(err) === 404) {
      await ossClient.createBucket(
        resolveOssRegion(),
        {
          bucketKey,
          policyKey: resolvePolicyKey(),
        },
        { accessToken }
      );
      verifiedBuckets.add(bucketKey);
      return bucketKey;
    }
    throw err;
  }
}

/**
 * Lists all objects currently present in the configured OSS bucket.
 * @returns {Promise<Array<{ name: string, objectKey: string, objectId: string, urn: string, size: number, sha1: string }>>}
 */
export async function listObjects() {
  const bucketKey = await ensureBucketExists();
  const { access_token: accessToken } = await getInternalToken();

  const items = [];
  let startAt;

  do {
    const resp = await ossClient.getObjects(bucketKey, {
      limit: 100,
      startAt,
      accessToken,
    });
    const batch = resp?.items || [];
    for (const obj of batch) {
      items.push({
        name: obj.objectKey,
        objectKey: obj.objectKey,
        objectId: obj.objectId,
        urn: urnify(obj.objectId),
        size: obj.size || 0,
        sha1: obj.sha1 || '',
      });
    }
    if (resp?.next && batch.length > 0) {
      const nextUrl = new URL(resp.next, 'https://developer.api.autodesk.com');
      startAt = nextUrl.searchParams.get('startAt') || undefined;
    } else {
      startAt = undefined;
    }
  } while (startAt);

  return items;
}

/**
 * Generates direct-to-S3 signed upload URLs for single-part or multipart browser uploads.
 * @param {string} objectKey
 * @param {{ parts?: number, firstPart?: number, uploadKey?: string, minutesExpiration?: number }} [opts]
 */
export async function getSignedUploadUrls(
  objectKey,
  { parts = 1, firstPart = 1, uploadKey, minutesExpiration = 15 } = {}
) {
  const bucketKey = await ensureBucketExists();
  const { access_token: accessToken } = await getInternalToken();

  const clampedParts = Math.min(25, Math.max(1, Number(parts) || 1));
  const clampedFirstPart = Math.max(1, Number(firstPart) || 1);

  const signed = await ossClient.signedS3Upload(bucketKey, objectKey, {
    parts: clampedParts,
    firstPart: clampedFirstPart,
    ...(uploadKey ? { uploadKey } : {}),
    minutesExpiration,
    useAcceleration: true,
    accessToken,
  });

  return {
    bucketKey,
    objectKey,
    uploadKey: signed.uploadKey,
    urls: signed.urls || [],
    urlExpiration: signed.urlExpiration,
    uploadExpiration: signed.uploadExpiration,
  };
}

/**
 * Completes a direct-to-S3 signed upload so OSS assembles the uploaded parts.
 * @param {string} objectKey
 * @param {{ uploadKey: string, size?: number, eTags?: string[] }} params
 */
export async function completeSignedUpload(objectKey, { uploadKey, size, eTags } = {}) {
  const bucketKey = await ensureBucketExists();
  const { access_token: accessToken } = await getInternalToken();

  const body = { uploadKey };
  if (Number.isFinite(Number(size)) && Number(size) > 0) {
    body.size = Number(size);
  }
  if (Array.isArray(eTags) && eTags.length > 0) {
    body.eTags = eTags;
  }

  const completed = await ossClient.completeSignedS3Upload(
    bucketKey,
    objectKey,
    'application/json',
    body,
    { accessToken }
  );

  const objectId =
    completed?.objectId || `urn:adsk.objects:os.object:${bucketKey}/${objectKey}`;

  return {
    name: completed?.objectKey || objectKey,
    objectKey: completed?.objectKey || objectKey,
    objectId,
    urn: urnify(objectId),
    size: completed?.size || Number(size) || 0,
    sha1: completed?.sha1 || '',
  };
}

/**
 * Streams a ReadableStream / async iterable directly into Autodesk OSS signed S3 URLs
 * in 25 MB parts (above S3's 5 MB multipart minimum) without touching local disk.
 * @param {string} objectKey
 * @param {AsyncIterable<Uint8Array>} readableStream
 * @param {number} [expectedSize=0]
 */
export async function uploadStreamToSignedS3(objectKey, readableStream, expectedSize = 0) {
  const PART_SIZE = 25 * 1024 * 1024;
  const BATCH_SIZE = 25;

  let uploadKey;
  let pendingUrls = [];
  let nextFirstPart = 1;
  let partIndex = 0;
  let totalBytes = 0;
  const eTags = [];

  const fetchNextUrl = async () => {
    if (pendingUrls.length === 0) {
      const estimatedRemaining =
        expectedSize > totalBytes
          ? Math.ceil((expectedSize - totalBytes) / PART_SIZE)
          : 5;
      const partsToRequest = Math.min(BATCH_SIZE, Math.max(1, estimatedRemaining));
      const signed = await getSignedUploadUrls(objectKey, {
        parts: partsToRequest,
        firstPart: nextFirstPart,
        uploadKey,
        minutesExpiration: 30,
      });
      uploadKey = signed.uploadKey;
      pendingUrls = [...(signed.urls || [])];
      nextFirstPart += pendingUrls.length;
    }
    return pendingUrls.shift();
  };

  const uploadPart = async (buffer) => {
    partIndex += 1;
    totalBytes += buffer.length;
    const url = await fetchNextUrl();
    const putResp = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Length': String(buffer.length) },
      body: buffer,
    });
    if (!putResp.ok) {
      throw new Error(`Direct S3 part ${partIndex} failed with status ${putResp.status}`);
    }
    const rawEtag = putResp.headers.get('etag') || '';
    eTags.push(rawEtag.replace(/"/g, '').trim());
  };

  let bufferedChunks = [];
  let bufferedBytes = 0;

  const flushExactPart = async () => {
    const merged = Buffer.concat(bufferedChunks, bufferedBytes);
    const part = merged.subarray(0, PART_SIZE);
    const remainder = merged.subarray(PART_SIZE);
    await uploadPart(part);
    bufferedChunks = remainder.length > 0 ? [remainder] : [];
    bufferedBytes = remainder.length;
  };

  for await (const chunk of readableStream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (buf.length === 0) continue;
    bufferedChunks.push(buf);
    bufferedBytes += buf.length;
    while (bufferedBytes >= PART_SIZE) {
      await flushExactPart();
    }
  }

  if (bufferedBytes > 0 || partIndex === 0) {
    const finalPart = bufferedBytes > 0 ? Buffer.concat(bufferedChunks, bufferedBytes) : Buffer.alloc(0);
    await uploadPart(finalPart);
  }

  const validETags = eTags.every(Boolean) ? eTags : undefined;
  return completeSignedUpload(objectKey, {
    uploadKey,
    size: totalBytes,
    eTags: validETags,
  });
}

/**
 * Uploads a file (by path or Buffer) to OSS using server-side signed S3 transfer.
 * @param {string} objectName
 * @param {string|Buffer} sourcePathOrBuffer
 */
export async function uploadObject(objectName, sourcePathOrBuffer) {
  const bucketKey = await ensureBucketExists();
  const { access_token: accessToken } = await getInternalToken();
  const uploaded = await ossClient.uploadObject(bucketKey, objectName, sourcePathOrBuffer, {
    accessToken,
  });
  return {
    name: uploaded.objectKey || objectName,
    objectKey: uploaded.objectKey || objectName,
    objectId: uploaded.objectId,
    urn: urnify(uploaded.objectId),
    size: uploaded.size || 0,
    sha1: uploaded.sha1 || '',
  };
}

/**
 * Deletes an object from the configured OSS bucket (ignores 404 for expired transient objects).
 * @param {string} objectName
 */
export async function deleteObject(objectName) {
  const bucketKey = await ensureBucketExists();
  const { access_token: accessToken } = await getInternalToken();
  try {
    await ossClient.deleteObject(bucketKey, objectName, { accessToken });
  } catch (err) {
    if (getHttpStatus(err) !== 404) {
      throw err;
    }
  }
}
