const PALETTE = [
  '#0696d7', '#38bdf8', '#10b981', '#f59e0b', '#f43f5e',
  '#8b5cf6', '#ec4899', '#14b8a6', '#84cc16', '#f97316',
  '#6366f1', '#06b6d4',
];

const CHART_ICON = `<svg viewBox="0 0 24 24"><path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/></svg>`;

class SummaryChartPanel extends window.Autodesk.Viewing.UI.DockingPanel {
  constructor(viewer, id, title) {
    super(viewer.container, id, title);
    this.viewer = viewer;
    this.container.style.width = '360px';
    this.container.style.height = '440px';
    this.container.style.top = '64px';
    this.container.style.right = '16px';
    this.container.style.resize = 'both';
    this.chart = null;
    this.chartType = 'doughnut';
    this.currentOccurrences = new Map();

    this.createScrollContainer({ left: false, heightAdjustment: 45, marginTop: 0 });
    this._buildBody();
  }

  _buildBody() {
    const wrapper = document.createElement('div');
    wrapper.className = 'p-3 flex flex-col gap-3 h-full bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100';

    wrapper.innerHTML = `
      <div class="flex items-center gap-2">
        <select data-chart-prop class="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium outline-none focus:border-brand-500">
          <option value="Category">Category</option>
          <option value="Material">Material</option>
          <option value="Level">Level</option>
          <option value="Type Name">Type Name</option>
          <option value="Family">Family</option>
          <option value="Layer">Layer</option>
        </select>
        <button type="button" data-chart-type class="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer">
          Bar
        </button>
        <button type="button" data-chart-reset class="px-2.5 py-1.5 rounded-lg text-xs font-medium text-brand-600 dark:text-brand-400 bg-brand-50 dark:bg-brand-950/60 hover:bg-brand-100 dark:hover:bg-brand-900/60 transition-colors cursor-pointer">
          Show All
        </button>
      </div>
      <div class="relative flex-1 min-h-[240px]">
        <canvas data-chart-canvas></canvas>
      </div>
      <p data-chart-empty class="hidden text-center text-xs text-slate-500 dark:text-slate-400 py-8">
        No matching properties found for this attribute.
      </p>
      <p class="text-[11px] text-slate-500 dark:text-slate-400 text-center">
        Click any slice or bar to isolate & zoom to matching elements.
      </p>
    `;

    this.scrollContainer.appendChild(wrapper);
    this.propSelect = wrapper.querySelector('[data-chart-prop]');
    this.typeBtn = wrapper.querySelector('[data-chart-type]');
    this.resetBtn = wrapper.querySelector('[data-chart-reset]');
    this.canvas = wrapper.querySelector('[data-chart-canvas]');
    this.emptyEl = wrapper.querySelector('[data-chart-empty]');

    this.propSelect.addEventListener('change', () => this.refreshData());
    this.typeBtn.addEventListener('click', () => {
      this.chartType = this.chartType === 'doughnut' ? 'bar' : 'doughnut';
      this.typeBtn.textContent = this.chartType === 'doughnut' ? 'Bar' : 'Doughnut';
      this._renderChart();
    });
    this.resetBtn.addEventListener('click', () => {
      this.viewer.isolate([]);
      this.viewer.fitToView();
    });
  }

  async refreshData() {
    if (!this.viewer?.model) return;
    const propName = this.propSelect.value;
    const dbids = this._getLeafIds(this.viewer.model);
    if (!dbids.length) return;

    this.currentOccurrences = await this._computeHistogram(this.viewer.model, dbids, propName);
    this._renderChart();
  }

  _renderChart() {
    if (this.chart) {
      this.chart.destroy();
      this.chart = null;
    }

    const entries = Array.from(this.currentOccurrences.entries())
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, 14);

    if (!entries.length) {
      this.canvas.classList.add('hidden');
      this.emptyEl.classList.remove('hidden');
      return;
    }

    this.canvas.classList.remove('hidden');
    this.emptyEl.classList.add('hidden');

    const labels = entries.map(([k]) => k);
    const counts = entries.map(([, ids]) => ids.length);
    const colors = entries.map((_, i) => PALETTE[i % PALETTE.length]);
    const ChartCtor = window.Chart;
    if (!ChartCtor) return;

    this.chart = new ChartCtor(this.canvas.getContext('2d'), {
      type: this.chartType,
      data: {
        labels,
        datasets: [
          {
            label: 'Elements',
            data: counts,
            backgroundColor: colors.map((c) => `${c}cc`),
            borderColor: colors,
            borderWidth: 1.5,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            display: this.chartType === 'doughnut',
            position: 'bottom',
            labels: {
              boxWidth: 10,
              font: { size: 11 },
              color: document.documentElement.classList.contains('dark') ? '#cbd5e1' : '#334155',
            },
          },
        },
        onClick: (_evt, elements) => {
          if (!elements.length) return;
          const label = labels[elements[0].index];
          const dbids = this.currentOccurrences.get(label);
          if (dbids?.length) {
            this.viewer.isolate(dbids);
            this.viewer.fitToView(dbids);
          }
        },
      },
    });
  }

  _computeHistogram(model, dbids, propertyName) {
    return new Promise((resolve, reject) => {
      model.getBulkProperties2(
        dbids,
        { propFilter: [propertyName] },
        (items) => {
          const map = new Map();
          for (const item of items) {
            const prop = item.properties?.[0];
            if (!prop) continue;
            const key = String(prop.displayValue || 'Unspecified').trim() || 'Unspecified';
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(item.dbId);
          }
          resolve(map);
        },
        reject
      );
    });
  }

  _getLeafIds(model) {
    const tree = model.getInstanceTree();
    if (!tree) return [];
    const ids = [];
    tree.enumNodeChildren(
      tree.getRootId(),
      (dbId) => {
        if (tree.getChildCount(dbId) === 0) ids.push(dbId);
      },
      true
    );
    return ids;
  }

  uninitialize() {
    if (this.chart) {
      this.chart.destroy();
      this.chart = null;
    }
    super.uninitialize();
  }
}

export class SummaryChartExtension extends window.Autodesk.Viewing.Extension {
  constructor(viewer, options) {
    super(viewer, options);
    this._group = null;
    this._button = null;
    this._panel = null;
  }

  load() {
    this._panel = new SummaryChartPanel(this.viewer, 'classic-summary-chart-panel', 'Model Summary Analytics');
    return true;
  }

  unload() {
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

    this._button = new window.Autodesk.Viewing.UI.Button('classicSummaryChartBtn');
    this._button.setToolTip('Model Summary Chart');
    this._button.icon.classList.add('aps-ext-icon');
    this._button.icon.innerHTML = CHART_ICON;
    this._button.onClick = async () => {
      const next = !this._panel.isVisible();
      this._panel.setVisible(next);
      this._button.setState(
        next ? window.Autodesk.Viewing.UI.Button.State.ACTIVE : window.Autodesk.Viewing.UI.Button.State.INACTIVE
      );
      if (next) {
        await this._panel.refreshData();
      }
    };
    this._group.addControl(this._button);
  }
}
