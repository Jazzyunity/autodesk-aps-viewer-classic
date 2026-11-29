import { notify } from '../notifications.js';

const CAMERA_ICON = `<svg viewBox="0 0 24 24"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>`;

export async function captureViewerScreenshot(viewer) {
  const rect = viewer.container.getBoundingClientRect();
  const width = Math.max(800, Math.round(rect.width * Math.min(window.devicePixelRatio || 1, 2)));
  const height = Math.max(600, Math.round(rect.height * Math.min(window.devicePixelRatio || 1, 2)));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const screenshotUrl = await new Promise((resolve) => {
    viewer.getScreenShot(width, height, (blobUrl) => resolve(blobUrl));
  });

  await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      ctx.drawImage(img, 0, 0, width, height);
      resolve();
    };
    img.onerror = reject;
    img.src = screenshotUrl;
  });

  // Composite active MarkupsCore annotations if loaded and visible
  try {
    const markups = viewer.getExtension('Autodesk.Viewing.MarkupsCore');
    if (markups && typeof markups.renderToCanvas === 'function' && markups.svg) {
      await new Promise((resolve) => {
        markups.renderToCanvas(ctx, resolve, true);
      });
    }
  } catch {
    // Ignore markup composite errors when markups are inactive
  }

  return canvas.toDataURL('image/png');
}

export class ScreenshotExtension extends window.Autodesk.Viewing.Extension {
  constructor(viewer, options) {
    super(viewer, options);
    this._group = null;
    this._button = null;
  }

  load() {
    return true;
  }

  unload() {
    if (this._group && this._button) {
      this._group.removeControl(this._button);
      if (this._group.getNumberOfControls() === 0) {
        this.viewer.toolbar.removeControl(this._group);
      }
    }
    return true;
  }

  onToolbarCreated() {
    this._group = this.viewer.toolbar.getControl('classicExtensionsToolbar');
    if (!this._group) {
      this._group = new window.Autodesk.Viewing.UI.ControlGroup('classicExtensionsToolbar');
      this.viewer.toolbar.addControl(this._group);
    }

    this._button = new window.Autodesk.Viewing.UI.Button('classicScreenshotBtn');
    this._button.setToolTip('Capture Screenshot / Save PDF');
    this._button.icon.classList.add('aps-ext-icon');
    this._button.icon.innerHTML = CAMERA_ICON;
    this._button.onClick = async () => {
      try {
        const dataUrl = await captureViewerScreenshot(this.viewer);
        const event = new CustomEvent('aps:screenshot', {
          detail: { dataUrl },
          cancelable: true,
        });
        const handled = !window.dispatchEvent(event);
        if (!handled) {
          // Fallback for standalone/share pages without preview modal
          const link = document.createElement('a');
          link.href = dataUrl;
          link.download = `aps-viewer-capture-${Date.now()}.png`;
          link.click();
          notify.success('Screenshot Captured', 'Saved PNG image to your downloads.');
        }
      } catch (err) {
        notify.error('Screenshot Failed', err.message);
      }
    };
    this._group.addControl(this._button);
  }
}
