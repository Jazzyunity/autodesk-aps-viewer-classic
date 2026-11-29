import { Router } from 'express';
import { createShareToken, inspectShareToken, verifyShareToken } from '../services/shareService.js';

const router = Router();

router.post('/', async (req, res, next) => {
  try {
    const { urn, name, password, expiresIn, format } = req.body || {};
    const token = await createShareToken({ urn, name, password, expiresIn, format });
    const origin = `${req.protocol}://${req.get('host')}`;
    const url = `${origin}/share?token=${encodeURIComponent(token)}`;
    return res.status(201).json({
      token,
      url,
      expiresIn: expiresIn || '3d',
      passwordProtected: Boolean(password && String(password).trim()),
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/inspect', async (req, res, next) => {
  try {
    const token = String(req.query.token || '');
    const details = await inspectShareToken(token);
    return res.json(details);
  } catch (err) {
    return next(err);
  }
});

router.post('/unlock', async (req, res, next) => {
  try {
    const { token, password } = req.body || {};
    const result = await verifyShareToken(token, password);
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

export default router;
