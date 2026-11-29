import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.js';
import { initIssueTables } from './issueStore.js';

let db = null;

function resolveQuality({ quality, status, previewStatus, optimizedStatus }) {
  if (optimizedStatus === 'success') return 'optimized';
  if (previewStatus === 'success') return 'preview';
  if (quality === 'optimized' || quality === 'preview') return quality;
  if (status === 'success') return 'optimized';
  if (status === 'preview') return 'preview';
  return 'none';
}

function mapRow(row) {
  if (!row) return null;
  const previewStatus = row.preview_status || 'n/a';
  const optimizedStatus = row.optimized_status || 'n/a';
  const quality = resolveQuality({
    quality: row.quality,
    status: row.status,
    previewStatus,
    optimizedStatus,
  });

  return {
    urn: row.urn,
    objectKey: row.object_key,
    name: row.name,
    size: Number(row.size) || 0,
    fileHash: row.file_hash || null,
    rootFilename: row.root_filename || null,
    status: row.status || 'n/a',
    progress: row.progress || '0%',
    quality,
    previewStatus,
    optimizedStatus,
    hasThumbnail: Boolean(row.has_thumbnail),
    bucketPolicy: row.bucket_policy || 'transient',
    ossExpiresAt: row.oss_expires_at ? Number(row.oss_expires_at) : null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    cachedInDb: true,
  };
}

function getDb() {
  if (!db) {
    initModelStore(config.dbPath);
  }
  return db;
}

export function getDatabase() {
  return getDb();
}

function ensureColumn(database, tableName, columnName, columnDef) {
  const columns = database.prepare(`PRAGMA table_info(${tableName})`).all();
  const exists = columns.some((col) => col.name === columnName);
  if (!exists) {
    database.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef};`);
  }
}

/**
 * Initializes the local SQLite database for converted model URNs and deduplication hashes.
 * @param {string} [customPath]
 */
export function initModelStore(customPath = config.dbPath) {
  if (db) {
    try {
      db.close();
    } catch {
      // ignore close errors
    }
    db = null;
  }

  const target = customPath || ':memory:';
  if (target !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  }

  db = new DatabaseSync(target);
  db.exec('PRAGMA foreign_keys = ON;');
  if (target !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS models (
      urn TEXT PRIMARY KEY,
      object_key TEXT NOT NULL,
      name TEXT NOT NULL,
      size INTEGER NOT NULL DEFAULT 0,
      file_hash TEXT,
      root_filename TEXT,
      status TEXT NOT NULL DEFAULT 'n/a',
      progress TEXT NOT NULL DEFAULT '0%',
      quality TEXT NOT NULL DEFAULT 'none',
      preview_status TEXT NOT NULL DEFAULT 'n/a',
      optimized_status TEXT NOT NULL DEFAULT 'n/a',
      has_thumbnail INTEGER NOT NULL DEFAULT 0,
      bucket_policy TEXT NOT NULL DEFAULT 'transient',
      oss_expires_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_models_file_hash ON models(file_hash);
  `);

  // Safe migration for pre-existing databases
  ensureColumn(db, 'models', 'quality', "TEXT NOT NULL DEFAULT 'none'");
  ensureColumn(db, 'models', 'preview_status', "TEXT NOT NULL DEFAULT 'n/a'");
  ensureColumn(db, 'models', 'optimized_status', "TEXT NOT NULL DEFAULT 'n/a'");

  initIssueTables(db);

  return db;
}

/**
 * Lists all locally stored models ordered by most recently updated.
 */
export function listStoredModels() {
  const database = getDb();
  const rows = database.prepare('SELECT * FROM models ORDER BY updated_at DESC').all();
  return rows.map(mapRow);
}

/**
 * Finds the most recent converted, preview, or translating model matching a file hash.
 * @param {string} fileHash
 */
export function findModelByHash(fileHash) {
  if (!fileHash) return null;
  const database = getDb();
  const row = database
    .prepare(
      `SELECT * FROM models
       WHERE file_hash = ? AND status IN ('success', 'preview', 'inprogress', 'pending')
       ORDER BY updated_at DESC
       LIMIT 1`
    )
    .get(fileHash);
  return mapRow(row);
}

/**
 * Finds a stored model by its Base64url URN.
 * @param {string} urn
 */
export function findModelByUrn(urn) {
  if (!urn) return null;
  const database = getDb();
  const row = database.prepare('SELECT * FROM models WHERE urn = ?').get(urn);
  return mapRow(row);
}

/**
 * Inserts or updates a model record in the local SQLite database.
 */
export function upsertModel({
  urn,
  objectKey,
  name,
  size = 0,
  fileHash = null,
  rootFilename = null,
  status = 'n/a',
  progress = '0%',
  quality,
  previewStatus = 'n/a',
  optimizedStatus = 'n/a',
  hasThumbnail = false,
  bucketPolicy = config.aps.bucketPolicy,
  ossExpiresAt = null,
}) {
  const database = getDb();
  const now = Date.now();
  const resolvedQuality = resolveQuality({ quality, status, previewStatus, optimizedStatus });

  database
    .prepare(
      `INSERT INTO models (
        urn, object_key, name, size, file_hash, root_filename,
        status, progress, quality, preview_status, optimized_status,
        has_thumbnail, bucket_policy, oss_expires_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(urn) DO UPDATE SET
        object_key = excluded.object_key,
        name = excluded.name,
        size = excluded.size,
        file_hash = COALESCE(excluded.file_hash, models.file_hash),
        root_filename = COALESCE(excluded.root_filename, models.root_filename),
        status = excluded.status,
        progress = excluded.progress,
        quality = excluded.quality,
        preview_status = excluded.preview_status,
        optimized_status = excluded.optimized_status,
        has_thumbnail = excluded.has_thumbnail,
        bucket_policy = excluded.bucket_policy,
        oss_expires_at = COALESCE(excluded.oss_expires_at, models.oss_expires_at),
        updated_at = excluded.updated_at`
    )
    .run(
      urn,
      objectKey,
      name,
      Number(size) || 0,
      fileHash || null,
      rootFilename || null,
      status,
      progress,
      resolvedQuality,
      previewStatus,
      optimizedStatus,
      hasThumbnail ? 1 : 0,
      bucketPolicy,
      ossExpiresAt ?? null,
      now,
      now
    );

  return findModelByUrn(urn);
}

/**
 * Updates translation status, progress, and quality stage for an existing model.
 * @param {string} urn
 */
export function updateModelStatus(
  urn,
  { status, progress = '0%', quality, previewStatus, optimizedStatus, preview, optimized, hasThumbnail = false }
) {
  const database = getDb();
  const existing = findModelByUrn(urn);
  const nextPreviewStatus = preview?.status || previewStatus || existing?.previewStatus || 'n/a';
  const nextOptimizedStatus = optimized?.status || optimizedStatus || existing?.optimizedStatus || 'n/a';
  const resolvedQuality = resolveQuality({
    quality,
    status,
    previewStatus: nextPreviewStatus,
    optimizedStatus: nextOptimizedStatus,
  });

  const normalizedStatus =
    nextOptimizedStatus === 'success'
      ? 'success'
      : nextPreviewStatus === 'success'
        ? 'preview'
        : status;

  database
    .prepare(
      `UPDATE models
       SET status = ?, progress = ?, quality = ?, preview_status = ?, optimized_status = ?,
           has_thumbnail = ?, updated_at = ?
       WHERE urn = ?`
    )
    .run(
      normalizedStatus,
      progress,
      resolvedQuality,
      nextPreviewStatus,
      nextOptimizedStatus,
      hasThumbnail ? 1 : 0,
      Date.now(),
      urn
    );
  return findModelByUrn(urn);
}

/**
 * Removes a model record from the local SQLite database.
 * @param {string} urn
 */
export function deleteStoredModel(urn) {
  const database = getDb();
  const result = database.prepare('DELETE FROM models WHERE urn = ?').run(urn);
  return result.changes > 0;
}

/**
 * Closes the SQLite database connection.
 */
export function closeModelStore() {
  if (db) {
    try {
      db.close();
    } catch {
      // ignore close errors
    }
    db = null;
  }
}
