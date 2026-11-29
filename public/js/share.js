import { api } from './api.js';
import { notify } from './notifications.js';
import { viewerManager } from './viewerManager.js';

const THEME_KEY = 'aps_viewer_theme';

document.addEventListener('DOMContentLoaded', async () => {
  const savedTheme = localStorage.getItem(THEME_KEY);
  const isDark = savedTheme ? savedTheme === 'dark' : true;
  document.documentElement.classList.toggle('dark', isDark);
  viewerManager.setTheme(isDark);

  document.getElementById('shareThemeBtn')?.addEventListener('click', () => {
    const next = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', next);
    localStorage.setItem(THEME_KEY, next ? 'dark' : 'light');
    viewerManager.setTheme(next);
  });

  const token = new URLSearchParams(window.location.search).get('token');
  const gate = document.getElementById('shareGate');
  const gateTitle = document.getElementById('gateTitle');
  const gateSubtitle = document.getElementById('gateSubtitle');
  const unlockForm = document.getElementById('unlockForm');
  const passwordInput = document.getElementById('unlockPasswordInput');
  const unlockError = document.getElementById('unlockError');
  const shareHeader = document.getElementById('shareHeader');
  const shareModelTitle = document.getElementById('shareModelTitle');
  const shareExpiryBadge = document.getElementById('shareExpiryBadge');

  const openUnlockedModel = async ({ urn, name, exp, format = 'svf2' }) => {
    gate.classList.add('hidden');
    shareHeader.classList.remove('hidden');
    shareModelTitle.textContent = name || 'Shared Model';
    if (exp) {
      shareExpiryBadge.textContent = `Expires ${new Date(exp).toLocaleDateString()}`;
    }

    const cfg = await api.getConfig();
    viewerManager.setRuntimeConfig(cfg);
    const toast = notify.progress('Loading Shared Model', `Streaming ${name}...`, 40);
    try {
      await viewerManager.loadModel(0, { urn, name, source: 'public', format, minimal: true });
      toast.succeed(`${name} ready`);
    } catch (err) {
      toast.fail(err.message);
    }
  };

  if (!token) {
    gateTitle.textContent = 'Missing Share Token';
    gateSubtitle.textContent = 'No share token was provided in the URL.';
    return;
  }

  try {
    const info = await api.inspectShareToken(token);
    if (!info.passwordProtected && info.urn) {
      await openUnlockedModel(info);
      return;
    }

    gateTitle.textContent = info.name || 'Password Protected Model';
    gateSubtitle.textContent = 'Enter the password to view this shared 3D/2D model.';
    unlockForm.classList.remove('hidden');
    passwordInput.focus();

    unlockForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      unlockError.classList.add('hidden');
      try {
        const unlocked = await api.unlockShareToken(token, passwordInput.value);
        await openUnlockedModel(unlocked);
      } catch (err) {
        unlockError.textContent = err.message;
        unlockError.classList.remove('hidden');
      }
    });
  } catch (err) {
    gateTitle.textContent = 'Link Expired or Invalid';
    gateSubtitle.textContent = err.message;
  }
});
