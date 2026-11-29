---
name: git-push
description: >-
  Use when staging, committing, and pushing changes to GitHub in this repository.
---

# Git Push Runbook

## 1. Pre-flight Safety Check (Sandboxed)
1. Run `git status --short` and `git diff --stat`.
2. Confirm no secrets or runtime artifacts are tracked or staged (`.env`, `.env.local`, `data/`, `*.sqlite*`, `node_modules/`).
3. If frontend (`public/`, `src/styles/`) or backend (`src/`, `tests/`) changed:
   ```powershell
   npm.cmd run build:css
   npm.cmd test
   ```

## 2. Stage & Commit (Sandboxed)
Stage intended files and create a concise Conventional Commit (`feat:`, `fix:`, `docs:`, `refactor:`, `chore:`):
```powershell
git add -A
git commit -m "<type>: <concise summary>"
```
- Never use `--no-verify` or `git push --force` on `main`.

## 3. Push to Remote
Run `git push` as its own single command (requires network access outside the sandbox if blocked in sandbox):
```powershell
git push origin HEAD
```

## 4. Verify
```powershell
git status --short
git log -n 2 --oneline
```

## 5. Context Compaction Reminder
- After pushing, if the conversation has accumulated substantial context, recommend running the `/compact` slash command in the chat UI to free up the context window (slash commands cannot be executed automatically by the agent and must be triggered by the user).
