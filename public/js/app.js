import { api } from './api.js';
import { GoogleTreeController } from './googleTree.js';
import { HubsTreeController } from './hubsTree.js';
import { notify } from './notifications.js';
import { BUILTIN_EXTENSIONS, CUSTOM_EXTENSIONS, viewerManager } from './viewerManager.js';

const THEME_KEY = 'aps_viewer_theme';
const CLOUD_MODE_KEY = 'aps_cloud_tree_mode';

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = String(text ?? '');
  return div.innerHTML;
}

function statusBadge(status, progress, quality = 'none') {
  if (quality === 'optimized' || status === 'success') {
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>SVF2 Ready</span>`;
  }
  if (quality === 'preview' || status === 'preview') {
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-300"><span class="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span>Preview • SVF2...</span>`;
  }
  switch (status) {
    case 'inprogress':
    case 'pending':
      return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-brand-500/15 text-brand-600 dark:text-brand-400"><span class="w-1.5 h-1.5 rounded-full bg-brand-500 animate-pulse"></span>${escapeHtml(progress || 'Translating')}</span>`;
    case 'failed':
    case 'timeout':
      return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/15 text-rose-600 dark:text-rose-400">Failed</span>`;
    default:
      return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-500/15 text-slate-600 dark:text-slate-400">Untranslated</span>`;
  }
}

class AppController {
  constructor() {
    this.ossModels = [];
    this.activeTab = 'explorer';
    this.cloudMode = localStorage.getItem(CLOUD_MODE_KEY) || 'google';
    this.splitEnabled = false;
    this.sidebarOpen = true;
    this.pendingUploadFile = null;
    this.activePolls = new Map();
    this.hubsTree = null;
    this.googleTree = null;
    this.googleSearchTimer = null;
  }

  async init() {
    this.initTheme();
    this.cacheDom();
    this.bindEvents();
    this.renderExtensionsDrawer();

    viewerManager.onStateChange = (state) => this.syncViewerStage(state);

    const urlParams = new URLSearchParams(window.location.search);
    const authError = urlParams.get('authError');
    if (authError) {
      notify.error('Authentication Error', authError);
    }
    const requestedTab = urlParams.get('tab');
    const requestedCloud = urlParams.get('cloud');
    if (requestedTab) this.switchTab(requestedTab);
    if (requestedCloud === 'google' || requestedCloud === 'autodesk') {
      this.switchCloudMode(requestedCloud);
    } else {
      this.switchCloudMode(this.cloudMode);
    }
    if (urlParams.toString()) {
      window.history.replaceState({}, '', '/');
    }

    await Promise.all([
      this.loadRuntimeConfig(),
      this.loadAuthProfile(),
      this.loadGoogleProfile(),
    ]);
    await this.refreshModels();
  }

  cacheDom() {
    this.dom = {
      sidebar: document.getElementById('sidebar'),
      toggleSidebarBtn: document.getElementById('toggleSidebarBtn'),
      themeToggleBtn: document.getElementById('themeToggleBtn'),
      sunIcon: document.getElementById('sunIcon'),
      moonIcon: document.getElementById('moonIcon'),
      activeModelBadge: document.getElementById('activeModelBadge'),
      splitViewBtn: document.getElementById('splitViewBtn'),
      cameraSyncBtn: document.getElementById('cameraSyncBtn'),
      extensionsDrawerBtn: document.getElementById('extensionsDrawerBtn'),
      extensionsDrawer: document.getElementById('extensionsDrawer'),
      closeExtensionsDrawer: document.getElementById('closeExtensionsDrawer'),
      extensionsList: document.getElementById('extensionsList'),
      shareBtn: document.getElementById('shareBtn'),
      authArea: document.getElementById('authArea'),
      regionBadge: document.getElementById('regionBadge'),
      qualityBadge: document.getElementById('qualityBadge'),
      upgradeQualityBtn: document.getElementById('upgradeQualityBtn'),
      configWarningBanner: document.getElementById('configWarningBanner'),
      emptyState: document.getElementById('emptyState'),
      viewerPane0: document.getElementById('viewerPane0'),
      viewerPane1: document.getElementById('viewerPane1'),
      pane0Label: document.getElementById('pane0Label'),
      pane1Label: document.getElementById('pane1Label'),
      closePane1Btn: document.getElementById('closePane1Btn'),
      // Tabs
      tabButtons: document.querySelectorAll('[data-source-tab]'),
      tabPanels: document.querySelectorAll('[data-source-panel]'),
      cloudModeButtons: document.querySelectorAll('[data-cloud-mode]'),
      cloudPanels: document.querySelectorAll('[data-cloud-panel]'),
      // Google Drive
      googleAccountBar: document.getElementById('googleAccountBar'),
      googleUserLabel: document.getElementById('googleUserLabel'),
      googleLogoutBtn: document.getElementById('googleLogoutBtn'),
      googleSearchWrap: document.getElementById('googleSearchWrap'),
      googleSearchInput: document.getElementById('googleSearchInput'),
      googleAuthPrompt: document.getElementById('googleAuthPrompt'),
      googleConfigMissingHint: document.getElementById('googleConfigMissingHint'),
      googleLoginBtn: document.getElementById('googleLoginBtn'),
      googleTreeContainer: document.getElementById('googleTreeContainer'),
      // OSS
      modelSearchInput: document.getElementById('modelSearchInput'),
      refreshModelsBtn: document.getElementById('refreshModelsBtn'),
      dropZone: document.getElementById('dropZone'),
      fileInput: document.getElementById('fileInput'),
      modelsList: document.getElementById('modelsList'),
      // Hubs
      hubsAuthPrompt: document.getElementById('hubsAuthPrompt'),
      hubsTreeContainer: document.getElementById('hubsTreeContainer'),
      // Direct URN
      directUrnForm: document.getElementById('directUrnForm'),
      directUrnInput: document.getElementById('directUrnInput'),
      directNameInput: document.getElementById('directNameInput'),
      directSourceSelect: document.getElementById('directSourceSelect'),
      // Modals
      uploadModal: document.getElementById('uploadModal'),
      uploadFilenameLabel: document.getElementById('uploadFilenameLabel'),
      uploadRootFileInput: document.getElementById('uploadRootFileInput'),
      confirmUploadBtn: document.getElementById('confirmUploadBtn'),
      cancelUploadBtn: document.getElementById('cancelUploadBtn'),
      shareModal: document.getElementById('shareModal'),
      sharePasswordInput: document.getElementById('sharePasswordInput'),
      shareExpirySelect: document.getElementById('shareExpirySelect'),
      createShareBtn: document.getElementById('createShareBtn'),
      shareResultBox: document.getElementById('shareResultBox'),
      shareResultUrl: document.getElementById('shareResultUrl'),
      copyShareResultBtn: document.getElementById('copyShareResultBtn'),
      closeShareModal: document.getElementById('closeShareModal'),
      screenshotModal: document.getElementById('screenshotModal'),
      screenshotPreviewImg: document.getElementById('screenshotPreviewImg'),
      downloadScreenshotBtn: document.getElementById('downloadScreenshotBtn'),
      copyScreenshotBtn: document.getElementById('copyScreenshotBtn'),
      printScreenshotBtn: document.getElementById('printScreenshotBtn'),
      closeScreenshotModal: document.getElementById('closeScreenshotModal'),
      // Visual settings & quick cards
      envPresetSelect: document.getElementById('envPresetSelect'),
      projectionSelect: document.getElementById('projectionSelect'),
      ghostingToggle: document.getElementById('ghostingToggle'),
      groundShadowToggle: document.getElementById('groundShadowToggle'),
      resetCameraBtn: document.getElementById('resetCameraBtn'),
      quickUploadTrigger: document.getElementById('quickUploadTrigger'),
      quickGoogleBtn: document.getElementById('quickGoogleBtn'),
      quickAutodeskBtn: document.getElementById('quickAutodeskBtn'),
    };
  }

  initTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    const isDark = saved ? saved === 'dark' : true;
    document.documentElement.classList.toggle('dark', isDark);
    viewerManager.setTheme(isDark);
  }

  toggleTheme() {
    const isDark = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', isDark);
    localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
    viewerManager.setTheme(isDark);
    this.syncThemeIcons();
  }

  syncThemeIcons() {
    const isDark = document.documentElement.classList.contains('dark');
    this.dom.sunIcon?.classList.toggle('hidden', !isDark);
    this.dom.moonIcon?.classList.toggle('hidden', isDark);
  }

  bindEvents() {
    this.syncThemeIcons();

    this.dom.themeToggleBtn?.addEventListener('click', () => this.toggleTheme());

    this.dom.toggleSidebarBtn?.addEventListener('click', () => {
      this.sidebarOpen = !this.sidebarOpen;
      this.dom.sidebar.classList.toggle('-ml-88', !this.sidebarOpen);
      setTimeout(() => viewerManager.resizeAll(), 310);
    });

    this.dom.splitViewBtn?.addEventListener('click', () => {
      this.setSplitView(!this.splitEnabled);
    });

    this.dom.closePane1Btn?.addEventListener('click', () => {
      viewerManager.destroyViewer(1);
      this.setSplitView(false);
    });

    this.dom.cameraSyncBtn?.addEventListener('click', () => {
      const next = !viewerManager.cameraSyncEnabled;
      viewerManager.setCameraSync(next);
      this.dom.cameraSyncBtn.classList.toggle('bg-brand-500/15', next);
      this.dom.cameraSyncBtn.classList.toggle('text-brand-600', next);
      this.dom.cameraSyncBtn.classList.toggle('dark:text-brand-400', next);
      notify.info('Camera Sync', next ? 'Split viewports are now synchronized.' : 'Camera sync disabled.');
    });

    this.dom.extensionsDrawerBtn?.addEventListener('click', () => {
      this.dom.extensionsDrawer.classList.toggle('translate-x-full');
    });
    this.dom.closeExtensionsDrawer?.addEventListener('click', () => {
      this.dom.extensionsDrawer.classList.add('translate-x-full');
    });

    // Source tabs & 2-mode Cloud Tree Switcher
    this.dom.tabButtons.forEach((btn) => {
      btn.addEventListener('click', () => this.switchTab(btn.dataset.sourceTab));
    });
    this.dom.cloudModeButtons.forEach((btn) => {
      btn.addEventListener('click', () => this.switchCloudMode(btn.dataset.cloudMode));
    });

    // Quick-action empty state cards
    this.dom.quickGoogleBtn?.addEventListener('click', () => {
      this.switchTab('explorer');
      this.switchCloudMode('google');
    });
    this.dom.quickAutodeskBtn?.addEventListener('click', () => {
      this.switchTab('explorer');
      this.switchCloudMode('autodesk');
    });

    // Google Drive search & logout
    this.dom.googleSearchInput?.addEventListener('input', () => {
      if (this.googleSearchTimer) clearTimeout(this.googleSearchTimer);
      this.googleSearchTimer = setTimeout(() => {
        this.googleTree?.loadRoot(this.dom.googleSearchInput.value.trim());
      }, 450);
    });
    this.dom.googleLogoutBtn?.addEventListener('click', async () => {
      await api.logoutGoogle();
      notify.info('Disconnected', 'Google Drive session cleared.');
      await this.loadGoogleProfile();
    });

    // OSS search & refresh
    this.dom.modelSearchInput?.addEventListener('input', () => this.renderModelsList());
    this.dom.refreshModelsBtn?.addEventListener('click', () => this.refreshModels());

    // Upload dropzone
    this.dom.dropZone?.addEventListener('click', () => this.dom.fileInput.click());
    this.dom.quickUploadTrigger?.addEventListener('click', () => {
      this.switchTab('oss');
      this.dom.fileInput.click();
    });
    this.dom.fileInput?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this.handleFileSelection(file);
      e.target.value = '';
    });

    this.dom.dropZone?.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.dom.dropZone.classList.add('border-brand-500', 'bg-brand-500/10');
    });
    this.dom.dropZone?.addEventListener('dragleave', () => {
      this.dom.dropZone.classList.remove('border-brand-500', 'bg-brand-500/10');
    });
    this.dom.dropZone?.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dom.dropZone.classList.remove('border-brand-500', 'bg-brand-500/10');
      const file = e.dataTransfer?.files?.[0];
      if (file) this.handleFileSelection(file);
    });

    // Zip root file modal
    this.dom.cancelUploadBtn?.addEventListener('click', () => {
      this.pendingUploadFile = null;
      this.dom.uploadModal.classList.add('hidden');
    });
    this.dom.confirmUploadBtn?.addEventListener('click', () => {
      const file = this.pendingUploadFile;
      const rootFilename = this.dom.uploadRootFileInput.value.trim();
      this.pendingUploadFile = null;
      this.dom.uploadModal.classList.add('hidden');
      if (file) this.uploadAndTranslate(file, rootFilename);
    });

    // Direct URN form
    this.dom.directUrnForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      const urn = this.dom.directUrnInput.value.trim();
      if (!urn) return;
      const name = this.dom.directNameInput.value.trim() || 'Direct URN Model';
      const source = this.dom.directSourceSelect.value || 'public';
      this.openModel({ urn, name, slot: 0, source });
    });

    // Visual settings
    this.dom.envPresetSelect?.addEventListener('change', (e) => {
      viewerManager.applyDisplaySetting('envPreset', e.target.value);
    });
    this.dom.projectionSelect?.addEventListener('change', (e) => {
      viewerManager.applyDisplaySetting('projection', e.target.value);
    });
    this.dom.ghostingToggle?.addEventListener('change', (e) => {
      viewerManager.applyDisplaySetting('ghosting', e.target.checked);
    });
    this.dom.groundShadowToggle?.addEventListener('change', (e) => {
      viewerManager.applyDisplaySetting('groundShadow', e.target.checked);
    });
    this.dom.resetCameraBtn?.addEventListener('click', () => {
      viewerManager.applyDisplaySetting('resetView');
    });

    // Share modal
    this.dom.shareBtn?.addEventListener('click', () => this.openShareModal());
    this.dom.closeShareModal?.addEventListener('click', () => this.dom.shareModal.classList.add('hidden'));
    this.dom.createShareBtn?.addEventListener('click', () => this.handleCreateShareLink());
    this.dom.copyShareResultBtn?.addEventListener('click', () => {
      navigator.clipboard.writeText(this.dom.shareResultUrl.value);
      notify.success('Copied', 'Share link copied to clipboard.');
    });

    // Screenshot modal
    window.addEventListener('aps:screenshot', (evt) => {
      evt.preventDefault();
      const dataUrl = evt.detail?.dataUrl;
      if (!dataUrl) return;
      this.dom.screenshotPreviewImg.src = dataUrl;
      this.dom.screenshotModal.classList.remove('hidden');
    });
    this.dom.closeScreenshotModal?.addEventListener('click', () => {
      this.dom.screenshotModal.classList.add('hidden');
    });
    this.dom.downloadScreenshotBtn?.addEventListener('click', () => {
      const link = document.createElement('a');
      link.href = this.dom.screenshotPreviewImg.src;
      link.download = `aps-viewer-${Date.now()}.png`;
      link.click();
      notify.success('Downloaded', 'PNG screenshot saved.');
    });
    this.dom.copyScreenshotBtn?.addEventListener('click', async () => {
      try {
        const res = await fetch(this.dom.screenshotPreviewImg.src);
        const blob = await res.blob();
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        notify.success('Copied Image', 'Screenshot copied to clipboard.');
      } catch {
        notify.warning('Clipboard Unsupported', 'Use Download PNG instead.');
      }
    });
    this.dom.printScreenshotBtn?.addEventListener('click', () => {
      const win = window.open('', '_blank');
      if (!win) return;
      win.document.write(
        `<html><head><title>APS Viewer Capture</title><style>body{margin:0;display:flex;justify-content:center;align-items:center;min-height:100vh;background:#fff}img{max-width:100%;max-height:100vh}</style></head><body><img src="${this.dom.screenshotPreviewImg.src}" onload="window.print()" /></body></html>`
      );
      win.document.close();
    });
  }

  switchTab(tab) {
    this.activeTab = tab;
    this.dom.tabButtons.forEach((btn) => {
      const active = btn.dataset.sourceTab === tab;
      btn.classList.toggle('bg-white', active);
      btn.classList.toggle('dark:bg-slate-800', active);
      btn.classList.toggle('text-slate-900', active);
      btn.classList.toggle('dark:text-white', active);
      btn.classList.toggle('shadow-sm', active);
      btn.classList.toggle('text-slate-500', !active);
      btn.classList.toggle('dark:text-slate-400', !active);
    });
    this.dom.tabPanels.forEach((panel) => {
      panel.classList.toggle('hidden', panel.dataset.sourcePanel !== tab);
    });
  }

  switchCloudMode(mode) {
    this.cloudMode = mode === 'autodesk' ? 'autodesk' : 'google';
    localStorage.setItem(CLOUD_MODE_KEY, this.cloudMode);

    this.dom.cloudModeButtons.forEach((btn) => {
      const active = btn.dataset.cloudMode === this.cloudMode;
      btn.classList.toggle('bg-white', active);
      btn.classList.toggle('dark:bg-slate-800', active);
      btn.classList.toggle('text-slate-900', active);
      btn.classList.toggle('dark:text-white', active);
      btn.classList.toggle('shadow-sm', active);
      btn.classList.toggle('text-slate-500', !active);
      btn.classList.toggle('dark:text-slate-400', !active);
    });

    this.dom.cloudPanels.forEach((panel) => {
      panel.classList.toggle('hidden', panel.dataset.cloudPanel !== this.cloudMode);
    });
  }

  async loadRuntimeConfig() {
    try {
      this.runtimeConfig = await api.getConfig();
      viewerManager.setRuntimeConfig(this.runtimeConfig);
      if (this.dom.regionBadge) {
        this.dom.regionBadge.textContent = `${this.runtimeConfig.region} • SVF2`;
      }
      if (!this.runtimeConfig.configured) {
        this.dom.configWarningBanner?.classList.remove('hidden');
      }
    } catch (err) {
      notify.error('Configuration Error', err.message);
    }
  }

  async loadAuthProfile() {
    try {
      const profile = await api.getProfile();
      if (profile.authenticated && profile.user) {
        this.dom.authArea.innerHTML = `
          <div class="flex items-center gap-2">
            <div class="hidden sm:flex items-center gap-2 px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs">
              <span class="w-2 h-2 rounded-full bg-emerald-500"></span>
              <span class="font-medium max-w-[120px] truncate">${escapeHtml(profile.user.name)}</span>
            </div>
            <button type="button" id="logoutBtn" class="px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer">
              Sign out
            </button>
          </div>
        `;
        document.getElementById('logoutBtn')?.addEventListener('click', async () => {
          await api.logout();
          notify.info('Signed Out', 'Autodesk session cleared.');
          window.location.reload();
        });

        this.dom.hubsAuthPrompt?.classList.add('hidden');
        this.dom.hubsTreeContainer?.classList.remove('hidden');
        this.hubsTree = new HubsTreeController(this.dom.hubsTreeContainer, {
          onOpenModel: (opts) => this.openModel(opts),
        });
        await this.hubsTree.loadRoot();
      } else {
        this.dom.authArea.innerHTML = `
          <a href="/api/auth/login" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-brand-500 hover:bg-brand-600 text-white shadow-sm transition-colors">
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg>
            Sign in Autodesk
          </a>
        `;
        this.dom.hubsAuthPrompt?.classList.remove('hidden');
        this.dom.hubsTreeContainer?.classList.add('hidden');
      }
    } catch {
      // Ignore profile errors
    }
  }

  async loadGoogleProfile() {
    try {
      const profile = await api.getGoogleProfile();
      this.dom.googleConfigMissingHint?.classList.toggle('hidden', Boolean(profile.configured));

      if (profile.authenticated && profile.user) {
        this.dom.googleUserLabel.textContent = profile.user.email || profile.user.name || 'Google Drive';
        this.dom.googleAccountBar?.classList.remove('hidden');
        this.dom.googleSearchWrap?.classList.remove('hidden');
        this.dom.googleAuthPrompt?.classList.add('hidden');
        this.dom.googleTreeContainer?.classList.remove('hidden');

        this.googleTree = new GoogleTreeController(this.dom.googleTreeContainer, {
          onSelectDriveFile: (file, slot) => this.openGoogleDriveFile(file, slot),
        });
        await this.googleTree.loadRoot();
      } else {
        this.dom.googleAccountBar?.classList.add('hidden');
        this.dom.googleSearchWrap?.classList.add('hidden');
        this.dom.googleAuthPrompt?.classList.remove('hidden');
        this.dom.googleTreeContainer?.classList.add('hidden');
      }
    } catch {
      // Ignore Google profile errors
    }
  }

  async openGoogleDriveFile(file, slot = 0) {
    const progressToast = notify.progress('Google Drive', `Checking local cache for ${file.name}...`, 15);
    try {
      const res = await api.translateGoogleFile({
        fileId: file.id,
        fileName: file.name,
        md5Checksum: file.md5Checksum,
        size: file.size,
      });

      const model = res.model;
      const driveParentId = file.parentId || '';
      const driveFileId = file.id || '';
      await this.refreshModels();

      if (res.cached) {
        if (model.quality === 'optimized' || model.status === 'success') {
          progressToast.succeed(`Loaded "${model.name}" from local SVF2 cache!`);
          await this.openModel({
            urn: model.urn,
            name: model.name,
            slot,
            source: 'public',
            format: 'svf2',
            driveParentId,
            driveFileId,
          });
        } else if (model.quality === 'preview' || model.status === 'preview') {
          progressToast.succeed(`Fast preview ready for "${model.name}". Optimizing SVF2...`);
          await this.openModel({
            urn: model.urn,
            name: model.name,
            slot,
            source: 'public',
            format: 'svf',
            driveParentId,
            driveFileId,
          });
          this.pollTranslation(model.urn, model.name, {
            autoOpen: false,
            slot,
            quiet: true,
            driveParentId,
            driveFileId,
          });
        } else {
          progressToast.update(55, `Resuming fast preview translation for ${model.name}...`);
          this.pollTranslation(model.urn, model.name, {
            autoOpen: true,
            slot,
            existingToast: progressToast,
            driveParentId,
            driveFileId,
          });
        }
        return;
      }

      progressToast.update(55, `Streamed from Drive to S3. Building fast preview for ${model.name}...`);
      this.pollTranslation(model.urn, model.name, {
        autoOpen: true,
        slot,
        existingToast: progressToast,
        driveParentId,
        driveFileId,
      });
    } catch (err) {
      progressToast.fail(err.message);
    }
  }

  async refreshModels() {
    this.dom.modelsList.innerHTML = `
      <div class="flex items-center justify-center gap-2 py-8 text-xs text-slate-500 dark:text-slate-400">
        <span class="w-4 h-4 rounded-full border-2 border-brand-500 border-t-transparent animate-spin"></span>
        Loading OSS &amp; Local DB...
      </div>
    `;
    try {
      this.ossModels = await api.listModels();
      this.renderModelsList();

      for (const m of this.ossModels) {
        if (m.status === 'inprogress' || m.status === 'pending' || m.quality === 'preview' || m.status === 'preview') {
          this.pollTranslation(m.urn, m.name, { autoOpen: false, quiet: m.quality === 'preview' });
        }
      }
    } catch (err) {
      this.dom.modelsList.innerHTML = `
        <div class="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs text-amber-600 dark:text-amber-300">
          ${escapeHtml(err.message)}
        </div>
      `;
    }
  }

  renderModelsList() {
    const query = (this.dom.modelSearchInput?.value || '').trim().toLowerCase();
    const filtered = this.ossModels.filter((m) => m.name.toLowerCase().includes(query));

    if (!filtered.length) {
      this.dom.modelsList.innerHTML = `
        <div class="text-center py-8 px-4 text-xs text-slate-500 dark:text-slate-400">
          ${this.ossModels.length ? 'No models match your search.' : 'No converted models yet. Upload a CAD/BIM file or pick one from Google Drive.'}
        </div>
      `;
      return;
    }

    this.dom.modelsList.innerHTML = '';
    for (const model of filtered) {
      const card = document.createElement('div');
      card.className =
        'group rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-900/70 hover:border-brand-500/50 p-3 transition-all';

      card.innerHTML = `
        <div class="flex items-start justify-between gap-2">
          <button type="button" data-action="open" class="text-left min-w-0 flex-1 cursor-pointer">
            <p class="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate group-hover:text-brand-600 dark:group-hover:text-brand-400 transition-colors">
              ${escapeHtml(model.name)}
            </p>
            <div class="flex items-center gap-1.5 flex-wrap mt-1">
              <span class="text-[11px] text-slate-500 dark:text-slate-400">${formatBytes(model.size)}</span>
              ${statusBadge(model.status, model.progress, model.quality)}
              ${model.cachedInDb && (model.status === 'success' || model.status === 'preview') ? `<span title="URN persisted in local SQLite registry" class="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">DB Cached</span>` : ''}
            </div>
          </button>
        </div>
        <div class="flex items-center gap-1.5 mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80">
          <button type="button" data-action="open" class="flex-1 py-1 px-2 rounded-lg text-[11px] font-medium bg-brand-500/10 text-brand-600 dark:text-brand-400 hover:bg-brand-500/20 transition-colors cursor-pointer">
            Open
          </button>
          <button type="button" data-action="split" title="Open in Split View" class="py-1 px-2 rounded-lg text-[11px] font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 transition-colors cursor-pointer">
            Split
          </button>
          <button type="button" data-action="retranslate" title="Translate / Refresh SVF2" class="p-1.5 rounded-lg text-slate-500 hover:text-brand-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer">
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>
          </button>
          <button type="button" data-action="delete" title="Delete model" class="p-1.5 rounded-lg text-slate-500 hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer">
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
          </button>
        </div>
      `;

      card.querySelectorAll('[data-action="open"]').forEach((el) => {
        el.addEventListener('click', () => this.openOssModel(model, 0));
      });
      card.querySelector('[data-action="split"]')?.addEventListener('click', () => this.openOssModel(model, 1));
      card.querySelector('[data-action="retranslate"]')?.addEventListener('click', async () => {
        try {
          await api.translateModel(model.urn, { force: true });
          notify.info('Translation Queued', `Re-translating ${model.name} to SVF2.`);
          this.pollTranslation(model.urn, model.name, { autoOpen: false });
        } catch (err) {
          notify.error('Translation Error', err.message);
        }
      });
      card.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
        if (!window.confirm(`Delete "${model.name}" from local DB and OSS?`)) return;
        try {
          await api.deleteModel(model.urn, model.objectKey || model.name);
          notify.success('Model Deleted', `${model.name} removed.`);
          await this.refreshModels();
        } catch (err) {
          notify.error('Delete Failed', err.message);
        }
      });

      this.dom.modelsList.appendChild(card);
    }
  }

  async openOssModel(model, slot = 0) {
    if (model.quality === 'optimized' || model.status === 'success') {
      await this.openModel({ urn: model.urn, name: model.name, slot, source: 'public', format: 'svf2' });
      return;
    }

    if (model.quality === 'preview' || model.status === 'preview') {
      await this.openModel({ urn: model.urn, name: model.name, slot, source: 'public', format: 'svf' });
      if (model.optimizedStatus !== 'success') {
        this.pollTranslation(model.urn, model.name, { autoOpen: false, slot, quiet: true });
      }
      return;
    }

    if (model.status === 'inprogress' || model.status === 'pending') {
      notify.info('Translation In Progress', `${model.name} is still translating (${model.progress}).`);
      this.pollTranslation(model.urn, model.name, { autoOpen: true, slot });
      return;
    }

    if (model.status === 'n/a') {
      try {
        await api.translateModel(model.urn, { mode: 'fast' });
        this.pollTranslation(model.urn, model.name, { autoOpen: true, slot });
      } catch (err) {
        notify.error('Translation Error', err.message);
      }
      return;
    }

    const status = await api.getModelStatus(model.urn);
    const errMsg = status.messages?.map((m) => m.message).filter(Boolean).join(' ') || 'Translation failed.';
    notify.error('Model Translation Failed', errMsg);
  }

  handleFileSelection(file) {
    if (file.name.toLowerCase().endsWith('.zip')) {
      this.pendingUploadFile = file;
      this.dom.uploadFilenameLabel.textContent = file.name;
      this.dom.uploadRootFileInput.value = '';
      this.dom.uploadModal.classList.remove('hidden');
      this.dom.uploadRootFileInput.focus();
    } else {
      this.uploadAndTranslate(file);
    }
  }

  async uploadAndTranslate(file, rootFilename = '') {
    const progressToast = notify.progress('Preparing Upload', file.name, 2);
    try {
      const result = await api.uploadModelDirect(file, {
        rootFilename,
        onStatus: (msg) => {
          progressToast.update(5, msg);
        },
        onProgress: (pct) => {
          progressToast.update(
            Math.max(5, Math.round(pct * 0.55)),
            `Direct-to-S3 ${file.name} (${pct}%)`
          );
        },
      });

      const model = result.model;
      await this.refreshModels();

      if (result.cached) {
        if (model.quality === 'optimized' || model.status === 'success') {
          progressToast.succeed(`Loaded "${model.name}" from local SVF2 cache (0 re-conversion)!`);
          await this.openModel({ urn: model.urn, name: model.name, slot: 0, source: 'public', format: 'svf2' });
        } else if (model.quality === 'preview' || model.status === 'preview') {
          progressToast.succeed(`Fast preview ready for "${model.name}". Optimizing SVF2...`);
          await this.openModel({ urn: model.urn, name: model.name, slot: 0, source: 'public', format: 'svf' });
          this.pollTranslation(model.urn, model.name, { autoOpen: false, slot: 0, quiet: true });
        } else {
          progressToast.update(60, `Resuming fast preview translation for ${model.name}...`);
          this.pollTranslation(model.urn, model.name, {
            autoOpen: true,
            slot: 0,
            existingToast: progressToast,
          });
        }
        return;
      }

      progressToast.update(58, 'Uploaded to S3. Generating fast preview (SVF)...');
      this.pollTranslation(model.urn, model.name, {
        autoOpen: true,
        slot: 0,
        existingToast: progressToast,
      });
    } catch (err) {
      progressToast.fail(err.message);
    }
  }

  pollTranslation(
    urn,
    name,
    { autoOpen = false, slot = 0, existingToast = null, quiet = false, driveParentId = '', driveFileId = '' } = {}
  ) {
    if (this.activePolls.has(urn)) return;

    let toast = existingToast || (quiet ? null : notify.progress('Fast Preview (SVF)', name, 15));
    let previewOpened = !autoOpen;

    const poll = async () => {
      try {
        const manifest = await api.getModelStatus(urn);
        const pctMatch = String(manifest.progress || '').match(/(\d+)/);
        const rawPct = pctMatch ? Number(pctMatch[1]) : 15;

        // Stage 2 complete: Optimized SVF2 is ready
        if (manifest.optimized?.status === 'success' || manifest.quality === 'optimized') {
          this.activePolls.delete(urn);
          if (toast) {
            toast.succeed(`${name} optimized (SVF2) ready!`);
            toast = null;
          }
          await this.refreshModels();

          const activeSlot = viewerManager.models.findIndex((m) => m?.urn === urn);
          if (activeSlot !== -1 && viewerManager.models[activeSlot]?.format === 'svf') {
            this.pendingUpgrade = { urn, name, slot: activeSlot };
            this.dom.upgradeQualityBtn?.classList.remove('hidden');
            this.dom.upgradeQualityBtn.onclick = () => this.upgradeToOptimized(urn, name, activeSlot);
            notify.action(
              'Version optimisée SVF2 prête',
              `"${name}" est disponible en qualité complète (SVF2 + 2D + Master Views).`,
              {
                actionLabel: 'Rafraîchir (SVF2)',
                onAction: () => this.upgradeToOptimized(urn, name, activeSlot),
              }
            );
          } else if (!previewOpened && autoOpen) {
            await this.openModel({
              urn,
              name,
              slot,
              source: 'public',
              format: 'svf2',
              driveParentId,
              driveFileId,
            });
          }
          return;
        }

        // Stage 1 complete: Fast Preview SVF is ready -> open immediately while SVF2 builds in background
        if (!previewOpened && manifest.preview?.status === 'success') {
          previewOpened = true;
          if (toast) {
            toast.succeed(`Aperçu rapide (SVF) prêt ! Optimisation SVF2 en arrière-plan...`);
            toast = null;
          }
          await this.refreshModels();
          await this.openModel({
            urn,
            name,
            slot,
            source: 'public',
            format: 'svf',
            driveParentId,
            driveFileId,
          });
        }

        // Keep header badge updated with background SVF2 progress if viewing this model in SVF
        const activeModel0 = viewerManager.getLoadedModel(0);
        if (activeModel0?.urn === urn && activeModel0.format === 'svf' && this.dom.qualityBadge) {
          this.dom.qualityBadge.textContent = `Fast Preview • SVF2 ${manifest.optimized?.progress || '0%'}`;
          this.dom.qualityBadge.classList.remove('hidden');
        }

        if (manifest.status === 'failed' || manifest.status === 'timeout') {
          this.activePolls.delete(urn);
          const msg = manifest.messages?.map((m) => m.message).filter(Boolean).join(' ') || 'Translation failed.';
          if (toast) toast.fail(msg);
          else notify.error('Translation Failed', msg);
          await this.refreshModels();
          return;
        }

        if (toast) {
          const displayPct = existingToast ? 58 + Math.round(rawPct * 0.42) : Math.max(10, rawPct);
          toast.update(displayPct, `Building fast preview for ${name} (${manifest.progress || 'in progress'})`);
        }

        const timer = setTimeout(poll, 2500);
        this.activePolls.set(urn, timer);
      } catch (err) {
        this.activePolls.delete(urn);
        if (toast) toast.fail(err.message);
      }
    };

    const timer = setTimeout(poll, 1200);
    this.activePolls.set(urn, timer);
  }

  async upgradeToOptimized(urn, name, slot = 0) {
    this.dom.upgradeQualityBtn?.classList.add('hidden');
    const cameraState = viewerManager.getCameraState(slot);
    const current = viewerManager.getLoadedModel(slot);
    await this.openModel({
      urn,
      name,
      slot,
      source: current?.source || 'public',
      format: 'svf2',
      cameraState,
      driveParentId: current?.driveParentId || '',
      driveFileId: current?.driveFileId || '',
    });
  }

  async openModel({
    urn,
    name,
    slot = 0,
    source = 'public',
    format = 'svf2',
    cameraState = null,
    driveParentId = '',
    driveFileId = '',
  }) {
    if (slot === 1) {
      this.setSplitView(true);
    }

    this.dom.upgradeQualityBtn?.classList.add('hidden');
    const label = format === 'svf' ? 'Fast Preview (SVF)' : 'SVF2 Optimized';
    const loadingToast = notify.progress('Loading Viewer', `Streaming ${name} (${label})...`, 40);
    try {
      await viewerManager.loadModel(slot, {
        urn,
        name,
        source,
        format,
        cameraState,
        driveParentId,
        driveFileId,
      });
      loadingToast.succeed(`${name} (${label}) loaded`);
      this.syncExtensionsChecks();
    } catch (err) {
      loadingToast.fail(err.message);
    }
  }

  setSplitView(enabled) {
    this.splitEnabled = Boolean(enabled);
    this.dom.viewerPane1.classList.toggle('hidden', !this.splitEnabled);
    this.dom.viewerPane0.classList.toggle('lg:w-1/2', this.splitEnabled);
    this.dom.viewerPane0.classList.toggle('w-full', !this.splitEnabled);
    this.dom.splitViewBtn.classList.toggle('bg-brand-500/15', this.splitEnabled);
    this.dom.splitViewBtn.classList.toggle('text-brand-600', this.splitEnabled);
    this.dom.splitViewBtn.classList.toggle('dark:text-brand-400', this.splitEnabled);
    this.dom.cameraSyncBtn.classList.toggle('hidden', !this.splitEnabled);
    setTimeout(() => viewerManager.resizeAll(), 50);
  }

  syncViewerStage(state) {
    const hasAny = state.hasPrimary || state.hasSecondary;
    this.dom.emptyState?.classList.toggle('hidden', hasAny);

    if (state.models[0]) {
      this.dom.activeModelBadge.textContent = state.models[0].name;
      this.dom.activeModelBadge.classList.remove('hidden');
      this.dom.pane0Label.textContent = state.models[0].name;

      if (this.dom.qualityBadge) {
        const isPreview = state.models[0].format === 'svf';
        this.dom.qualityBadge.textContent = isPreview ? 'Fast Preview (SVF)' : 'SVF2 Optimized';
        this.dom.qualityBadge.classList.remove('hidden');
        this.dom.qualityBadge.className = isPreview
          ? 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-300 border border-amber-500/25'
          : 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/25';
      }
    } else {
      this.dom.activeModelBadge.classList.add('hidden');
      this.dom.qualityBadge?.classList.add('hidden');
      this.dom.upgradeQualityBtn?.classList.add('hidden');
      this.dom.pane0Label.textContent = 'Primary View';
    }

    if (state.models[1]) {
      this.dom.pane1Label.textContent = state.models[1].name;
    } else {
      this.dom.pane1Label.textContent = 'Secondary View (Split)';
    }
  }

  renderExtensionsDrawer() {
    const all = [...BUILTIN_EXTENSIONS, ...CUSTOM_EXTENSIONS];
    this.dom.extensionsList.innerHTML = '';

    for (const ext of all) {
      const label = document.createElement('label');
      label.className =
        'flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer transition-colors';
      label.innerHTML = `
        <div>
          <p class="text-xs font-semibold text-slate-800 dark:text-slate-100">${escapeHtml(ext.label)}</p>
          <p class="text-[10px] text-slate-500 dark:text-slate-400">${escapeHtml(ext.category)} • ${escapeHtml(ext.id)}</p>
        </div>
        <input type="checkbox" data-ext-id="${escapeHtml(ext.id)}" ${ext.defaultOn ? 'checked' : ''}
          class="w-4 h-4 accent-brand-500 rounded cursor-pointer" />
      `;

      const input = label.querySelector('input');
      input.addEventListener('change', async () => {
        if (!viewerManager.getViewer(0)) {
          notify.warning('No Model Loaded', 'Load a model first to toggle extensions.');
          input.checked = !input.checked;
          return;
        }
        try {
          await viewerManager.toggleExtension(ext.id, input.checked, 0);
          notify.info(ext.label, input.checked ? 'Extension enabled.' : 'Extension disabled.');
        } catch (err) {
          input.checked = !input.checked;
          notify.error('Extension Error', err.message);
        }
      });

      this.dom.extensionsList.appendChild(label);
    }
  }

  syncExtensionsChecks() {
    this.dom.extensionsList?.querySelectorAll('input[data-ext-id]').forEach((input) => {
      input.checked = viewerManager.isExtensionLoaded(input.dataset.extId, 0);
    });
  }

  openShareModal() {
    const model = viewerManager.getLoadedModel(0);
    if (!model) {
      notify.warning('No Model Loaded', 'Open a model in the primary viewer before sharing.');
      return;
    }
    this.dom.shareResultBox.classList.add('hidden');
    this.dom.sharePasswordInput.value = '';
    this.dom.shareModal.classList.remove('hidden');
  }

  async handleCreateShareLink() {
    const model = viewerManager.getLoadedModel(0);
    if (!model) return;
    try {
      const res = await api.createShareLink({
        urn: model.urn,
        name: model.name,
        format: model.format || 'svf2',
        password: this.dom.sharePasswordInput.value,
        expiresIn: this.dom.shareExpirySelect.value,
      });
      this.dom.shareResultUrl.value = res.url;
      this.dom.shareResultBox.classList.remove('hidden');
      await navigator.clipboard.writeText(res.url).catch(() => {});
      notify.success('Share Link Created', 'Signed link generated and copied to clipboard.');
    } catch (err) {
      notify.error('Share Error', err.message);
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const app = new AppController();
  app.init();
});
