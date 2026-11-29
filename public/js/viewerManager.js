import { api } from './api.js';
import { registerCustomExtensions } from './extensions/index.js';
import { notify } from './notifications.js';

export const BUILTIN_EXTENSIONS = [
  { id: 'Autodesk.DocumentBrowser', label: 'Document Browser', category: 'Built-in', defaultOn: true },
  { id: 'Autodesk.Section', label: 'Section Planes & Box', category: 'Built-in', defaultOn: true },
  { id: 'Autodesk.Measure', label: 'Precision Measure', category: 'Built-in', defaultOn: true },
  { id: 'Autodesk.BimWalk', label: 'First-Person Walk', category: 'Built-in', defaultOn: true },
  { id: 'Autodesk.VisualClusters', label: 'Visual Clusters', category: 'Built-in', defaultOn: true },
  { id: 'Autodesk.Viewing.MarkupsCore', label: 'Markups Core', category: 'Built-in', defaultOn: true },
  { id: 'Autodesk.Viewing.MarkupsGui', label: 'Markups Toolbar', category: 'Built-in', defaultOn: true },
];

export const CUSTOM_EXTENSIONS = [
  { id: 'Classic.SummaryChart', label: 'Analytics Chart', category: 'Custom', defaultOn: true },
  { id: 'Classic.Issues', label: '3D Part Issues (SQLite)', category: 'Custom', defaultOn: true },
  { id: 'Classic.ExportData', label: 'Export Properties (CSV/JSON)', category: 'Custom', defaultOn: true },
  { id: 'Classic.RevitWorksheet', label: 'Revit Worksheet -> Google Drive', category: 'Custom', defaultOn: false },
  { id: 'Classic.Screenshot', label: 'Screenshot & PDF', category: 'Custom', defaultOn: true },
  { id: 'Classic.Transform', label: 'Move Component Gizmo', category: 'Custom', defaultOn: true },
  { id: 'Classic.DrawTool', label: '3D Shape Overlay', category: 'Custom', defaultOn: true },
];

export class ViewerManager {
  constructor() {
    this.viewers = [null, null];
    this.models = [null, null]; // { urn, name, source, format }
    this.initPromise = null;
    this.initializedFormat = null;
    this.currentTokenSource = 'public';
    this.cameraSyncEnabled = false;
    this._syncingCamera = false;
    this.theme = document.documentElement.classList.contains('dark') ? 'dark-theme' : 'light-theme';
    this.runtimeConfig = {
      region: 'US',
      viewerEnv: 'AutodeskProduction2',
      viewerApi: 'streamingV2',
    };
    this.observers = [];
    this.onStateChange = null;
  }

  setRuntimeConfig(cfg) {
    if (cfg?.region) this.runtimeConfig.region = cfg.region;
    if (cfg?.viewerEnv) this.runtimeConfig.viewerEnv = cfg.viewerEnv;
    if (cfg?.viewerApi) this.runtimeConfig.viewerApi = cfg.viewerApi;
  }

  _resolveEndpointOptions(format = 'svf2') {
    const isEmea = this.runtimeConfig.region === 'EMEA';
    if (format === 'svf') {
      return {
        env: 'AutodeskProduction',
        api: isEmea ? 'derivativeV2_EU' : 'derivativeV2',
      };
    }
    return {
      env: 'AutodeskProduction2',
      api: isEmea ? 'streamingV2_EU' : 'streamingV2',
    };
  }

  /**
   * Initializes Autodesk.Viewing runtime for either 'svf' (fast preview) or 'svf2' (optimized),
   * gracefully re-initializing if switching formats in-session.
   */
  async ensureInitialized(tokenSource = 'public', format = 'svf2') {
    this.currentTokenSource = tokenSource;
    const targetFormat = format === 'svf' ? 'svf' : 'svf2';

    if (this.initPromise && this.initializedFormat === targetFormat) {
      return this.initPromise;
    }

    if (this.initPromise && this.initializedFormat !== targetFormat) {
      this.destroyViewer(0);
      this.destroyViewer(1);
      try {
        window.Autodesk?.Viewing?.shutdown?.();
      } catch {
        // ignore shutdown errors
      }
      this.initPromise = null;
      this.initializedFormat = null;
    }

    const endpoint = this._resolveEndpointOptions(targetFormat);
    this.initializedFormat = targetFormat;

    this.initPromise = new Promise((resolve, reject) => {
      if (typeof window.Autodesk?.Viewing?.Initializer !== 'function') {
        reject(new Error('Autodesk APS Viewer SDK failed to load from CDN.'));
        return;
      }

      const options = {
        env: endpoint.env,
        api: endpoint.api,
        getAccessToken: async (onSuccess) => {
          try {
            const token = await api.getViewerToken(this.currentTokenSource);
            onSuccess(token.access_token, token.expires_in);
          } catch (err) {
            notify.error('Viewer Token Error', err.message);
          }
        },
      };

      window.Autodesk.Viewing.Initializer(options, () => {
        registerCustomExtensions();
        resolve();
      });
    });

    return this.initPromise;
  }

  getViewer(slot = 0) {
    return this.viewers[slot] || null;
  }

  getLoadedModel(slot = 0) {
    return this.models[slot] || null;
  }

  getCameraState(slot = 0) {
    const viewer = this.viewers[slot];
    if (!viewer) return null;
    try {
      return viewer.getState({ viewport: true })?.viewport || null;
    } catch {
      return null;
    }
  }

  /**
   * Loads a URN into viewer slot 0 (primary) or 1 (split view).
   */
  async loadModel(
    slot,
    {
      urn,
      name = 'Model',
      source = 'public',
      minimal = false,
      format = 'svf2',
      cameraState = null,
      driveParentId = '',
      driveFileId = '',
    }
  ) {
    const container = document.getElementById(`viewer${slot}`);
    if (!container) {
      throw new Error(`Viewer container #viewer${slot} not found.`);
    }

    const targetFormat = format === 'svf' ? 'svf' : 'svf2';
    await this.ensureInitialized(source, targetFormat);

    // Tear down previous viewer in this slot cleanly to prevent WebGL context leaks
    this.destroyViewer(slot);

    const extensionIds = minimal
      ? ['Autodesk.DocumentBrowser', 'Autodesk.Section', 'Autodesk.Measure', 'Autodesk.BimWalk', 'Classic.Screenshot']
      : [
          ...BUILTIN_EXTENSIONS.filter((e) => e.defaultOn).map((e) => e.id),
          ...CUSTOM_EXTENSIONS.filter((e) => e.defaultOn).map((e) => e.id),
        ];

    const viewer = new window.Autodesk.Viewing.GuiViewer3D(container, {
      extensions: extensionIds,
      theme: this.theme,
    });

    const modelMeta = { urn, name, source, format: targetFormat, driveParentId, driveFileId };
    this.viewers[slot] = viewer;
    this.models[slot] = modelMeta;
    viewer._classicModelMeta = modelMeta;

    const startResult = viewer.start();
    if (startResult > 0) {
      this.viewers[slot] = null;
      this.models[slot] = null;
      throw new Error(`Failed to initialize WebGL context (code ${startResult}).`);
    }

    viewer.setTheme(this.theme);

    // Attach ResizeObserver for responsive pane resizing
    const ro = new ResizeObserver(() => {
      if (this.viewers[slot]) {
        this.viewers[slot].resize();
      }
    });
    ro.observe(container);
    this.observers[slot] = ro;

    // Bind camera synchronization listener
    viewer.addEventListener(window.Autodesk.Viewing.CAMERA_CHANGE_EVENT, () => {
      this._handleCameraSync(slot);
    });

    return new Promise((resolve, reject) => {
      const normalizedUrn = urn.startsWith('urn:') ? urn : `urn:${urn}`;

      window.Autodesk.Viewing.Document.load(
        normalizedUrn,
        async (doc) => {
          try {
            const defaultGeometry = doc.getRoot().getDefaultGeometry();
            if (!defaultGeometry) {
              throw new Error('No 2D/3D viewable geometry found in this model.');
            }

            // Load AEC metadata if available, then conditionally attach AEC extensions
            doc
              .downloadAecModelData()
              .then((aecData) => {
                if (aecData && !minimal && this.viewers[slot] === viewer) {
                  viewer.loadExtension('Autodesk.AEC.LevelsExtension').catch(() => {});
                  viewer.loadExtension('Autodesk.AEC.Minimap3DExtension').catch(() => {});
                }
              })
              .catch(() => {});

            await viewer.loadDocumentNode(doc, defaultGeometry);
            if (!minimal && this.viewers[slot] === viewer && /\.rvt$/i.test(name || '')) {
              await viewer.loadExtension('Classic.RevitWorksheet').catch(() => {});
            }
            viewer.setTheme(this.theme);
            if (cameraState) {
              try {
                viewer.restoreState({ viewport: cameraState }, null, true);
              } catch {
                // ignore incompatible camera state
              }
            }
            this._emitStateChange();
            resolve(viewer);
          } catch (err) {
            reject(err);
          }
        },
        (errorCode, errorMsg) => {
          const err = new Error(`Could not load model document (code ${errorCode}): ${errorMsg || 'Unknown error'}`);
          reject(err);
        }
      );
    });
  }

  destroyViewer(slot) {
    if (this.observers[slot]) {
      this.observers[slot].disconnect();
      this.observers[slot] = null;
    }
    if (this.viewers[slot]) {
      try {
        this.viewers[slot].finish();
      } catch {
        // ignore teardown errors
      }
      this.viewers[slot] = null;
    }
    this.models[slot] = null;
    const container = document.getElementById(`viewer${slot}`);
    if (container) container.innerHTML = '';
    this._emitStateChange();
  }

  resizeAll() {
    for (const v of this.viewers) {
      if (v) v.resize();
    }
  }

  setTheme(isDark) {
    this.theme = isDark ? 'dark-theme' : 'light-theme';
    for (const v of this.viewers) {
      if (v) v.setTheme(this.theme);
    }
  }

  setCameraSync(enabled) {
    this.cameraSyncEnabled = Boolean(enabled);
  }

  _handleCameraSync(sourceSlot) {
    if (!this.cameraSyncEnabled || this._syncingCamera) return;
    const otherSlot = sourceSlot === 0 ? 1 : 0;
    const src = this.viewers[sourceSlot];
    const dst = this.viewers[otherSlot];
    if (!src || !dst || !src.model || !dst.model) return;

    this._syncingCamera = true;
    try {
      const state = src.getState({ viewport: true });
      if (state?.viewport) {
        dst.restoreState({ viewport: state.viewport }, null, true);
      }
    } finally {
      requestAnimationFrame(() => {
        this._syncingCamera = false;
      });
    }
  }

  async toggleExtension(extensionId, enabled, slot = 0) {
    const viewer = this.viewers[slot];
    if (!viewer) return false;
    if (enabled) {
      await viewer.loadExtension(extensionId);
    } else {
      viewer.unloadExtension(extensionId);
    }
    return true;
  }

  isExtensionLoaded(extensionId, slot = 0) {
    const viewer = this.viewers[slot];
    if (!viewer) return false;
    return Boolean(viewer.getExtension(extensionId));
  }

  applyDisplaySetting(setting, value) {
    for (const viewer of this.viewers) {
      if (!viewer) continue;
      switch (setting) {
        case 'envPreset':
          viewer.setLightPreset(Number(value));
          break;
        case 'ghosting':
          viewer.setGhosting(Boolean(value));
          break;
        case 'groundShadow':
          viewer.setGroundShadow(Boolean(value));
          break;
        case 'ambientOcclusion':
          viewer.setEnvMapBackground(false);
          if (viewer.prefs) {
            viewer.prefs.set('ambientShadows', Boolean(value));
          }
          break;
        case 'projection':
          if (value === 'ortho') {
            viewer.navigation.toOrthographic();
          } else {
            viewer.navigation.toPerspective();
          }
          break;
        case 'resetView':
          viewer.showAll();
          viewer.navigation.setRequestHomeView(true);
          break;
        default:
          break;
      }
    }
  }

  _emitStateChange() {
    if (typeof this.onStateChange === 'function') {
      this.onStateChange({
        models: [...this.models],
        hasPrimary: Boolean(this.viewers[0]),
        hasSecondary: Boolean(this.viewers[1]),
      });
    }
  }
}

export const viewerManager = new ViewerManager();
