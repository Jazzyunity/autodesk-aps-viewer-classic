import { api } from './api.js';
import { notify } from './notifications.js';
import { viewerManager } from './viewerManager.js';

document.addEventListener('DOMContentLoaded', async () => {
  const savedTheme = localStorage.getItem('aps_viewer_theme');
  const isDark = savedTheme ? savedTheme === 'dark' : true;
  document.documentElement.classList.toggle('dark', isDark);
  viewerManager.setTheme(isDark);

  document.getElementById('standaloneThemeBtn')?.addEventListener('click', () => {
    const next = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', next);
    localStorage.setItem('aps_viewer_theme', next ? 'dark' : 'light');
    viewerManager.setTheme(next);
  });

  const params = new URLSearchParams(window.location.search);
  const urn = params.get('urn') || params.get('model');
  const name = params.get('name') || params.get('modelName') || 'Standalone Model';
  const source = params.get('source') || (params.get('mode') === 'bim' ? 'user' : 'public');

  const titleEl = document.getElementById('standaloneTitle');
  if (titleEl) titleEl.textContent = name;

  if (!urn) {
    notify.error('Missing Model URN', 'Provide ?urn=<base64_urn> in the URL.');
    return;
  }

  try {
    const cfg = await api.getConfig();
    viewerManager.setRuntimeConfig(cfg);
    const toast = notify.progress('Loading Viewer', `Streaming ${name}...`, 40);
    await viewerManager.loadModel(0, { urn, name, source });
    toast.succeed(`${name} ready`);
  } catch (err) {
    notify.error('Failed to Load Model', err.message);
  }
});
