---
name: aps-sdk-backend
description: >-
  Use when editing or debugging Node.js backend services, routes, OAuth flows,
  OSS Direct-to-S3 uploads, Google Drive streaming, or the local SQLite model
  registry in this repository.
---

# APS Backend & Storage Cheat Sheet

## Module Map (`src/`)
- `config.js`: Env config, `getConfigStatus()`, `urnify()`, `decodeUrn()`.
- `app.js`: `createApp({ dbPath })` Express factory, Helmet CSP (`https://*.amazonaws.com` allowed for S3), static/vendor routes.
- `server.js`: HTTP entrypoint + graceful `closeModelStore()` shutdown.
- `services/apsAuth.js`: 2L token cache + in-flight deduplication; 3L OAuth + `ensureUserAuth` middleware.
- `services/apsOss.js`: `ensureBucketExists`, `getSignedUploadUrls`, `completeSignedUpload`, `uploadStreamToSignedS3` (25 MB parts), `listObjects`, `deleteObject` (ignores 404).
- `services/apsDerivatives.js`: 2-stage translation (`translateFastPreview` SVF 3D-only → `translateOptimizedSvf2` SVF2 2D+3D+MasterViews), `parseManifestDerivatives`, `maybeTriggerOptimizedStage`, `getSupportedFormats` (1h cache).
- `services/apsHubs.js`: `getHubs`, `getProjects`, `getTopFolders`, `getFolderContents`, `getItemVersions`.
- `services/googleDrive.js`: Native `fetch` OAuth2 (`https://www.googleapis.com/auth/drive` scope) + Drive v3 (`supportsAllDrives=true`), `ensureGoogleAuth`, `listRootContainers`, `listDriveChildren` (with `parentId`), `downloadDriveFileStream`, `uploadXlsxAsGoogleSheet` (`multipart/related` conversion to `application/vnd.google-apps.spreadsheet` with root fallback).
- `services/xlsxBuilder.js`: Zero-dependency multi-sheet `.xlsx` OOXML ZIP builder (`node:zlib` `crc32` + `deflateRawSync`) via `buildXlsxBuffer` & `sanitizeSheetName`.
- `services/modelStore.js`: Built-in `node:sqlite` (`DatabaseSync`, WAL mode, `PRAGMA foreign_keys = ON`) for `models` table (`urn`, `object_key`, `file_hash`, `status`, `quality` ['none'|'preview'|'optimized'], `preview_status`, `optimized_status`, `oss_expires_at`) and shared `getDatabase()`.
- `services/issueStore.js`: Local SQLite `issues` (`open` | `progress` | `close`, keyed by `(model_urn, db_id)` with 3D world position & camera state) and `issue_comments` (`ON DELETE CASCADE` multi-comment threads).
- `services/shareService.js`: `jose` HS256 JWT + `crypto.scryptSync` salted password verification.
- `routes/`: `auth.js` (`/api/auth`), `google.js` (`/api/google`, incl. `POST /export-worksheet`), `models.js` (`/api/models`, incl. `POST /export-xlsx`), `hubs.js` (`/api/hubs`), `issues.js` (`/api/issues`), `share.js` (`/api/share`).

## Verified `@aps_sdk/*` Signatures (v1.x ESM)
- Always construct with options object: `new AuthenticationClient({ sdkManager })`, `new OssClient({ sdkManager })`, `new ModelDerivativeClient({ sdkManager })`, `new DataManagementClient({ sdkManager })`.
- Refresh 3L token: `authenticationClient.refreshToken(refreshToken, clientId, { clientSecret })` (not `getRefreshToken`).
- Create bucket: `ossClient.createBucket(region, { bucketKey, policyKey }, { accessToken })`.
- Complete S3 upload: `ossClient.completeSignedS3Upload(bucketKey, objectKey, 'application/json', { uploadKey, size, eTags }, { accessToken })` returns `response.content` directly.

## Storage, Progressive Translation & Deduplication Rules
- Default OSS policy is `transient` (24h TTL); Model Derivative SVF/SVF2 outputs persist indefinitely on Autodesk servers.
- Uploads/Drive transfers trigger Stage 1 `translateFastPreview` (SVF) first; `GET /api/models/:urn/status` calls `maybeTriggerOptimizedStage` once Stage 1 hits `success` to start Stage 2 `translateOptimizedSvf2` (`xAdsForce=false` keeps SVF preview intact).
- Always check `findModelByHash(fileHash)` before transferring bytes (`sha256:`, `fast-sha256:`, `gdrive-md5:`, `gdrive-id:`).
- On `GET /api/models`, only poll `getManifestStatus` for models whose `quality !== 'optimized'`.
