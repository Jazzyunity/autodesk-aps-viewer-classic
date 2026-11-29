import { api } from './api.js';
import { notify } from './notifications.js';

function escapeHtml(value) {
  const d = document.createElement('div');
  d.textContent = String(value ?? '');
  return d.innerHTML;
}

function formatBytes(bytes) {
  if (!bytes) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function getDriveIcon(node) {
  switch (node.type) {
    case 'drive-root':
      return `<svg class="w-4 h-4 text-brand-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>`;
    case 'shared-root':
      return `<svg class="w-4 h-4 text-indigo-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/></svg>`;
    case 'shared-drive':
      return `<svg class="w-4 h-4 text-emerald-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/></svg>`;
    case 'folder':
      return `<svg class="w-4 h-4 text-amber-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>`;
    default:
      if (node.isGoogleWorkspaceDoc) {
        return `<svg class="w-4 h-4 text-slate-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;
      }
      return `<svg class="w-4 h-4 text-sky-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>`;
  }
}

export class GoogleTreeController {
  constructor(containerEl, { onSelectDriveFile }) {
    this.container = containerEl;
    this.onSelectDriveFile = onSelectDriveFile;
  }

  async loadRoot(search = '') {
    this.container.innerHTML = `
      <div class="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 py-6 justify-center">
        <span class="w-4 h-4 rounded-full border-2 border-brand-500 border-t-transparent animate-spin"></span>
        ${search ? 'Searching Google Drive...' : 'Loading Google Drive...'}
      </div>
    `;

    try {
      const nodes = await api.getGoogleTree({ id: '#', search });
      if (!nodes.length) {
        this.container.innerHTML = `<p class="text-xs text-slate-500 dark:text-slate-400 text-center py-6">${
          search ? 'No files match your search.' : 'Google Drive is empty.'
        }</p>`;
        return;
      }
      this.container.innerHTML = '';
      this._renderNodes(this.container, nodes);
    } catch (err) {
      this.container.innerHTML = `
        <div class="p-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs text-rose-600 dark:text-rose-300">
          ${escapeHtml(err.message)}
        </div>
      `;
    }
  }

  _renderNodes(parentEl, nodes) {
    const list = document.createElement('div');
    list.className = 'flex flex-col gap-0.5';

    for (const node of nodes) {
      if (node.type === 'file') {
        const row = document.createElement('div');
        row.className =
          'group flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors';

        if (node.isGoogleWorkspaceDoc) {
          row.innerHTML = `
            <a href="${escapeHtml(node.webViewLink)}" target="_blank" rel="noopener noreferrer"
              class="flex items-center gap-2 min-w-0 flex-1 text-slate-500 dark:text-slate-400 hover:text-brand-500">
              ${getDriveIcon(node)}
              <span class="truncate">${escapeHtml(node.name)}</span>
            </a>
            <span class="text-[10px] text-slate-400 shrink-0">Doc</span>
          `;
        } else {
          const sizeLabel = formatBytes(node.size);
          row.innerHTML = `
            <button type="button" data-open-primary
              class="flex items-center gap-2 min-w-0 flex-1 text-left text-slate-700 dark:text-slate-200 cursor-pointer">
              ${getDriveIcon(node)}
              <span class="truncate font-medium">${escapeHtml(node.name)}</span>
            </button>
            <div class="flex items-center gap-1 shrink-0">
              ${sizeLabel ? `<span class="text-[10px] text-slate-400 group-hover:hidden">${sizeLabel}</span>` : ''}
              <button type="button" data-open-split title="Open in Split View"
                class="hidden group-hover:inline-flex p-1 rounded hover:bg-brand-500/15 text-brand-600 dark:text-brand-400 cursor-pointer">
                <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/></svg>
              </button>
            </div>
          `;

          row.querySelector('[data-open-primary]')?.addEventListener('click', () => {
            this.onSelectDriveFile(node, 0);
          });
          row.querySelector('[data-open-split]')?.addEventListener('click', () => {
            this.onSelectDriveFile(node, 1);
          });
        }

        list.appendChild(row);
        continue;
      }

      const wrapper = document.createElement('div');
      wrapper.className = 'flex flex-col';

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className =
        'flex items-center gap-2 w-full rounded-lg px-2 py-1.5 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors cursor-pointer';
      trigger.innerHTML = `
        <svg data-chevron class="w-3.5 h-3.5 text-slate-400 transition-transform duration-200 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6"/></svg>
        ${getDriveIcon(node)}
        <span class="truncate">${escapeHtml(node.name)}</span>
      `;

      const childContainer = document.createElement('div');
      childContainer.className = 'hidden pl-4 ml-2 border-l border-slate-200 dark:border-slate-800 mt-0.5';

      let loaded = false;
      let expanded = false;

      trigger.addEventListener('click', async () => {
        expanded = !expanded;
        trigger.querySelector('[data-chevron]')?.classList.toggle('rotate-90', expanded);
        childContainer.classList.toggle('hidden', !expanded);

        if (expanded && !loaded) {
          loaded = true;
          childContainer.innerHTML = `<div class="py-1.5 px-2 text-[11px] text-slate-400">Loading...</div>`;
          try {
            const items = await api.getGoogleTree({
              id: node.id,
              driveId: node.driveId || '',
            });
            if (!items.length) {
              childContainer.innerHTML = `<div class="py-1.5 px-2 text-[11px] text-slate-400 italic">Empty</div>`;
            } else {
              childContainer.innerHTML = '';
              this._renderNodes(childContainer, items);
            }
          } catch (err) {
            loaded = false;
            childContainer.innerHTML = `<div class="py-1.5 px-2 text-[11px] text-rose-500">${escapeHtml(err.message)}</div>`;
            notify.error('Google Drive Error', err.message);
          }
        }
      });

      wrapper.appendChild(trigger);
      wrapper.appendChild(childContainer);
      list.appendChild(wrapper);
    }

    parentEl.appendChild(list);
  }
}
