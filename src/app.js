import path from 'node:path';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import cookieSession from 'cookie-session';
import express from 'express';
import helmet from 'helmet';
import { config, getConfigStatus } from './config.js';
import authRouter from './routes/auth.js';
import googleRouter from './routes/google.js';
import hubsRouter from './routes/hubs.js';
import modelsRouter from './routes/models.js';
import shareRouter from './routes/share.js';
import { initModelStore } from './services/modelStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');

/**
 * Creates and configures the Express application instance without binding a port.
 */
export function createApp({ dbPath } = {}) {
  initModelStore(dbPath || config.dbPath);
  const app = express();

  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginEmbedderPolicy: false,
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'default-src': ["'self'"],
          'script-src': [
            "'self'",
            "'unsafe-inline'",
            "'unsafe-eval'",
            'https://developer.api.autodesk.com',
            'https://cdn.derivative.autodesk.com',
          ],
          'style-src': [
            "'self'",
            "'unsafe-inline'",
            'https://developer.api.autodesk.com',
            'https://fonts.googleapis.com',
          ],
          'img-src': [
            "'self'",
            'data:',
            'blob:',
            'https://*.autodesk.com',
            'https://*.googleusercontent.com',
          ],
          'connect-src': [
            "'self'",
            'https://*.autodesk.com',
            'wss://*.autodesk.com',
            'https://*.amazonaws.com',
            'blob:',
          ],
          'worker-src': ["'self'", 'blob:'],
          'font-src': [
            "'self'",
            'data:',
            'https://developer.api.autodesk.com',
            'https://fonts.gstatic.com',
          ],
        },
      },
    })
  );

  app.use(compression());
  app.use(express.json({ limit: '2mb' }));

  app.use(
    cookieSession({
      name: 'aps_viewer_session',
      keys: [config.sessionSecret],
      httpOnly: true,
      sameSite: 'lax',
      secure: config.isProd,
      maxAge: 14 * 24 * 60 * 60 * 1000,
    })
  );

  // Serve Chart.js UMD bundle directly from node_modules
  app.get('/vendor/chart.js', (_req, res) => {
    res.sendFile(path.join(rootDir, 'node_modules', 'chart.js', 'dist', 'chart.umd.js'));
  });

  // Dedicated viewer pages
  app.get('/standalone', (_req, res) => {
    res.sendFile(path.join(publicDir, 'standalone.html'));
  });
  app.get('/share', (_req, res) => {
    res.sendFile(path.join(publicDir, 'share.html'));
  });

  // Static frontend assets
  app.use(express.static(publicDir, { index: 'index.html' }));

  // System & runtime configuration endpoints
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'autodesk-aps-viewer-classic',
      version: '2.0.0',
      uptimeSeconds: Math.floor(process.uptime()),
      ...getConfigStatus(),
    });
  });

  app.get('/api/config', (_req, res) => {
    res.json(getConfigStatus());
  });

  // API routes
  app.use('/api/auth', authRouter);
  app.use('/api/google', googleRouter);
  app.use('/api/models', modelsRouter);
  app.use('/api/hubs', hubsRouter);
  app.use('/api/share', shareRouter);

  // API 404 fallback
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.', code: 'NOT_FOUND' });
  });

  // Centralized error handler
  app.use((err, _req, res, _next) => {
    const status =
      err?.status ||
      err?.statusCode ||
      err?.axiosError?.response?.status ||
      (err?.code === 'LIMIT_FILE_SIZE' ? 413 : 500);

    const code = err?.code || 'INTERNAL_ERROR';
    const message =
      err?.code === 'LIMIT_FILE_SIZE'
        ? `File exceeds maximum allowed upload size of ${config.maxUploadMb} MB.`
        : err?.axiosError?.response?.data?.developerMessage ||
          err?.axiosError?.response?.data?.reason ||
          err?.message ||
          'An unexpected server error occurred.';

    if (status >= 500 && !config.isProd) {
      console.error('[server error]', err);
    }

    res.status(status).json({
      error: message,
      code,
      ...(config.isProd ? {} : { details: err?.axiosError?.response?.data }),
    });
  });

  return app;
}
