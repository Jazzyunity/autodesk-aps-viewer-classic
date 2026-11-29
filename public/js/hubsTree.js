import { api } from './api.js';
import { notify } from './notifications.js';

function escapeHtml(value) {
  const d = document.createElement('div');
  d.textContent = String(value ?? '');
  return d.innerHTML;
}

function getNodeIcon(type) {
  switch (type) {
    case 'hub':
      return `<svg class="w-4 h-4 text-brand-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 21h18"/><path d="M5 21V7l8-4v18"/><path d="M19 21V11l-6-4"/><path d="M9 9v.01"/><path d="M9 12v.01"/><path d="M9 15v.01"/><path d="M9 18v.01"/></svg>`;
    case 'project':
      return `<svg class="w-4 h-4 text-indigo-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/></svg>`;
    case 'folder':
      return `<svg class="w-4 h-4 text-amber-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>`;
    case 'item':
      return `<svg class="w-4 h-4 text-sky-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>`;
    case 'version':
      return `<svg class="w-4 h-4 text-emerald-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`;
    default:
      return '';
  }
}

export class HubsTreeController {
  constructor(containerEl, { onOpenModel }) {
    this.container = containerEl;
    this.onOpenModel = onOpenModel;
  }

  async loadRoot() {
    this.container.innerHTML = `
      <div class="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 py-6 justify-center">
        <span class="w-4 h-4 rounded-full border-2 border-brand-500 border-t-transparent animate-spin"></span>
        Loading Autodesk Hubs...
      </div>
    `;

    try {
      const hubs = await api.getHubs();
      if (!hubs.length) {
        this.container.innerHTML = `<p class="text-xs text-slate-500 dark:text-slate-400 text-center py-6">No accessible Autodesk hubs found.</p>`;
        return;
      }
      this.container.innerHTML = '';
      this._renderNodes(this.container, hubs, {});
    } catch (err) {
      this.container.innerHTML = `
        <div class="p-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs text-rose-600 dark:text-rose-300">
          ${escapeHtml(err.message)}
        </div>
      `;
    }
  }

  async _fetchChildren(node, ctx) {
    switch (node.type) {
      case 'hub':
        return {
          items: await api.getProjects(node.id),
          ctx: { hubId: node.id },
        };
      case 'project':
        return {
          items: await api.getTopFolders(ctx.hubId || node.hubId, node.id),
          ctx: { ...ctx, projectId: node.id },
        };
      case 'folder':
        return {
          items: await api.getFolderContents(ctx.projectId || node.projectId, node.id),
          ctx: { ...ctx, projectId: ctx.projectId || node.projectId },
        };
      case 'item':
        return {
          items: await api.getItemVersions(ctx.projectId || node.projectId, node.id),
          ctx: { ...ctx, projectId: ctx.projectId || node.projectId },
        };
      default:
        return { items: [], ctx };
    }
  }

  _renderNodes(parentEl, nodes, ctx) {
    const list = document.createElement('div');
    list.className = 'flex flex-col gap-0.5';

    for (const node of nodes) {
      if (node.type === 'version') {
        const row = document.createElement('div');
        row.className =
          'group flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors';
        row.innerHTML = `
          <button type="button" data-open-primary class="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer ${
            node.hasViewable ? 'text-slate-700 dark:text-slate-200' : 'text-slate-400 line-through cursor-not-allowed'
          }" ${node.hasViewable ? '' : 'disabled'}>
            ${getNodeIcon('version')}
            <span class="truncate font-medium">${escapeHtml(node.name)}</span>
          </button>
          ${
            node.hasViewable
              ? `<div class="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button type="button" data-open-split title="Open in Split View"
                    class="p-1 rounded hover:bg-brand-500/15 text-brand-600 dark:text-brand-400 cursor-pointer">
                    <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/></svg>
                  </button>
                </div>`
              : `<span class="text-[10px] text-slate-400">No viewable</span>`
          }
        `;

        if (node.hasViewable) {
          row.querySelector('[data-open-primary]')?.addEventListener('click', () => {
            this.onOpenModel({ urn: node.urn, name: node.displayName || node.name, slot: 0, source: 'user' });
          });
          row.querySelector('[data-open-split]')?.addEventListener('click', () => {
            this.onOpenModel({ urn: node.urn, name: node.displayName || node.name, slot: 1, source: 'user' });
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
        ${getNodeIcon(node.type)}
        <span class="truncate">${escapeHtml(node.name)}</span>
      `;

      const childContainer = document.createElement('div');
      childContainer.className = 'hidden pl-4 ml-2 border-l border-slate-200 dark:border-slate-800 mt-0.5';

      let loaded = false;
      let expanded = false;

      trigger.addEventListener('click', async () => {
        expanded = !expanded;
        const chevron = trigger.querySelector('[data-chevron]');
        chevron?.classList.toggle('rotate-90', expanded);
        childContainer.classList.toggle('hidden', !expanded);

        if (expanded && !loaded) {
          loaded = true;
          childContainer.innerHTML = `<div class="py-1.5 px-2 text-[11px] text-slate-400">Loading...</div>`;
          try {
            const { items, ctx: nextCtx } = await this._fetchChildren(node, ctx);
            if (!items.length) {
              childContainer.innerHTML = `<div class="py-1.5 px-2 text-[11px] text-slate-400 italic">Empty</div>`;
            } else {
              childContainer.innerHTML = '';
              this._renderNodes(childContainer, items, nextCtx);
            }
          } catch (err) {
            loaded = false;
            childContainer.innerHTML = `<div class="py-1.5 px-2 text-[11px] text-rose-500">${escapeHtml(err.message)}</div>`;
            notify.error('Hubs Error', err.message);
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
