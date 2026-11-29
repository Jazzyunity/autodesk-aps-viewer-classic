const ICONS = {
  info: `<svg class="w-5 h-5 text-brand-500 dark:text-brand-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`,
  success: `<svg class="w-5 h-5 text-emerald-500 dark:text-emerald-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/></svg>`,
  warning: `<svg class="w-5 h-5 text-amber-500 dark:text-amber-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`,
  error: `<svg class="w-5 h-5 text-rose-500 dark:text-rose-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>`,
  progress: `<svg class="w-5 h-5 text-brand-500 dark:text-brand-400 shrink-0 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>`,
};

const BORDER_ACCENTS = {
  info: 'border-l-brand-500',
  success: 'border-l-emerald-500',
  warning: 'border-l-amber-500',
  error: 'border-l-rose-500',
  progress: 'border-l-brand-500',
};

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = String(text ?? '');
  return div.innerHTML;
}

class NotificationCenter {
  constructor() {
    this.container = null;
    this.globalBar = null;
    this.globalBarFill = null;
    this.activeProgressTasks = new Map();
  }

  ensureMounted() {
    if (!this.container) {
      let existing = document.getElementById('toastContainer');
      if (!existing) {
        existing = document.createElement('div');
        existing.id = 'toastContainer';
        document.body.appendChild(existing);
      }
      existing.className =
        'fixed top-16 right-4 z-[60] flex flex-col gap-2.5 w-96 max-w-[calc(100vw-2rem)] pointer-events-none';
      existing.setAttribute('aria-live', 'polite');
      existing.setAttribute('aria-relevant', 'additions text');
      this.container = existing;
    }

    if (!this.globalBar) {
      this.globalBar = document.getElementById('globalProgress');
      this.globalBarFill = document.getElementById('globalProgressFill');
    }
  }

  syncGlobalProgress() {
    this.ensureMounted();
    if (!this.globalBar || !this.globalBarFill) return;

    if (this.activeProgressTasks.size === 0) {
      this.globalBar.classList.add('opacity-0', 'pointer-events-none');
      this.globalBarFill.style.width = '0%';
      return;
    }

    let total = 0;
    for (const pct of this.activeProgressTasks.values()) {
      total += pct;
    }
    const avg = Math.min(100, Math.max(4, Math.round(total / this.activeProgressTasks.size)));
    this.globalBar.classList.remove('opacity-0', 'pointer-events-none');
    this.globalBarFill.style.width = `${avg}%`;
  }

  createToast({
    type = 'info',
    title = '',
    message = '',
    duration = 4500,
    showProgress = false,
    percent = 0,
    actionLabel = '',
    onAction = null,
  }) {
    this.ensureMounted();

    const toast = document.createElement('div');
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.className = [
      'pointer-events-auto relative overflow-hidden rounded-xl border border-slate-200/80 dark:border-slate-700/70',
      'border-l-4',
      BORDER_ACCENTS[type] || BORDER_ACCENTS.info,
      'bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-xl shadow-slate-900/10 dark:shadow-black/40',
      'p-3.5 text-slate-800 dark:text-slate-100 animate-toast-in',
    ].join(' ');

    const bodyHtml = `
      <div class="flex items-start gap-3">
        <div class="mt-0.5" data-toast-icon>${ICONS[type] || ICONS.info}</div>
        <div class="min-w-0 flex-1">
          ${title ? `<p class="text-sm font-semibold leading-5 text-slate-900 dark:text-white truncate" data-toast-title>${escapeHtml(title)}</p>` : ''}
          <p class="text-xs leading-4.5 text-slate-600 dark:text-slate-300 mt-0.5 break-words" data-toast-message>${escapeHtml(message)}</p>
          ${
            actionLabel
              ? `<div class="mt-2.5 flex items-center gap-2">
                  <button type="button" data-toast-action
                    class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-brand-500 hover:bg-brand-600 text-white shadow-sm transition-colors cursor-pointer">
                    ${escapeHtml(actionLabel)}
                  </button>
                </div>`
              : ''
          }
          ${
            showProgress
              ? `<div class="mt-2.5">
                  <div class="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    <span>Progress</span>
                    <span data-toast-pct>${Math.round(percent)}%</span>
                  </div>
                  <div class="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div data-toast-bar class="h-full rounded-full bg-gradient-to-r from-brand-500 to-brand-400 transition-all duration-300" style="width:${Math.max(2, percent)}%"></div>
                  </div>
                </div>`
              : ''
          }
        </div>
        <button type="button" data-toast-close aria-label="Dismiss notification"
          class="p-1 -m-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer">
          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M18 6 6 18"/><path d="m6 6 12 12"/>
          </svg>
        </button>
      </div>
    `;
    toast.innerHTML = bodyHtml;

    let timerId = null;
    let remaining = duration;
    let startTime = Date.now();
    let dismissed = false;

    const dismiss = () => {
      if (dismissed) return;
      dismissed = true;
      if (timerId) clearTimeout(timerId);
      toast.classList.remove('animate-toast-in');
      toast.classList.add('animate-toast-out');
      setTimeout(() => toast.remove(), 200);
    };

    toast.querySelector('[data-toast-close]')?.addEventListener('click', dismiss);
    toast.querySelector('[data-toast-action]')?.addEventListener('click', () => {
      dismiss();
      if (typeof onAction === 'function') onAction();
    });

    const scheduleDismiss = (ms) => {
      if (ms <= 0) return;
      if (timerId) clearTimeout(timerId);
      remaining = ms;
      startTime = Date.now();
      timerId = setTimeout(dismiss, ms);
    };

    if (duration > 0) {
      scheduleDismiss(duration);
      toast.addEventListener('mouseenter', () => {
        if (timerId) {
          clearTimeout(timerId);
          timerId = null;
          remaining = Math.max(800, remaining - (Date.now() - startTime));
        }
      });
      toast.addEventListener('mouseleave', () => {
        if (!dismissed && remaining > 0) {
          scheduleDismiss(remaining);
        }
      });
    }

    this.container.appendChild(toast);
    return { toast, dismiss, scheduleDismiss };
  }

  info(title, message = '', opts = {}) {
    return this.createToast({ type: 'info', title, message, duration: opts.duration ?? 4000 });
  }

  success(title, message = '', opts = {}) {
    return this.createToast({ type: 'success', title, message, duration: opts.duration ?? 4000 });
  }

  warning(title, message = '', opts = {}) {
    return this.createToast({ type: 'warning', title, message, duration: opts.duration ?? 5500 });
  }

  error(title, message = '', opts = {}) {
    return this.createToast({ type: 'error', title, message, duration: opts.duration ?? 7000 });
  }

  /**
   * Creates an interactive notification with a primary action button (e.g., refresh to SVF2).
   */
  action(title, message = '', { actionLabel = 'Refresh', onAction, type = 'success', duration = 0 } = {}) {
    return this.createToast({ type, title, message, duration, actionLabel, onAction });
  }

  /**
   * Creates a live-updatable progress toast linked to the top global progress bar.
   */
  progress(title, message = '', percent = 0) {
    const taskId = Symbol('progress-task');
    this.activeProgressTasks.set(taskId, percent);
    this.syncGlobalProgress();

    const { toast, dismiss, scheduleDismiss } = this.createToast({
      type: 'progress',
      title,
      message,
      duration: 0,
      showProgress: true,
      percent,
    });

    const iconEl = toast.querySelector('[data-toast-icon]');
    const msgEl = toast.querySelector('[data-toast-message]');
    const pctEl = toast.querySelector('[data-toast-pct]');
    const barEl = toast.querySelector('[data-toast-bar]');

    const finishTask = () => {
      this.activeProgressTasks.delete(taskId);
      this.syncGlobalProgress();
    };

    return {
      update: (nextPercent, nextMessage) => {
        const clamped = Math.min(100, Math.max(0, Math.round(nextPercent)));
        this.activeProgressTasks.set(taskId, clamped);
        this.syncGlobalProgress();
        if (pctEl) pctEl.textContent = `${clamped}%`;
        if (barEl) barEl.style.width = `${Math.max(2, clamped)}%`;
        if (nextMessage !== undefined && msgEl) msgEl.textContent = nextMessage;
      },
      succeed: (doneMessage = 'Completed') => {
        finishTask();
        toast.classList.remove('border-l-brand-500');
        toast.classList.add('border-l-emerald-500');
        if (iconEl) iconEl.innerHTML = ICONS.success;
        if (msgEl) msgEl.textContent = doneMessage;
        if (pctEl) pctEl.textContent = '100%';
        if (barEl) {
          barEl.style.width = '100%';
          barEl.className = 'h-full rounded-full bg-emerald-500 transition-all duration-300';
        }
        scheduleDismiss(3800);
      },
      fail: (errMessage = 'Operation failed') => {
        finishTask();
        toast.classList.remove('border-l-brand-500');
        toast.classList.add('border-l-rose-500');
        if (iconEl) iconEl.innerHTML = ICONS.error;
        if (msgEl) msgEl.textContent = errMessage;
        if (barEl) {
          barEl.className = 'h-full rounded-full bg-rose-500 transition-all duration-300';
        }
        scheduleDismiss(6500);
      },
      dismiss: () => {
        finishTask();
        dismiss();
      },
    };
  }
}

export const notify = new NotificationCenter();
