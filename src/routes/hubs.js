import { Router } from 'express';
import { ensureUserAuth } from '../services/apsAuth.js';
import {
  getFolderContents,
  getHubs,
  getItemVersions,
  getProjects,
  getTopFolders,
} from '../services/apsHubs.js';

const router = Router();

router.use(ensureUserAuth);

router.get('/', async (req, res, next) => {
  try {
    const hubs = await getHubs(req.apsToken.access_token);
    return res.json(hubs);
  } catch (err) {
    return next(err);
  }
});

router.get('/:hubId/projects', async (req, res, next) => {
  try {
    const projects = await getProjects(req.params.hubId, req.apsToken.access_token);
    return res.json(projects);
  } catch (err) {
    return next(err);
  }
});

router.get('/:hubId/projects/:projectId/folders', async (req, res, next) => {
  try {
    const folders = await getTopFolders(
      req.params.hubId,
      req.params.projectId,
      req.apsToken.access_token
    );
    return res.json(folders);
  } catch (err) {
    return next(err);
  }
});

router.get('/projects/:projectId/folders/:folderId/contents', async (req, res, next) => {
  try {
    const contents = await getFolderContents(
      req.params.projectId,
      req.params.folderId,
      req.apsToken.access_token
    );
    return res.json(contents);
  } catch (err) {
    return next(err);
  }
});

router.get('/projects/:projectId/items/:itemId/versions', async (req, res, next) => {
  try {
    const versions = await getItemVersions(
      req.params.projectId,
      req.params.itemId,
      req.apsToken.access_token
    );
    return res.json(versions);
  } catch (err) {
    return next(err);
  }
});

export default router;
