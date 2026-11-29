import { notify } from '../notifications.js';

const EXPORT_ICON = `<svg viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;

function getLeafDbIds(model) {
  const tree = model?.getInstanceTree();
  if (!tree) return [];
  const dbIds = [];
  tree.enumNodeChildren(
    tree.getRootId(),
    (id) => {
      if (tree.getChildCount(id) === 0) dbIds.push(id);
    },
    true
  );
  return dbIds;
}

function escapeCsvCell(value) {
  const str = String(value ?? '').replace(/\r?\n/g, ' ');
  if (str.includes(',') || str.includes('"')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export class ExportDataExtension extends window.Autodesk.Viewing.Extension {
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

    this._button = new window.Autodesk.Viewing.UI.Button('classicExportDataBtn');
    this._button.setToolTip('Export Model Properties (CSV)');
    this._button.icon.classList.add('aps-ext-icon');
    this._button.icon.innerHTML = EXPORT_ICON;
    this._button.onClick = () => this.exportProperties('csv');
    this._group.addControl(this._button);
  }

  exportProperties(format = 'csv') {
    const model = this.viewer.model;
    if (!model) {
      notify.warning('No Model Loaded', 'Load a 3D or 2D model before exporting properties.');
      return;
    }

    const selection = this.viewer.getSelection();
    const targetIds = selection.length > 0 ? selection : getLeafDbIds(model);
    if (!targetIds.length) {
      notify.warning('Nothing to Export', 'No model elements found.');
      return;
    }

    const task = notify.progress(
      'Exporting Metadata',
      `Reading properties for ${targetIds.length} element(s)...`,
      25
    );

    model.getBulkProperties2(
      targetIds,
      { ignoreHidden: false },
      (items) => {
        try {
          task.update(75, 'Formatting export file...');
          const rows = items.map((item) => {
            const flat = { dbId: item.dbId, Name: item.name || '' };
            for (const prop of item.properties || []) {
              if (prop.hidden) continue;
              const col = prop.displayCategory
                ? `${prop.displayCategory} - ${prop.displayName}`
                : prop.displayName;
              flat[col] = prop.displayValue ?? '';
            }
            return flat;
          });

          const timestamp = new Date().toISOString().slice(0, 10);
          if (format === 'json') {
            const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
            downloadBlob(blob, `model-properties-${timestamp}.json`);
          } else {
            const headerSet = new Set(['dbId', 'Name']);
            for (const row of rows) {
              for (const key of Object.keys(row)) headerSet.add(key);
            }
            const headers = Array.from(headerSet);
            const lines = [
              headers.map(escapeCsvCell).join(','),
              ...rows.map((row) => headers.map((h) => escapeCsvCell(row[h])).join(',')),
            ];
            const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
              type: 'text/csv;charset=utf-8;',
            });
            downloadBlob(blob, `model-properties-${timestamp}.csv`);
          }

          task.succeed(`Exported ${rows.length} element(s) to ${format.toUpperCase()}.`);
        } catch (err) {
          task.fail(err.message);
        }
      },
      (err) => {
        task.fail(err?.message || 'Failed to read model properties.');
      }
    );
  }
}
