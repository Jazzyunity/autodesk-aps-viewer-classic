import { getDatabase } from './modelStore.js';

export const VALID_ISSUE_STATUSES = ['open', 'progress', 'close'];

function normalizeUrn(urn) {
  return String(urn || '').trim().replace(/^urn:/i, '');
}

function parseJsonSafe(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function makeValidationError(message, code = 'INVALID_ISSUE_INPUT', status = 400) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function assertValidStatus(status) {
  if (!VALID_ISSUE_STATUSES.includes(status)) {
    throw makeValidationError(
      `Invalid issue status "${status}". Expected one of: ${VALID_ISSUE_STATUSES.join(', ')}.`,
      'INVALID_ISSUE_STATUS',
      400
    );
  }
}

function mapIssueRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    urn: row.model_urn,
    dbId: Number(row.db_id),
    partName: row.part_name || '',
    title: row.title,
    description: row.description || '',
    status: row.status || 'open',
    author: row.author || 'Utilisateur',
    position: parseJsonSafe(row.position_json),
    cameraState: parseJsonSafe(row.camera_json),
    commentCount: Number(row.comment_count ?? 0),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapCommentRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    issueId: Number(row.issue_id),
    author: row.author || 'Utilisateur',
    body: row.body,
    createdAt: Number(row.created_at),
  };
}

/**
 * Creates the local SQLite tables and indexes for 3D part issues and comments.
 */
export function initIssueTables(database = getDatabase()) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS issues (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      model_urn TEXT NOT NULL,
      db_id INTEGER NOT NULL,
      part_name TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'progress', 'close')),
      author TEXT NOT NULL DEFAULT 'Utilisateur',
      position_json TEXT,
      camera_json TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_issues_model_urn ON issues(model_urn);
    CREATE INDEX IF NOT EXISTS idx_issues_model_part ON issues(model_urn, db_id);

    CREATE TABLE IF NOT EXISTS issue_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      author TEXT NOT NULL DEFAULT 'Utilisateur',
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_issue_comments_issue_id ON issue_comments(issue_id);
  `);
}

/**
 * Lists comments attached to a specific issue ordered chronologically.
 */
export function listCommentsByIssue(issueId) {
  const numericId = Number(issueId);
  if (!Number.isInteger(numericId) || numericId <= 0) return [];
  const database = getDatabase();
  const rows = database
    .prepare(
      `SELECT id, issue_id, author, body, created_at
       FROM issue_comments
       WHERE issue_id = ?
       ORDER BY created_at ASC, id ASC`
    )
    .all(numericId);
  return rows.map(mapCommentRow);
}

/**
 * Lists issues for a model URN (optionally filtered by dbId and/or status) along with model-wide status counts.
 */
export function listIssuesByModel(urn, { dbId, status } = {}) {
  const normalizedUrn = normalizeUrn(urn);
  if (!normalizedUrn) {
    throw makeValidationError('Model urn is required.', 'MISSING_MODEL_URN', 400);
  }
  if (status !== undefined && status !== null && status !== '' && status !== 'all') {
    assertValidStatus(status);
  }

  const database = getDatabase();

  const countRows = database
    .prepare(
      `SELECT status, COUNT(*) AS cnt
       FROM issues
       WHERE model_urn = ?
       GROUP BY status`
    )
    .all(normalizedUrn);

  const counts = { all: 0, open: 0, progress: 0, close: 0 };
  for (const r of countRows) {
    const cnt = Number(r.cnt) || 0;
    if (r.status in counts) counts[r.status] = cnt;
    counts.all += cnt;
  }

  const where = ['i.model_urn = ?'];
  const params = [normalizedUrn];

  if (dbId !== undefined && dbId !== null && dbId !== '') {
    const parsedDbId = Number(dbId);
    if (!Number.isInteger(parsedDbId) || parsedDbId < 0) {
      throw makeValidationError('dbId must be a non-negative integer.', 'INVALID_DB_ID', 400);
    }
    where.push('i.db_id = ?');
    params.push(parsedDbId);
  }

  if (status && status !== 'all') {
    where.push('i.status = ?');
    params.push(status);
  }

  const rows = database
    .prepare(
      `SELECT i.*, COUNT(c.id) AS comment_count
       FROM issues i
       LEFT JOIN issue_comments c ON c.issue_id = i.id
       WHERE ${where.join(' AND ')}
       GROUP BY i.id
       ORDER BY i.updated_at DESC, i.id DESC`
    )
    .all(...params);

  return {
    urn: normalizedUrn,
    counts,
    issues: rows.map(mapIssueRow),
  };
}

/**
 * Fetches a single issue with its full chronological comment thread.
 */
export function getIssueById(id) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return null;
  const database = getDatabase();
  const row = database
    .prepare(
      `SELECT i.*, COUNT(c.id) AS comment_count
       FROM issues i
       LEFT JOIN issue_comments c ON c.issue_id = i.id
       WHERE i.id = ?
       GROUP BY i.id`
    )
    .get(numericId);

  if (!row) return null;
  return {
    ...mapIssueRow(row),
    comments: listCommentsByIssue(numericId),
  };
}

/**
 * Creates a new issue attached to a specific 3D part (dbId) in a model URN.
 */
export function createIssue({
  urn,
  dbId,
  partName = '',
  title,
  description = '',
  status = 'open',
  author = 'Utilisateur',
  position = null,
  cameraState = null,
}) {
  const normalizedUrn = normalizeUrn(urn);
  if (!normalizedUrn) {
    throw makeValidationError('Model urn is required.', 'MISSING_MODEL_URN', 400);
  }

  const numericDbId = Number(dbId);
  if (!Number.isInteger(numericDbId) || numericDbId < 0) {
    throw makeValidationError('A valid non-negative integer dbId is required.', 'INVALID_DB_ID', 400);
  }

  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) {
    throw makeValidationError('Issue title is required.', 'MISSING_ISSUE_TITLE', 400);
  }

  const cleanStatus = String(status || 'open').trim().toLowerCase();
  assertValidStatus(cleanStatus);

  const cleanPartName = String(partName || '').trim();
  const cleanDescription = String(description || '').trim();
  const cleanAuthor = String(author || 'Utilisateur').trim() || 'Utilisateur';
  const positionJson = position && typeof position === 'object' ? JSON.stringify(position) : null;
  const cameraJson = cameraState && typeof cameraState === 'object' ? JSON.stringify(cameraState) : null;

  const now = Date.now();
  const database = getDatabase();
  const result = database
    .prepare(
      `INSERT INTO issues (
        model_urn, db_id, part_name, title, description, status,
        author, position_json, camera_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      normalizedUrn,
      numericDbId,
      cleanPartName,
      cleanTitle,
      cleanDescription,
      cleanStatus,
      cleanAuthor,
      positionJson,
      cameraJson,
      now,
      now
    );

  return getIssueById(Number(result.lastInsertRowid));
}

/**
 * Updates an issue's status, title, or description.
 */
export function updateIssue(id, { status, title, description } = {}) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return null;

  const existing = getIssueById(numericId);
  if (!existing) return null;

  let nextStatus = existing.status;
  if (status !== undefined) {
    const cleanStatus = String(status || '').trim().toLowerCase();
    assertValidStatus(cleanStatus);
    nextStatus = cleanStatus;
  }

  let nextTitle = existing.title;
  if (title !== undefined) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) {
      throw makeValidationError('Issue title cannot be empty.', 'MISSING_ISSUE_TITLE', 400);
    }
    nextTitle = cleanTitle;
  }

  const nextDescription =
    description !== undefined ? String(description || '').trim() : existing.description;

  const database = getDatabase();
  database
    .prepare(
      `UPDATE issues
       SET status = ?, title = ?, description = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(nextStatus, nextTitle, nextDescription, Date.now(), numericId);

  return getIssueById(numericId);
}

/**
 * Deletes an issue and cascades removal of all its comments.
 */
export function deleteIssue(id) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return false;
  const database = getDatabase();
  const result = database.prepare('DELETE FROM issues WHERE id = ?').run(numericId);
  return result.changes > 0;
}

/**
 * Adds a comment to an existing issue and bumps the parent issue's updated_at timestamp.
 */
export function addIssueComment(issueId, { author = 'Utilisateur', body } = {}) {
  const numericIssueId = Number(issueId);
  if (!Number.isInteger(numericIssueId) || numericIssueId <= 0) return null;

  const database = getDatabase();
  const exists = database.prepare('SELECT id FROM issues WHERE id = ?').get(numericIssueId);
  if (!exists) return null;

  const cleanBody = String(body || '').trim();
  if (!cleanBody) {
    throw makeValidationError('Comment body is required.', 'MISSING_COMMENT_BODY', 400);
  }

  const cleanAuthor = String(author || 'Utilisateur').trim() || 'Utilisateur';
  const now = Date.now();

  const insertResult = database
    .prepare(
      `INSERT INTO issue_comments (issue_id, author, body, created_at)
       VALUES (?, ?, ?, ?)`
    )
    .run(numericIssueId, cleanAuthor, cleanBody, now);

  database.prepare('UPDATE issues SET updated_at = ? WHERE id = ?').run(now, numericIssueId);

  const row = database
    .prepare('SELECT id, issue_id, author, body, created_at FROM issue_comments WHERE id = ?')
    .get(Number(insertResult.lastInsertRowid));
  return mapCommentRow(row);
}

/**
 * Deletes a comment belonging to an issue.
 */
export function deleteIssueComment(issueId, commentId) {
  const numericIssueId = Number(issueId);
  const numericCommentId = Number(commentId);
  if (
    !Number.isInteger(numericIssueId) ||
    numericIssueId <= 0 ||
    !Number.isInteger(numericCommentId) ||
    numericCommentId <= 0
  ) {
    return false;
  }

  const database = getDatabase();
  const result = database
    .prepare('DELETE FROM issue_comments WHERE id = ? AND issue_id = ?')
    .run(numericCommentId, numericIssueId);
  return result.changes > 0;
}
