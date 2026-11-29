import { api } from '../api.js';
import { notify } from '../notifications.js';

const WORKSHEET_ICON = `<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/><line x1="12" y1="10" x2="12" y2="20"/></svg>`;

const CORE_PROP_NAMES = new Set([
  'category',
  'categoryid',
  'elementid',
  'family',
  'family name',
  'type',
  'type name',
  'level',
  'reference level',
  'base constraint',
  'name',
]);

const MAX_CATEGORY_TABS = 40;
const MAX_DYNAMIC_COLS = 20;
const CHUNK_SIZE = 2500;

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

function getBulkPropertiesChunk(model, dbIds) {
  return new Promise((resolve, reject) => {
    model.getBulkProperties2(
      dbIds,
      { ignoreHidden: false },
      (items) => resolve(items || []),
      (err) => reject(err instanceof Error ? err : new Error(String(err || 'Property extraction failed')))
    );
  });
}

function parseRevitElementId(name, propsMap) {
  const direct = propsMap.get('elementid') || propsMap.get('id');
  if (direct !== undefined && direct !== '') return String(direct);
  const match = String(name || '').match(/\[(\d+)\]\s*$/);
  return match ? match[1] : '';
}

function normalizeCategoryName(rawCategory) {
  const clean = String(rawCategory || '')
    .replace(/^Revit\s+/i, '')
    .trim();
  return clean || 'Other Elements';
}

function formatCellValue(prop) {
  if (!prop) return '';
  const val = prop.displayValue;
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') return Number.isFinite(val) ? val : '';
  const str = String(val).replace(/\r?\n/g, ' ').trim();
  if (!str) return '';
  if (prop.units && !str.endsWith(prop.units)) {
    return `${str} ${prop.units}`;
  }
  return str;
}

function buildRevitWorksheets(items, modelName) {
  const categoryBuckets = new Map();

  for (const item of items) {
    const propsMap = new Map();
    const visibleProps = [];

    for (const prop of item.properties || []) {
      if (!prop || prop.hidden || prop.displayCategory === '__internalref__') continue;
      const key = String(prop.displayName || prop.attributeName || '').trim();
      if (!key) continue;
      const value = formatCellValue(prop);
      if (value === '') continue;

      const lower = key.toLowerCase();
      if (!propsMap.has(lower)) {
        propsMap.set(lower, value);
      }
      visibleProps.push({ key, lower, value });
    }

    const rawCategory = propsMap.get('category') || '';
    const category = normalizeCategoryName(rawCategory);
    if (!categoryBuckets.has(category)) {
      categoryBuckets.set(category, {
        category,
        elements: [],
        propCounts: new Map(),
      });
    }

    const bucket = categoryBuckets.get(category);
    const elementId = parseRevitElementId(item.name, propsMap) || String(item.dbId);
    const family = propsMap.get('family') || propsMap.get('family name') || '';
    const typeName = propsMap.get('type') || propsMap.get('type name') || '';
    const level =
      propsMap.get('level') ||
      propsMap.get('reference level') ||
      propsMap.get('base constraint') ||
      '';

    const dynamicProps = new Map();
    for (const { key, lower, value } of visibleProps) {
      if (CORE_PROP_NAMES.has(lower)) continue;
      if (!dynamicProps.has(key)) {
        dynamicProps.set(key, value);
        bucket.propCounts.set(key, (bucket.propCounts.get(key) || 0) + 1);
      }
    }

    bucket.elements.push({
      dbId: item.dbId,
      elementId,
      name: String(item.name || '').trim() || `Element ${item.dbId}`,
      family,
      typeName,
      level,
      dynamicProps,
    });
  }

  const sortedBuckets = Array.from(categoryBuckets.values()).sort(
    (a, b) => b.elements.length - a.elements.length
  );

  // Merge long tail into "Other Categories" if model has many distinct categories
  const mainBuckets = sortedBuckets.slice(0, MAX_CATEGORY_TABS);
  if (sortedBuckets.length > MAX_CATEGORY_TABS) {
    const overflow = {
      category: 'Other Categories',
      elements: [],
      propCounts: new Map(),
    };
    for (const tail of sortedBuckets.slice(MAX_CATEGORY_TABS)) {
      for (const el of tail.elements) {
        overflow.elements.push(el);
      }
      for (const [k, count] of tail.propCounts.entries()) {
        overflow.propCounts.set(k, (overflow.propCounts.get(k) || 0) + count);
      }
    }
    mainBuckets.push(overflow);
  }

  const summaryRows = [
    ['Model File', modelName || 'Revit Model', '', ''],
    ['Total Elements Extracted', items.length, '', ''],
    ['Extracted At (UTC)', new Date().toISOString(), '', ''],
    ['', '', '', ''],
    ['Category', 'Element Count', 'Worksheet Tab', 'Top Extracted Parameters'],
  ];

  const categorySheets = [];

  for (const bucket of mainBuckets) {
    const topDynamicCols = Array.from(bucket.propCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_DYNAMIC_COLS)
      .map(([col]) => col);

    const columns = ['DbId', 'ElementId', 'Name', 'Family', 'Type', 'Level', ...topDynamicCols];
    const rows = bucket.elements.map((el) => [
      el.dbId,
      el.elementId,
      el.name,
      el.family,
      el.typeName,
      el.level,
      ...topDynamicCols.map((col) => el.dynamicProps.get(col) ?? ''),
    ]);

    summaryRows.push([
      bucket.category,
      bucket.elements.length,
      bucket.category.slice(0, 31),
      topDynamicCols.slice(0, 6).join(', '),
    ]);

    categorySheets.push({
      name: bucket.category,
      columns,
      rows,
    });
  }

  return [
    {
      name: 'Summary',
      columns: ['Metric / Category', 'Value / Count', 'Target Tab', 'Notes'],
      rows: summaryRows,
    },
    ...categorySheets,
  ];
}

export class RevitWorksheetExtension extends window.Autodesk.Viewing.Extension {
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

    this._button = new window.Autodesk.Viewing.UI.Button('classicRevitWorksheetBtn');
    this._button.setToolTip('Extract Revit Worksheet to Google Drive (Sheets)');
    this._button.icon.classList.add('aps-ext-icon');
    this._button.icon.innerHTML = WORKSHEET_ICON;
    this._button.onClick = () => this.extractAndAttachWorksheet();
    this._group.addControl(this._button);
  }

  async downloadWorkbookFallback(filename, modelName, sheets) {
    try {
      const blob = await api.downloadXlsxWorkbook({ filename, modelName, sheets });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${filename.replace(/\.(rvt|xlsx)$/i, '') || 'revit-worksheet'}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify.success('Excel Downloaded', `${link.download} saved locally.`);
    } catch (err) {
      notify.error('Excel Export Failed', err.message);
    }
  }

  async extractAndAttachWorksheet() {
    const model = this.viewer.model;
    if (!model) {
      notify.warning('No Model Loaded', 'Load a Revit (.rvt) model before extracting worksheets.');
      return;
    }

    const selection = this.viewer.getSelection();
    const targetIds = selection.length > 0 ? selection : getLeafDbIds(model);
    if (!targetIds.length) {
      notify.warning('Nothing to Extract', 'No extractable elements found in this model.');
      return;
    }

    const meta = this.viewer._classicModelMeta || {};
    const modelName = meta.name || 'Revit Model';
    const baseName = modelName.replace(/\.rvt$/i, '').trim() || 'Revit Model';
    const sheetTitle =
      selection.length > 0
        ? `${baseName} - Selection Worksheet`
        : `${baseName} - Revit Worksheet`;

    const progress = notify.progress(
      'Revit Worksheet',
      `Extracting Revit parameters for ${targetIds.length} element(s)...`,
      12
    );

    let sheets = null;
    try {
      const allItems = [];
      for (let i = 0; i < targetIds.length; i += CHUNK_SIZE) {
        const chunk = targetIds.slice(i, i + CHUNK_SIZE);
        const items = await getBulkPropertiesChunk(model, chunk);
        allItems.push(...items);
        const pct = 15 + Math.round((Math.min(i + CHUNK_SIZE, targetIds.length) / targetIds.length) * 45);
        progress.update(pct, `Reading parameters (${allItems.length}/${targetIds.length})...`);
      }

      progress.update(65, 'Grouping properties by Revit Category...');
      sheets = buildRevitWorksheets(allItems, modelName);

      progress.update(
        80,
        `Attaching "${sheetTitle}" (${sheets.length} tabs) to Google Drive...`
      );

      const result = await api.exportRevitWorksheetToDrive({
        title: sheetTitle,
        modelName,
        parentFolderId: meta.driveParentId || '',
        driveFileId: meta.driveFileId || '',
        sheets,
      });

      const locationNote = result.attachedToParent
        ? 'Attached directly in your Drive folder'
        : 'Saved to your Google Drive';
      progress.succeed(`${result.name} created (${sheets.length} tabs). ${locationNote}.`);

      notify.action(
        'Google Sheet Ready',
        `"${result.name}" (${allItems.length} elements, ${sheets.length} tabs) is attached to Google Drive.`,
        {
          actionLabel: 'Open Google Sheet',
          onAction: () => window.open(result.webViewLink, '_blank', 'noopener'),
          duration: 18000,
        }
      );
    } catch (err) {
      progress.fail(err.message);

      if (err.status === 401 || err.code === 'GOOGLE_SCOPE_UPGRADE_REQUIRED') {
        notify.action(
          'Google Drive Reconnect Needed',
          'Connect or reconnect Google Drive with write permission to attach Google Sheets directly.',
          {
            type: 'warning',
            actionLabel: 'Connect Google Drive',
            onAction: () => {
              window.location.href = '/api/google/login';
            },
            duration: 15000,
          }
        );
      }

      if (sheets?.length) {
        notify.action(
          'Download .xlsx Locally',
          'Save the extracted multi-tab Revit worksheet directly to your computer.',
          {
            type: 'info',
            actionLabel: 'Download .xlsx',
            onAction: () => this.downloadWorkbookFallback(sheetTitle, modelName, sheets),
            duration: 18000,
          }
        );
      }
    }
  }
}
