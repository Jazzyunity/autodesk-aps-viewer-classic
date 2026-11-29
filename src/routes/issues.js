import { Router } from 'express';
import {
  addIssueComment,
  createIssue,
  deleteIssue,
  deleteIssueComment,
  getIssueById,
  listCommentsByIssue,
  listIssuesByModel,
  updateIssue,
} from '../services/issueStore.js';

const router = Router();

function resolveAuthor(req, requestedAuthor) {
  const candidate = typeof requestedAuthor === 'string' ? requestedAuthor.trim() : '';
  if (candidate) return candidate;
  return (
    req.session?.googleAuth?.profile?.name ||
    req.session?.userAuth?.profile?.name ||
    'Utilisateur'
  );
}

function parsePositiveId(raw) {
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
}

router.get('/', (req, res, next) => {
  try {
    const urn = String(req.query.urn || '').trim();
    const dbId = req.query.dbId !== undefined && req.query.dbId !== '' ? req.query.dbId : undefined;
    const status =
      req.query.status !== undefined && req.query.status !== ''
        ? String(req.query.status).trim().toLowerCase()
        : undefined;

    const data = listIssuesByModel(urn, { dbId, status });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', (req, res, next) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      return res.status(404).json({ error: 'Issue not found.', code: 'ISSUE_NOT_FOUND' });
    }
    const issue = getIssueById(id);
    if (!issue) {
      return res.status(404).json({ error: 'Issue not found.', code: 'ISSUE_NOT_FOUND' });
    }
    return res.json(issue);
  } catch (err) {
    return next(err);
  }
});

router.post('/', (req, res, next) => {
  try {
    const {
      urn,
      dbId,
      partName = '',
      title,
      description = '',
      status = 'open',
      author,
      position = null,
      cameraState = null,
    } = req.body || {};

    const created = createIssue({
      urn,
      dbId,
      partName,
      title,
      description,
      status,
      author: resolveAuthor(req, author),
      position,
      cameraState,
    });

    return res.status(201).json(created);
  } catch (err) {
    return next(err);
  }
});

router.patch('/:id', (req, res, next) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      return res.status(404).json({ error: 'Issue not found.', code: 'ISSUE_NOT_FOUND' });
    }
    const { status, title, description } = req.body || {};
    const updated = updateIssue(id, { status, title, description });
    if (!updated) {
      return res.status(404).json({ error: 'Issue not found.', code: 'ISSUE_NOT_FOUND' });
    }
    return res.json(updated);
  } catch (err) {
    return next(err);
  }
});

router.delete('/:id', (req, res, next) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id || !deleteIssue(id)) {
      return res.status(404).json({ error: 'Issue not found.', code: 'ISSUE_NOT_FOUND' });
    }
    return res.json({ ok: true, id });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/comments', (req, res, next) => {
  try {
    const id = parsePositiveId(req.params.id);
    const issue = id ? getIssueById(id) : null;
    if (!issue) {
      return res.status(404).json({ error: 'Issue not found.', code: 'ISSUE_NOT_FOUND' });
    }
    return res.json({ issueId: id, comments: listCommentsByIssue(id) });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/comments', (req, res, next) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      return res.status(404).json({ error: 'Issue not found.', code: 'ISSUE_NOT_FOUND' });
    }
    const { author, body } = req.body || {};
    const comment = addIssueComment(id, {
      author: resolveAuthor(req, author),
      body,
    });
    if (!comment) {
      return res.status(404).json({ error: 'Issue not found.', code: 'ISSUE_NOT_FOUND' });
    }
    return res.status(201).json(comment);
  } catch (err) {
    return next(err);
  }
});

router.delete('/:id/comments/:commentId', (req, res, next) => {
  try {
    const id = parsePositiveId(req.params.id);
    const commentId = parsePositiveId(req.params.commentId);
    if (!id || !commentId || !deleteIssueComment(id, commentId)) {
      return res.status(404).json({ error: 'Comment not found.', code: 'COMMENT_NOT_FOUND' });
    }
    return res.json({ ok: true, id: commentId });
  } catch (err) {
    return next(err);
  }
});

export default router;
