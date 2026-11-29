import { createApp } from './app.js';
import { config, getConfigStatus } from './config.js';
import { closeModelStore } from './services/modelStore.js';

const app = createApp();
const server = app.listen(config.port, () => {
  const status = getConfigStatus();
  console.log('');
  console.log('┌──────────────────────────────────────────────────────────┐');
  console.log('│        Autodesk APS Viewer Classic v2.0.0 (SVF2)         │');
  console.log('└──────────────────────────────────────────────────────────┘');
  console.log(`  URL:          http://localhost:${config.port}`);
  console.log(`  Environment:  ${config.nodeEnv} | Region: ${status.region} (${status.viewerApi})`);
  console.log(`  APS Config:   ${status.configured ? 'Ready' : 'Missing APS_CLIENT_ID / APS_CLIENT_SECRET'}`);
  console.log(`  Google Drive: ${status.googleEnabled ? 'Ready' : 'Not configured (optional)'}`);
  console.log(`  OSS Bucket:   ${config.aps.bucket || '(not configured)'} [policy: ${status.bucketPolicy}]`);
  console.log(`  Local DB:     ${config.dbPath}`);
  console.log('');
});

function shutdown(signal) {
  console.log(`\n[server] Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    closeModelStore();
    process.exit(0);
  });
  setTimeout(() => {
    closeModelStore();
    process.exit(1);
  }, 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
