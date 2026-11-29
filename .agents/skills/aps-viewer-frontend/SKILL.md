---
name: aps-viewer-frontend
description: >-
  Use when modifying the Tailwind CSS v4 UI, Dual-Mode Cloud Tree (Google Drive /
  Autodesk Docs), notifications, ViewerManager, or adding custom APS Viewer v7
  extensions.
---

# APS Viewer Frontend & Tailwind v4 Cheat Sheet

## Module Map (`public/`)
- `index.html`, `share.html`: Pure Vanilla ES Module pages (no jQuery/Bootstrap/Toastr/jsTree).
- `src/styles/input.css` → `public/css/app.css`: Tailwind CSS v4 (`@source "../../public"`, `@custom-variant dark (&:where(.dark, .dark *))`, `@theme` brand tokens).
- `public/js/app.js`: Workspace controller (3 sidebar tabs: `explorer` [Cloud Tree: Google Drive / Autodesk Docs], `oss`, `urn`; Split View + Camera Sync; Drawers & Modals).
- `public/js/api.js`: Fetch wrapper, `computeFileHash`, `uploadModelDirect` (25 MB S3 chunks, 3 workers, retries, **never send `Authorization` header on S3 `PUT`**).
- `public/js/notifications.js`: `notify.{info,success,warning,error,progress,action}` + `#globalProgress` hairline bar.
- `public/js/viewerManager.js`: Supports dynamic runtime switch between `'svf'` (`AutodeskProduction` / `derivativeV2`) and `'svf2'` (`AutodeskProduction2` / `streamingV2`), camera preservation (`getCameraState` / `restoreState`), 2 slots, `ResizeObserver`, conditional `AEC.LevelsExtension` & `AEC.Minimap3DExtension`, and auto-loads `Classic.RevitWorksheet` on `.rvt` models (`viewer._classicModelMeta` set before `viewer.start()`).
- `public/js/extensions/IssuesExtension.js`: `Classic.Issues` DockingPanel + 3D projected pin overlay per `dbId` allowing multiple SQLite-persisted issues per part (`open` / `progress` / `close`), part focusing/isolation, and multi-comment threads.
- `public/js/extensions/RevitWorksheetExtension.js`: Extracts Revit element parameters grouped by Category into multi-tab worksheets and attaches directly as Google Sheets in Drive (`.xlsx` download fallback).
- `public/js/googleTree.js` & `public/js/hubsTree.js`: Lazy-loaded Tailwind cloud tree explorers.

## Adding a Custom Viewer v7 Extension
1. Create `public/js/extensions/<Name>Extension.js` extending `window.Autodesk.Viewing.Extension` (use inline SVG in `button.icon` with class `aps-ext-icon`).
2. Register in `public/js/extensions/index.js` (`manager.registerExtension('Classic.<Name>', ...)`).
3. Add `{ id: 'Classic.<Name>', label: '...', category: 'Custom', defaultOn: true }` to `CUSTOM_EXTENSIONS` in `public/js/viewerManager.js`.

## Theme & CSS Rebuild
- Toggle `.dark` on `document.documentElement` and call `viewerManager.setTheme(isDark)` (`dark-theme` / `light-theme`).
- Whenever HTML or `public/js/**/*.js` classes change, run `npm.cmd run build:css`.
