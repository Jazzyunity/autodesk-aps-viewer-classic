---
name: project-verify
description: >-
  Use when building CSS, syntax-checking, running tests, or smoke-testing the
  local server on Windows in this repository.
---

# Project Verification Runbook (Windows / PowerShell)

PowerShell blocks `npm.ps1` by execution policy. Always invoke `npm.cmd` (never bare `npm`).

## 1. Build Tailwind CSS v4 & Check JS Syntax
```powershell
npm.cmd run build:css
Get-ChildItem -Path src,public,tests -Recurse -Filter *.js | ForEach-Object { node --check $_.FullName; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }
```

## 2. Run Automated Tests
Uses Node's built-in `node:test` runner and `:memory:` SQLite DB:
```powershell
npm.cmd test
```

## 3. Single-Command Server Smoke Test (Sandboxed)
Avoid `Invoke-WebRequest` without progress suppression in non-interactive shells; use Node `fetch` with `DB_PATH=':memory:'` so no temp DB is created on disk:
```powershell
node -e "const { spawn } = require('child_process'); const p = spawn(process.execPath, ['src/server.js'], { env: { ...process.env, PORT: '18082', DB_PATH: ':memory:' }, stdio: ['ignore', 'pipe', 'pipe'] }); setTimeout(async () => { try { for (const u of ['/api/health','/api/config','/api/google/profile','/api/models','/','/css/app.css']) { const r = await fetch('http://127.0.0.1:18082' + u); console.log(u, '->', r.status); if (r.status !== 200) process.exitCode = 1; } } finally { p.kill(); } }, 1500);"
```
