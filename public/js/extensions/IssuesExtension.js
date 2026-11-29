import { api } from '../api.js';
import { notify } from '../notifications.js';

const ISSUES_ICON = `<svg viewBox="0 0 24 24"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>`;

const STATUS_META = {
  open: {
    label: 'Open',
    badgeClass:
      'bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30',
    pinClass: 'bg-rose-500 border-white text-white shadow-rose-500/40',
    dotClass: 'bg-rose-500',
    priority: 3,
  },
  progress: {
    label: 'Progress',
    badgeClass:
      'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30',
    pinClass: 'bg-amber-500 border-white text-slate-950 shadow-amber-500/40',
    dotClass: 'bg-amber-500',
    priority: 2,
  },
  close: {
    label: 'Close',
    badgeClass:
      'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30',
    pinClass: 'bg-emerald-500 border-white text-white shadow-emerald-500/40',
    dotClass: 'bg-emerald-500',
    priority: 1,
  },
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(timestamp) {
  if (!timestamp) return '';
  try {
    return new Date(Number(timestamp)).toLocaleString(undefined, {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  } catch {
    return '';
  }
}

function computePartCenter(viewer, dbId) {
  const model = viewer?.model;
  if (!model || !Number.isInteger(dbId)) return null;
  const tree = model.getInstanceTree();
  const fragList = model.getFragmentList();
  const THREE = window.THREE;
  if (!tree || !fragList || !THREE) return null;

  const totalBox = new THREE.Box3();
  const fragBox = new THREE.Box3();
  tree.enumNodeFragments(
    dbId,
    (fragId) => {
      fragList.getWorldBounds(fragId, fragBox);
      totalBox.union(fragBox);
    },
    true
  );

  if (totalBox.isEmpty()) return null;
  const center = totalBox.getCenter ? totalBox.getCenter(new THREE.Vector3()) : totalBox.center();
  return {
    x: Number(center.x.toFixed(4)),
    y: Number(center.y.toFixed(4)),
    z: Number(center.z.toFixed(4)),
  };
}

function getNodeName(viewer, dbId) {
  const tree = viewer?.model?.getInstanceTree();
  if (!tree || !Number.isInteger(dbId)) return `Part #${dbId}`;
  const raw = tree.getNodeName(dbId);
  return String(raw || '').trim() || `Part #${dbId}`;
}

class IssuesDockingPanel extends window.Autodesk.Viewing.UI.DockingPanel {
  constructor(viewer, extension, id, title) {
    super(viewer.container, id, title);
    this.viewer = viewer;
    this.extension = extension;
    this.container.style.width = '390px';
    this.container.style.height = '540px';
    this.container.style.top = '58px';
    this.container.style.right = '16px';
    this.container.style.minWidth = '320px';
    this.container.style.minHeight = '360px';
    this.container.style.resize = 'both';

    this.createScrollContainer({ left: false, heightAdjustment: 45, marginTop: 0 });
    this._buildDom();
  }

  _buildDom() {
    this.root = document.createElement('div');
    this.root.className =
      'flex flex-col gap-3 p-3 min-h-full bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs select-text';

    // Prevent Viewer keyboard hotkeys while typing in inputs/textareas
    for (const evtName of ['keydown', 'keyup', 'keypress']) {
      this.root.addEventListener(evtName, (e) => e.stopPropagation());
    }

    this.scrollContainer.appendChild(this.root);
    this.render();
  }

  render() {
    if (!this.root) return;
    const ext = this.extension;
    const selected = ext.selectedPart;
    const counts = ext.counts || { all: 0, open: 0, progress: 0, close: 0 };

    if (ext.activeIssueDetail) {
      this._renderDetailView(ext.activeIssueDetail);
      return;
    }

    const filtered = ext.getFilteredIssues();
    const selectedCount = selected
      ? ext.issues.filter((issue) => issue.dbId === selected.dbId).length
      : 0;

    this.root.innerHTML = `
      <div class="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="w-2 h-2 rounded-full bg-brand-500 shrink-0"></span>
          <span class="font-semibold truncate text-slate-900 dark:text-white">SQLite Issues Tracker</span>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button type="button" data-action="toggle-pins" class="px-2 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer ${
            ext.showPins
              ? 'border-brand-500/40 bg-brand-500/10 text-brand-600 dark:text-brand-300'
              : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }">
            ${ext.showPins ? 'Pins ON' : 'Pins OFF'}
          </button>
          <button type="button" data-action="refresh" title="Rafraîchir" class="px-2 py-1 rounded-md text-[11px] font-medium border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer">
            ↻
          </button>
        </div>
      </div>

      <!-- Selected 3D Part Bar -->
      <div class="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-800/60 p-2.5 flex flex-col gap-2">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <p class="text-[10px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">
              Pièce 3D sélectionnée
            </p>
            ${
              selected
                ? `<p class="font-semibold text-slate-900 dark:text-white truncate" title="${escapeHtml(selected.partName)}">${escapeHtml(selected.partName)}</p>
                   <p class="text-[11px] text-slate-500 dark:text-slate-400 font-mono">dbId #${selected.dbId} • ${selectedCount} issue(s)</p>`
                : `<p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Cliquez sur une pièce dans le viewer 3D pour y attacher une issue.</p>`
            }
          </div>
          <button type="button" data-action="toggle-new-form" ${selected ? '' : 'disabled'} class="shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors ${
            selected
              ? 'bg-brand-500 hover:bg-brand-600 text-white cursor-pointer'
              : 'bg-slate-200 dark:bg-slate-700 text-slate-400 cursor-not-allowed'
          }">
            ${ext.showCreateForm ? 'Annuler' : '+ Nouvelle Issue'}
          </button>
        </div>

        ${
          ext.showCreateForm && selected
            ? `
          <form data-create-form class="flex flex-col gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
            <input type="text" name="title" required maxlength="140" placeholder="Titre de l'issue (ex: Collision gaine / poutre)..."
              class="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none focus:border-brand-500" />
            <textarea name="description" rows="2" placeholder="Description détaillée (optionnel)..."
              class="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none focus:border-brand-500 resize-y"></textarea>
            <div class="grid grid-cols-2 gap-2">
              <select name="status" class="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs outline-none focus:border-brand-500">
                <option value="open">Status: Open</option>
                <option value="progress">Status: Progress</option>
                <option value="close">Status: Close</option>
              </select>
              <input type="text" name="author" value="${escapeHtml(ext.lastAuthor)}" placeholder="Auteur..."
                class="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none focus:border-brand-500" />
            </div>
            <button type="submit" class="w-full py-1.5 rounded-lg bg-brand-500 hover:bg-brand-600 text-white font-semibold text-xs transition-colors cursor-pointer">
              Enregistrer l'issue sur #${selected.dbId}
            </button>
          </form>
        `
            : ''
        }
      </div>

      <!-- Status Filters & Selected Part Toggle -->
      <div class="flex flex-wrap items-center gap-1.5">
        ${['all', 'open', 'progress', 'close']
          .map((statusKey) => {
            const active = ext.statusFilter === statusKey;
            const label =
              statusKey === 'all' ? 'Toutes' : STATUS_META[statusKey]?.label || statusKey;
            const count = counts[statusKey] ?? 0;
            return `
              <button type="button" data-filter-status="${statusKey}" class="px-2 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                active
                  ? 'bg-brand-500 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }">
                ${label} <span class="opacity-80">(${count})</span>
              </button>
            `;
          })
          .join('')}
        ${
          selected
            ? `<button type="button" data-action="toggle-part-filter" class="ml-auto px-2 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                ext.onlySelectedPart
                  ? 'border-brand-500 bg-brand-500/15 text-brand-600 dark:text-brand-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }">
                Pièce #${selected.dbId} uniquement
              </button>`
            : ''
        }
      </div>

      <!-- Issue Cards -->
      <div class="flex flex-col gap-2">
        ${
          ext.loading
            ? `<div class="py-8 text-center text-slate-500 dark:text-slate-400">Chargement des issues...</div>`
            : !ext.getModelUrn()
              ? `<div class="py-8 text-center text-slate-500 dark:text-slate-400">Aucun URN de modèle actif.</div>`
              : filtered.length === 0
                ? `<div class="py-8 px-4 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                     Aucune issue trouvée pour ce filtre. Sélectionnez une pièce 3D et cliquez sur <strong>+ Nouvelle Issue</strong>.
                   </div>`
                : filtered.map((issue) => this._renderIssueCard(issue)).join('')
        }
      </div>
    `;

    this._bindListEvents();
  }

  _renderIssueCard(issue) {
    const meta = STATUS_META[issue.status] || STATUS_META.open;
    return `
      <div data-issue-card="${issue.id}" class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/90 hover:border-brand-500/50 p-2.5 transition-colors flex flex-col gap-1.5">
        <div class="flex items-start justify-between gap-2">
          <button type="button" data-open-issue="${issue.id}" class="text-left flex-1 min-w-0 cursor-pointer">
            <div class="flex items-center gap-1.5">
              <span class="font-mono text-[10px] text-slate-400">#${issue.id}</span>
              <span class="font-semibold text-slate-900 dark:text-slate-100 truncate">${escapeHtml(issue.title)}</span>
            </div>
            <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
              ${escapeHtml(issue.partName || `Part #${issue.dbId}`)} <span class="font-mono">(#${issue.dbId})</span>
            </p>
          </button>
          <select data-quick-status="${issue.id}" aria-label="Status de l'issue ${issue.id}"
            class="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold outline-none cursor-pointer ${meta.badgeClass}">
            <option value="open" ${issue.status === 'open' ? 'selected' : ''}>Open</option>
            <option value="progress" ${issue.status === 'progress' ? 'selected' : ''}>Progress</option>
            <option value="close" ${issue.status === 'close' ? 'selected' : ''}>Close</option>
          </select>
        </div>
        <div class="flex items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-100 dark:border-slate-800/80">
          <span>${escapeHtml(issue.author)} • ${formatDate(issue.updatedAt)}</span>
          <button type="button" data-open-issue="${issue.id}" class="font-medium text-brand-600 dark:text-brand-400 hover:underline cursor-pointer">
            💬 ${issue.commentCount || 0} commentaire(s)
          </button>
        </div>
      </div>
    `;
  }

  _renderDetailView(issue) {
    const meta = STATUS_META[issue.status] || STATUS_META.open;
    const comments = Array.isArray(issue.comments) ? issue.comments : [];

    this.root.innerHTML = `
      <div class="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
        <button type="button" data-action="back-list" class="px-2 py-1 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer">
          ← Retour
        </button>
        <span class="font-mono text-[11px] text-slate-500 dark:text-slate-400">Issue #${issue.id} • dbId #${issue.dbId}</span>
        <button type="button" data-delete-issue="${issue.id}" class="px-2 py-1 rounded-lg text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer">
          Supprimer
        </button>
      </div>

      <div class="flex flex-col gap-2">
        <div class="flex items-start justify-between gap-2">
          <h3 class="text-sm font-semibold text-slate-900 dark:text-white leading-snug">${escapeHtml(issue.title)}</h3>
          <span class="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold ${meta.badgeClass}">
            ${meta.label}
          </span>
        </div>
        <p class="text-[11px] text-slate-500 dark:text-slate-400">
          Pièce : <strong class="text-slate-700 dark:text-slate-200">${escapeHtml(issue.partName || `Part #${issue.dbId}`)}</strong>
          • Par ${escapeHtml(issue.author)} • ${formatDate(issue.createdAt)}
        </p>
        ${
          issue.description
            ? `<div class="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800 p-2.5 text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap">${escapeHtml(issue.description)}</div>`
            : ''
        }
      </div>

      <!-- Status Switcher -->
      <div class="flex flex-col gap-1.5">
        <span class="text-[10px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">Changer le statut</span>
        <div class="grid grid-cols-3 gap-1.5">
          ${['open', 'progress', 'close']
            .map((statusKey) => {
              const active = issue.status === statusKey;
              const info = STATUS_META[statusKey];
              return `
                <button type="button" data-detail-status="${statusKey}" class="py-1.5 px-2 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                  active
                    ? info.badgeClass
                    : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }">
                  ${info.label}
                </button>
              `;
            })
            .join('')}
        </div>
      </div>

      <!-- Viewer Focus Actions -->
      <div class="grid grid-cols-3 gap-1.5">
        <button type="button" data-action="focus-part" class="py-1.5 px-2 rounded-lg text-[11px] font-medium bg-brand-500/10 text-brand-600 dark:text-brand-400 hover:bg-brand-500/20 transition-colors cursor-pointer">
          Localiser
        </button>
        <button type="button" data-action="isolate-part" class="py-1.5 px-2 rounded-lg text-[11px] font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer">
          Isoler
        </button>
        <button type="button" data-action="show-all" class="py-1.5 px-2 rounded-lg text-[11px] font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer">
          Tout voir
        </button>
      </div>

      <!-- Comments Thread -->
      <div class="flex flex-col gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
        <div class="flex items-center justify-between">
          <span class="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
            Commentaires (${comments.length})
          </span>
        </div>

        <div class="flex flex-col gap-2">
          ${
            comments.length === 0
              ? `<p class="text-[11px] text-slate-500 dark:text-slate-400 italic">Aucun commentaire pour le moment.</p>`
              : comments
                  .map(
                    (c) => `
                  <div class="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 p-2 flex flex-col gap-1">
                    <div class="flex items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400">
                      <span class="font-semibold text-slate-700 dark:text-slate-200">${escapeHtml(c.author)}</span>
                      <div class="flex items-center gap-2">
                        <span>${formatDate(c.createdAt)}</span>
                        <button type="button" data-delete-comment="${c.id}" title="Supprimer le commentaire" class="text-slate-400 hover:text-rose-500 cursor-pointer">✕</button>
                      </div>
                    </div>
                    <p class="text-xs text-slate-800 dark:text-slate-100 whitespace-pre-wrap">${escapeHtml(c.body)}</p>
                  </div>
                `
                  )
                  .join('')
          }
        </div>

        <form data-comment-form class="flex flex-col gap-2 pt-1">
          <textarea name="body" required rows="2" placeholder="Ajouter un commentaire..."
            class="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none focus:border-brand-500 resize-y"></textarea>
          <div class="flex items-center gap-2">
            <input type="text" name="author" value="${escapeHtml(this.extension.lastAuthor)}" placeholder="Auteur..."
              class="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none focus:border-brand-500" />
            <button type="submit" class="px-3 py-1.5 rounded-lg bg-brand-500 hover:bg-brand-600 text-white font-semibold text-xs transition-colors cursor-pointer">
              Commenter
            </button>
          </div>
        </form>
      </div>
    `;

    this._bindDetailEvents(issue);
  }

  _bindListEvents() {
    const ext = this.extension;
    this.root.querySelector('[data-action="toggle-pins"]')?.addEventListener('click', () => {
      ext.showPins = !ext.showPins;
      ext.updatePinsOverlay();
      this.render();
    });
    this.root.querySelector('[data-action="refresh"]')?.addEventListener('click', () => {
      ext.loadIssues();
    });
    this.root.querySelector('[data-action="toggle-new-form"]')?.addEventListener('click', () => {
      ext.showCreateForm = !ext.showCreateForm;
      this.render();
    });
    this.root.querySelector('[data-action="toggle-part-filter"]')?.addEventListener('click', () => {
      ext.onlySelectedPart = !ext.onlySelectedPart;
      this.render();
    });

    for (const btn of this.root.querySelectorAll('[data-filter-status]')) {
      btn.addEventListener('click', () => {
        ext.statusFilter = btn.dataset.filterStatus;
        this.render();
      });
    }

    for (const btn of this.root.querySelectorAll('[data-open-issue]')) {
      btn.addEventListener('click', () => {
        ext.openIssueDetail(Number(btn.dataset.openIssue));
      });
    }

    for (const sel of this.root.querySelectorAll('[data-quick-status]')) {
      sel.addEventListener('change', () => {
        ext.changeIssueStatus(Number(sel.dataset.quickStatus), sel.value);
      });
    }

    const createForm = this.root.querySelector('[data-create-form]');
    createForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const formData = new FormData(createForm);
      await ext.createIssueFromForm({
        title: formData.get('title'),
        description: formData.get('description'),
        status: formData.get('status'),
        author: formData.get('author'),
      });
    });
  }

  _bindDetailEvents(issue) {
    const ext = this.extension;
    this.root.querySelector('[data-action="back-list"]')?.addEventListener('click', () => {
      ext.activeIssueDetail = null;
      this.render();
    });
    this.root.querySelector('[data-delete-issue]')?.addEventListener('click', () => {
      ext.removeIssue(issue.id);
    });
    for (const btn of this.root.querySelectorAll('[data-detail-status]')) {
      btn.addEventListener('click', () => {
        ext.changeIssueStatus(issue.id, btn.dataset.detailStatus);
      });
    }
    this.root.querySelector('[data-action="focus-part"]')?.addEventListener('click', () => {
      ext.focusIssuePart(issue);
    });
    this.root.querySelector('[data-action="isolate-part"]')?.addEventListener('click', () => {
      this.viewer.isolate([issue.dbId]);
      this.viewer.fitToView([issue.dbId]);
    });
    this.root.querySelector('[data-action="show-all"]')?.addEventListener('click', () => {
      this.viewer.isolate([]);
      this.viewer.fitToView();
    });

    for (const btn of this.root.querySelectorAll('[data-delete-comment]')) {
      btn.addEventListener('click', () => {
        ext.removeComment(issue.id, Number(btn.dataset.deleteComment));
      });
    }

    const commentForm = this.root.querySelector('[data-comment-form]');
    commentForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const formData = new FormData(commentForm);
      await ext.submitComment(issue.id, {
        body: formData.get('body'),
        author: formData.get('author'),
      });
    });
  }
}

export class IssuesExtension extends window.Autodesk.Viewing.Extension {
  constructor(viewer, options) {
    super(viewer, options);
    this._group = null;
    this._button = null;
    this._panel = null;
    this._pinsLayer = null;
    this._resizeObserver = null;

    this.issues = [];
    this.counts = { all: 0, open: 0, progress: 0, close: 0 };
    this.selectedPart = null;
    this.statusFilter = 'all';
    this.onlySelectedPart = false;
    this.showCreateForm = false;
    this.showPins = true;
    this.loading = false;
    this.activeIssueDetail = null;
    this.lastAuthor = localStorage.getItem('aps_issue_author') || '';

    this._onSelectionChanged = () => this._handleSelectionChanged();
    this._onCameraChanged = () => this._projectPins();
    this._onModelReady = () => this.loadIssues();
  }

  getModelUrn() {
    const raw =
      this.viewer._classicModelMeta?.urn ||
      this.viewer.model?.getDocumentNode()?.getDocument()?.myData?.urn ||
      '';
    return String(raw || '').trim().replace(/^urn:/i, '');
  }

  load() {
    this._panel = new IssuesDockingPanel(
      this.viewer,
      this,
      `classic-issues-panel-${Math.random().toString(36).slice(2, 7)}`,
      '3D Part Issues'
    );

    this._pinsLayer = document.createElement('div');
    this._pinsLayer.className =
      'classic-issue-pins-layer pointer-events-none absolute inset-0 overflow-hidden z-[5]';
    this.viewer.container.appendChild(this._pinsLayer);

    this._resizeObserver = new ResizeObserver(() => this._projectPins());
    this._resizeObserver.observe(this.viewer.container);

    const V = window.Autodesk.Viewing;
    this.viewer.addEventListener(V.SELECTION_CHANGED_EVENT, this._onSelectionChanged);
    this.viewer.addEventListener(V.CAMERA_CHANGE_EVENT, this._onCameraChanged);
    this.viewer.addEventListener(V.OBJECT_TREE_CREATED_EVENT, this._onModelReady);
    this.viewer.addEventListener(V.GEOMETRY_LOADED_EVENT, this._onModelReady);

    if (this.viewer.model) {
      this.loadIssues();
    }
    return true;
  }

  unload() {
    const V = window.Autodesk.Viewing;
    this.viewer.removeEventListener(V.SELECTION_CHANGED_EVENT, this._onSelectionChanged);
    this.viewer.removeEventListener(V.CAMERA_CHANGE_EVENT, this._onCameraChanged);
    this.viewer.removeEventListener(V.OBJECT_TREE_CREATED_EVENT, this._onModelReady);
    this.viewer.removeEventListener(V.GEOMETRY_LOADED_EVENT, this._onModelReady);

    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this._pinsLayer) {
      this._pinsLayer.remove();
      this._pinsLayer = null;
    }
    if (this._panel) {
      this._panel.setVisible(false);
      this._panel.uninitialize();
      this._panel = null;
    }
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

    this._button = new window.Autodesk.Viewing.UI.Button('classicIssuesBtn');
    this._button.setToolTip('3D Part Issues (SQLite)');
    this._button.icon.classList.add('aps-ext-icon');
    this._button.icon.innerHTML = ISSUES_ICON;
    this._button.onClick = () => this.togglePanel();
    this._group.addControl(this._button);
  }

  togglePanel(forceState) {
    if (!this._panel) return;
    const next = typeof forceState === 'boolean' ? forceState : !this._panel.isVisible();
    this._panel.setVisible(next);
    if (this._button) {
      const { ACTIVE, INACTIVE } = window.Autodesk.Viewing.UI.Button.State;
      this._button.setState(next ? ACTIVE : INACTIVE);
    }
    if (next) {
      this.loadIssues();
    }
  }

  getFilteredIssues() {
    return this.issues.filter((issue) => {
      if (this.statusFilter !== 'all' && issue.status !== this.statusFilter) return false;
      if (this.onlySelectedPart && this.selectedPart && issue.dbId !== this.selectedPart.dbId) {
        return false;
      }
      return true;
    });
  }

  _handleSelectionChanged() {
    const selection = this.viewer.getSelection() || [];
    if (!selection.length) {
      this.selectedPart = null;
      this.showCreateForm = false;
      this.onlySelectedPart = false;
      this._panel?.render();
      return;
    }

    const dbId = selection[0];
    this.selectedPart = {
      dbId,
      partName: getNodeName(this.viewer, dbId),
      position: computePartCenter(this.viewer, dbId),
    };
    this._panel?.render();
  }

  async loadIssues() {
    const urn = this.getModelUrn();
    if (!urn) {
      this.issues = [];
      this.counts = { all: 0, open: 0, progress: 0, close: 0 };
      this.updatePinsOverlay();
      this._panel?.render();
      return;
    }

    this.loading = true;
    this._panel?.render();
    try {
      const res = await api.listIssues(urn);
      this.issues = res.issues || [];
      this.counts = res.counts || { all: 0, open: 0, progress: 0, close: 0 };
      if (this.activeIssueDetail) {
        const stillExists = this.issues.some((i) => i.id === this.activeIssueDetail.id);
        if (!stillExists) this.activeIssueDetail = null;
      }
    } catch (err) {
      notify.error('Issues SQLite', err.message);
    } finally {
      this.loading = false;
      this.updatePinsOverlay();
      this._panel?.render();
    }
  }

  async createIssueFromForm({ title, description, status, author }) {
    const urn = this.getModelUrn();
    if (!urn || !this.selectedPart) return;

    const cleanAuthor = String(author || '').trim();
    if (cleanAuthor) {
      this.lastAuthor = cleanAuthor;
      localStorage.setItem('aps_issue_author', cleanAuthor);
    }

    let cameraState = null;
    try {
      cameraState = this.viewer.getState({ viewport: true })?.viewport || null;
    } catch {
      cameraState = null;
    }

    try {
      const created = await api.createIssue({
        urn,
        dbId: this.selectedPart.dbId,
        partName: this.selectedPart.partName,
        title,
        description,
        status,
        author: cleanAuthor || undefined,
        position: this.selectedPart.position || computePartCenter(this.viewer, this.selectedPart.dbId),
        cameraState,
      });

      this.showCreateForm = false;
      this.activeIssueDetail = created;
      notify.success('Issue créée', `Issue #${created.id} attachée à "${created.partName}".`);
      await this.loadIssues();
    } catch (err) {
      notify.error('Création impossible', err.message);
    }
  }

  async openIssueDetail(id) {
    try {
      const detail = await api.getIssue(id);
      this.activeIssueDetail = detail;
      this._panel?.render();
    } catch (err) {
      notify.error('Issue introuvable', err.message);
    }
  }

  async changeIssueStatus(id, nextStatus) {
    try {
      const updated = await api.updateIssue(id, { status: nextStatus });
      if (this.activeIssueDetail?.id === id) {
        this.activeIssueDetail = updated;
      }
      await this.loadIssues();
      notify.info('Statut mis à jour', `Issue #${id} → ${STATUS_META[nextStatus]?.label || nextStatus}`);
    } catch (err) {
      notify.error('Mise à jour échouée', err.message);
    }
  }

  async removeIssue(id) {
    try {
      await api.deleteIssue(id);
      if (this.activeIssueDetail?.id === id) {
        this.activeIssueDetail = null;
      }
      notify.success('Issue supprimée', `L'issue #${id} et ses commentaires ont été supprimés.`);
      await this.loadIssues();
    } catch (err) {
      notify.error('Suppression impossible', err.message);
    }
  }

  async submitComment(issueId, { body, author }) {
    const cleanAuthor = String(author || '').trim();
    if (cleanAuthor) {
      this.lastAuthor = cleanAuthor;
      localStorage.setItem('aps_issue_author', cleanAuthor);
    }

    try {
      await api.addIssueComment(issueId, {
        body,
        author: cleanAuthor || undefined,
      });
      this.activeIssueDetail = await api.getIssue(issueId);
      await this.loadIssues();
    } catch (err) {
      notify.error('Commentaire impossible', err.message);
    }
  }

  async removeComment(issueId, commentId) {
    try {
      await api.deleteIssueComment(issueId, commentId);
      this.activeIssueDetail = await api.getIssue(issueId);
      await this.loadIssues();
    } catch (err) {
      notify.error('Suppression impossible', err.message);
    }
  }

  focusIssuePart(issue) {
    if (!issue) return;
    this.viewer.select([issue.dbId]);
    if (issue.cameraState) {
      try {
        this.viewer.restoreState({ viewport: issue.cameraState }, null, false);
        return;
      } catch {
        // Fallback to fitToView below
      }
    }
    this.viewer.fitToView([issue.dbId]);
  }

  updatePinsOverlay() {
    if (!this._pinsLayer) return;
    this._pinsLayer.innerHTML = '';
    if (!this.showPins || !this.issues.length) return;

    // Group issues by dbId so parts with multiple issues show a single crisp pin with count
    const grouped = new Map();
    for (const issue of this.issues) {
      if (!grouped.has(issue.dbId)) {
        grouped.set(issue.dbId, []);
      }
      grouped.get(issue.dbId).push(issue);
    }

    for (const [dbId, partIssues] of grouped.entries()) {
      const topIssue = [...partIssues].sort(
        (a, b) =>
          (STATUS_META[b.status]?.priority || 0) - (STATUS_META[a.status]?.priority || 0) ||
          b.updatedAt - a.updatedAt
      )[0];
      const pos = topIssue.position || computePartCenter(this.viewer, dbId);
      if (!pos) continue;

      const meta = STATUS_META[topIssue.status] || STATUS_META.open;
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = `classic-issue-pin pointer-events-auto absolute hidden items-center justify-center min-w-[24px] h-6 px-1.5 rounded-full border-2 text-[11px] font-bold shadow-lg cursor-pointer ${meta.pinClass}`;
      pin.dataset.x = String(pos.x);
      pin.dataset.y = String(pos.y);
      pin.dataset.z = String(pos.z);
      pin.title = `${topIssue.partName || `Part #${dbId}`} (${partIssues.length} issue${partIssues.length > 1 ? 's' : ''})`;
      pin.textContent = String(partIssues.length);

      pin.addEventListener('click', (e) => {
        e.stopPropagation();
        this.viewer.select([dbId]);
        this.selectedPart = {
          dbId,
          partName: getNodeName(this.viewer, dbId),
          position: pos,
        };
        if (partIssues.length === 1) {
          this.onlySelectedPart = false;
          this.openIssueDetail(partIssues[0].id);
        } else {
          this.activeIssueDetail = null;
          this.onlySelectedPart = true;
        }
        this.togglePanel(true);
      });

      this._pinsLayer.appendChild(pin);
    }

    this._projectPins();
  }

  _projectPins() {
    if (!this._pinsLayer || !this.showPins) return;
    const THREE = window.THREE;
    const camera = this.viewer?.getCamera?.();
    if (!THREE || !camera || !this.viewer.container) return;

    const width = this.viewer.container.clientWidth;
    const height = this.viewer.container.clientHeight;
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const worldVec = new THREE.Vector3();

    for (const pin of this._pinsLayer.children) {
      worldVec.set(Number(pin.dataset.x), Number(pin.dataset.y), Number(pin.dataset.z));
      const inFront = worldVec.clone().sub(camera.position).dot(forward) > 0;
      if (!inFront) {
        pin.classList.add('hidden');
        pin.classList.remove('flex');
        continue;
      }

      const pt = this.viewer.worldToClient(worldVec);
      if (!pt || pt.x < -20 || pt.x > width + 20 || pt.y < -20 || pt.y > height + 20) {
        pin.classList.add('hidden');
        pin.classList.remove('flex');
        continue;
      }

      pin.style.left = `${Math.round(pt.x)}px`;
      pin.style.top = `${Math.round(pt.y)}px`;
      pin.classList.remove('hidden');
      pin.classList.add('flex');
    }
  }
}
