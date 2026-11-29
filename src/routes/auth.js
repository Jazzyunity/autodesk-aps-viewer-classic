import crypto from 'node:crypto';
import { Router } from 'express';
import {
  exchangeCodeForToken,
  getAuthorizationUrl,
  getPublicToken,
  getSessionUserToken,
  getUserProfile,
} from '../services/apsAuth.js';

const router = Router();

router.get('/token', async (req, res, next) => {
  try {
    if (req.query.source === 'user') {
      const userToken = await getSessionUserToken(req);
      if (!userToken) {
        return res.status(401).json({
          error: 'Autodesk account sign-in required.',
          code: 'AUTH_REQUIRED',
        });
      }
      return res.json({
        access_token: userToken.access_token,
        expires_in: userToken.expires_in,
      });
    }

    const token = await getPublicToken();
    return res.json({
      access_token: token.access_token,
      expires_in: token.expires_in,
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/login', (req, res, next) => {
  try {
    const state = crypto.randomBytes(16).toString('hex');
    req.session.oauthState = state;
    const url = getAuthorizationUrl(state);
    return res.redirect(url);
  } catch (err) {
    return next(err);
  }
});

router.get('/callback', async (req, res, next) => {
  try {
    const { code, state, error, error_description: errorDescription } = req.query;
    if (error) {
      return res.redirect(`/?authError=${encodeURIComponent(String(errorDescription || error))}`);
    }
    if (!code || typeof code !== 'string') {
      return res.status(400).json({ error: 'Authorization code is missing.', code: 'MISSING_CODE' });
    }
    if (!req.session?.oauthState || state !== req.session.oauthState) {
      return res.status(400).json({ error: 'Invalid OAuth state parameter.', code: 'INVALID_STATE' });
    }

    delete req.session.oauthState;
    const tokenBundle = await exchangeCodeForToken(code);
    let profile = null;
    try {
      profile = await getUserProfile(tokenBundle.access_token);
    } catch {
      profile = { name: 'Autodesk User', email: '', picture: '' };
    }

    req.session.apsAuth = {
      ...tokenBundle,
      profile,
    };

    return res.redirect('/');
  } catch (err) {
    return next(err);
  }
});

router.post('/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

router.get('/profile', async (req, res) => {
  try {
    const token = await getSessionUserToken(req);
    if (!token) {
      return res.json({ authenticated: false });
    }
    let profile = req.session.apsAuth?.profile;
    if (!profile) {
      try {
        profile = await getUserProfile(token.access_token);
        req.session.apsAuth.profile = profile;
      } catch {
        profile = { name: 'Autodesk User', email: '', picture: '' };
      }
    }
    return res.json({
      authenticated: true,
      user: profile,
    });
  } catch {
    req.session = null;
    return res.json({ authenticated: false });
  }
});

export default router;
