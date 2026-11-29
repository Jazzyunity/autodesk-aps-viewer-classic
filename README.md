# Autodesk APS Viewer Classic (v2.0)

A modern, high-performance **Node.js (ESM)** web application for **Autodesk Platform Services (APS)** using the official modular `@aps_sdk/*` packages, **APS Viewer v7 (SVF2)**, **Tailwind CSS v4**, **Direct-to-S3 Multipart Uploads**, and a **local SQLite SVF2 Registry** (`node:sqlite`).

---

## Architecture & Storage Lifecycle

```
┌──────────────────────────────┐   1. Init (SHA-256 hash)   ┌────────────────────────────┐
│   Browser (Tailwind CSS v4)  │ ─────────────────────────► │  Node.js + Express 4       │
│  • Fast SHA-256 fingerprint  │ ◄───────────────────────── │  • Local SQLite (models DB)│
│  • Parallel 25 MB S3 chunks  │   Cache Hit? -> Instant    │  • Signed S3 URL Generator │
└──────────────┬───────────────┘   Cache Miss -> Signed URLs│  • 2L/3L Token Cache       │
               │                                            └─────────────┬──────────────┘
               │ 2. Direct PUT (no proxy)                                 │ 3. Complete + SVF2 Job
               ▼                                                          ▼
┌──────────────────────────────┐                            ┌────────────────────────────┐
│  Autodesk Managed S3 (OSS)   │ ──► Model Derivative ────► │  SVF2 Derivatives (Hosted  │
│  Policy: transient (24h TTL) │      Translation (SVF2)    │  by Autodesk indefinitely) │
└──────────────────────────────┘                            └────────────────────────────┘
```

### Why `transient` OSS + Local SQLite?
- **Autodesk OSS (`APS_BUCKET_POLICY=transient`)** stores raw uploaded CAD/BIM source files for **24 hours** and cleans them up automatically so you don't pay or accumulate raw source storage on OSS.
- **Model Derivative outputs (SVF2)** are stored separately by Autodesk and remain streamable **indefinitely** via their `urn`, even after the 24-hour OSS source file expires.
- **Local SQLite (`DB_PATH=./data/models.sqlite`)** persists every converted `urn`, filename, size, status, and SHA-256 fingerprint locally:
  - Previously converted models stay permanently listed and viewable in the sidebar (`DB Cached`).
  - Re-uploading an identical file hits the local hash cache and opens the existing SVF2 model immediately without re-uploading or re-translating.
- **Direct-to-S3 Multipart Uploads** stream chunks (`25 MB` each, 3 concurrent workers with retries) straight from the browser to Autodesk's managed AWS S3 pre-signed URLs (`signedS3Upload` + `completeSignedS3Upload`), supporting multi-GB 3D models without server disk or proxy bottlenecks.

---

## Key Features

- **Official Modular APS SDKs (`@aps_sdk/*`)**:
  - `@aps_sdk/authentication` with **in-memory token caching**, **60s pre-expiry refresh margin**, and **in-flight request deduplication**.
  - `@aps_sdk/oss` with **Direct-to-S3 signed multipart uploads**, automatic bucket creation (`transient` / `temporary` / `persistent`), and paginated listing.
  - `@aps_sdk/model-derivative` with **Progressive 2-Stage Translation**:
    1. **Stage 1 — Fast Preview (`SVF`)**: Translates 3D geometry first without heavy mesh packing or master views so newly uploaded / Drive models open as quickly as possible.
    2. **Stage 2 — Optimized Quality (`SVF2`)**: Automatically compiles in the background (`2D + 3D + generateMasterViews: true`) while you inspect the preview, then pops an interactive **"SVF2 Ready — Refresh"** notification & header button that upgrades the viewport while preserving your camera angle.
  - **Cloud Explorer (2-Mode Tree)**:
    - **Google Drive Mode**: Browse `My Drive`, `Shared with me`, and Shared Drives, search live, stream CAD files directly to S3 with automatic `md5Checksum` SQLite deduplication (zero re-conversion).
    - **Autodesk Docs Mode**: Browse **BIM 360 / ACC / Fusion** hubs, projects, folders, items, and versions via 3-legged OAuth with automatic refresh token rotation.
- **Tailwind CSS v4 Design System**:
  - Zero jQuery, zero Bootstrap, zero Toastr, zero jsTree.
  - **Dark & Light theme** synchronized automatically with the APS Viewer (`dark-theme` / `light-theme`).
  - **Split-Screen Viewport** with optional **Camera Synchronization** between Viewer 1 and Viewer 2.
  - **Real-time Notification Engine** (`public/js/notifications.js`) with ARIA-accessible toast cards, pause-on-hover, inline progress bars, and a synchronized top hairline progress bar.
- **Built-in & Custom Viewer Extensions**:
  - Built-in: `DocumentBrowser`, `Section`, `Measure`, `BimWalk`, `VisualClusters`, `MarkupsCore`, `MarkupsGui`, plus conditional `AEC.LevelsExtension` & `AEC.Minimap3DExtension`.
  - Custom: **Summary Analytics Chart** (Chart.js v4 with isolate/fit-to-view), **3D Part Issues Tracker (SQLite)** (`Classic.Issues`: attach multiple issues per 3D part with live 3D pins, switch status `open` / `progress` / `close`, and post multi-comment threads persisted in local SQLite), **Revit Worksheet -> Google Drive Sheets** (`Classic.RevitWorksheet`, auto-loaded for `.rvt` files to extract Revit parameters grouped by category into multi-tab native Google Sheets attached in the model's Drive folder or downloadable as `.xlsx`), **Universal CSV/JSON Property Exporter**, **High-DPI Screenshot & PDF/Print Capture** (composites active Markups), **Component Move Gizmo** (with reset), and **3D Shape Overlay Draw Tool**.
- **Encrypted Expiring Share Links (`/share`)**:
  - Signed HS256 JWT tokens (`jose`) with optional salted `scrypt` password hashing (`crypto.timingSafeEqual`).

---

## Quick Start

### 1. Prerequisites

- **Node.js** `>= 22.5.0` (built-in `node:sqlite`) — tested on Node 24
- An **Autodesk Platform Services** application created at [aps.autodesk.com/myapps](https://aps.autodesk.com/myapps/)
  - Enable **Authentication**, **Data Management API**, and **Model Derivative API**.
  - Set the **Callback URL** in your APS app settings to match `APS_CALLBACK_URL` (default: `http://localhost:8080/api/auth/callback`).

### 2. Installation

```bash
npm install
cp .env.example .env
```

Edit `.env` and fill in `APS_CLIENT_ID` and `APS_CLIENT_SECRET`.

### 3. Run

```bash
# Development (auto-reloads Node server)
npm run dev

# Production
npm run build
npm start
```

Open `http://localhost:8080` in your browser.

---

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `PORT` | No | `8080` | HTTP server port |
| `NODE_ENV` | No | `development` | `development` or `production` |
| `APS_CLIENT_ID` | Yes | — | APS App Client ID |
| `APS_CLIENT_SECRET` | Yes | — | APS App Client Secret |
| `APS_CALLBACK_URL` | For Hubs | `http://localhost:8080/api/auth/callback` | 3-legged OAuth redirect URI |
| `APS_BUCKET` | No | `<clientId>-<policy>-viewer` | Lowercase OSS bucket key |
| `APS_BUCKET_POLICY` | No | `transient` | `transient` (24h), `temporary` (30d), or `persistent` |
| `APS_REGION` | No | `US` | `US` (`streamingV2`) or `EMEA` (`streamingV2_EU`) |
| `GOOGLE_CLIENT_ID` | For Drive | — | Google Cloud OAuth 2.0 Client ID |
| `GOOGLE_CLIENT_SECRET` | For Drive | — | Google Cloud OAuth 2.0 Client Secret |
| `GOOGLE_REDIRECT_URI` | For Drive | `http://localhost:8080/api/google/callback` | Google OAuth redirect URI |
| `DB_PATH` | No | `./data/models.sqlite` | SQLite database path for converted URNs & hashes |
| `SESSION_SECRET` | Prod | Ephemeral hex | Cookie session signing key |
| `SHARE_SECRET` | No | `SESSION_SECRET` | JWT signing key for `/share` links |
| `MAX_UPLOAD_MB` | No | `0` | Max upload size in MB (`0` = unlimited Direct-to-S3) |

---

## REST API Reference

| Method & Path | Auth | Description |
| --- | --- | --- |
| `GET /api/health` | Public | Server health, uptime, and config status |
| `GET /api/config` | Public | Safe frontend runtime config (`viewerEnv`, `viewerApi`, `region`, `bucketPolicy`) |
| `GET /api/auth/token` | Public / Session | Returns 2-legged `viewables:read` token (`?source=user` for 3-legged) |
| `GET /api/auth/login` | Public | Initiates Autodesk 3-legged OAuth flow |
| `GET /api/auth/callback` | Public | OAuth callback handler |
| `POST /api/auth/logout` | Session | Clears session cookie |
| `GET /api/auth/profile` | Public | Returns `{ authenticated, user }` |
| `GET /api/models` | Public / 2-Legged | Returns locally persisted SVF2 models merged with OSS bucket objects |
| `GET /api/models/formats` | 2-Legged | Cached list of supported SVF2/SVF extensions |
| `POST /api/models/upload/init` | Public / 2-Legged | Checks SHA-256 local DB cache; on miss returns Direct-to-S3 signed URLs |
| `POST /api/models/upload/complete` | 2-Legged | Completes S3 upload, starts SVF2 translation, persists URN + hash in SQLite |
| `GET /api/models/:urn/status` | 2-Legged | Manifest translation progress & updates local DB |
| `POST /api/models/:urn/translate` | 2-Legged | Trigger or force (`{ force: true }`) SVF2 translation |
| `DELETE /api/models/:urn` | Public / 2-Legged | Delete model from local SQLite, OSS (if present), and Model Derivative |
| `GET /api/hubs` | 3-Legged | List accessible BIM 360 / ACC / Fusion hubs |
| `GET /api/hubs/:hubId/projects` | 3-Legged | List projects in a hub |
| `GET /api/hubs/:hubId/projects/:projectId/folders` | 3-Legged | List top-level project folders |
| `GET /api/hubs/projects/:projectId/folders/:folderId/contents` | 3-Legged | List subfolders & items in a folder |
| `GET /api/hubs/projects/:projectId/items/:itemId/versions` | 3-Legged | List item versions with derivative URNs |
| `GET /api/google/login` | Public | Initiates Google Drive OAuth 2.0 flow |
| `GET /api/google/callback` | Public | Google OAuth callback handler |
| `POST /api/google/logout` | Session | Clears Google Drive session |
| `GET /api/google/profile` | Public | Returns `{ authenticated, configured, user }` |
| `GET /api/google/tree` | Google OAuth | Browse `My Drive`, `Shared with me`, Shared Drives, or search |
| `POST /api/google/translate` | Google OAuth | Deduplicate by MD5 or stream Drive file to S3 + SVF2 |
| `POST /api/share` | Public | Create expiring (optionally password-protected) JWT share URL |
| `GET /api/share/inspect` | Public | Inspect share token metadata without revealing protected URN |
| `POST /api/share/unlock` | Public | Verify password and unlock protected share URN |

---

## Scripts

- `npm start` — Start the production server (`src/server.js`)
- `npm run dev` — Start the server with Node `--watch`
- `npm run build:css` — Compile & minify Tailwind CSS v4 (`src/styles/input.css` → `public/css/app.css`)
- `npm run watch:css` — Watch & rebuild Tailwind CSS during UI development
- `npm test` — Run automated tests with Node's native test runner (`node --test`)

---

## Project Structure

```
├── src/
│   ├── app.js                 # Express app factory (middleware, Helmet CSP, routes)
│   ├── server.js              # HTTP entrypoint & graceful shutdown
│   ├── config.js              # Normalized env config & URN helpers
│   ├── styles/input.css       # Tailwind CSS v4 source & theme tokens
│   ├── services/
│   │   ├── apsAuth.js         # 2L/3L OAuth caching, refresh & deduplication
│   │   ├── apsOss.js          # Transient OSS bucket & Direct-to-S3 signed uploads
│   │   ├── apsDerivatives.js  # SVF2 translation jobs, manifests & formats
│   │   ├── apsHubs.js         # Data Management tree normalization
│   │   ├── googleDrive.js     # Google OAuth2 & Drive API v3 client
│   │   ├── modelStore.js      # Local SQLite registry (node:sqlite) for URNs & hashes
│   │   └── shareService.js    # Signed JWT + scrypt share links
│   └── routes/                # auth, google, models, hubs, share routers
├── public/
│   ├── index.html             # Main workspace UI
│   ├── share.html             # Token-gated & password-protected share viewer
│   ├── css/app.css            # Compiled Tailwind CSS v4 bundle
│   └── js/
│       ├── app.js             # Workspace controller
│       ├── api.js             # Direct-to-S3 multipart uploader & SHA-256 cache client
│       ├── notifications.js   # Toast & global progress engine
│       ├── viewerManager.js   # APS Viewer v7 lifecycle, split-view & camera sync
│       ├── googleTree.js      # Lazy-loaded Google Drive tree
│       ├── hubsTree.js        # Lazy-loaded Autodesk Hubs tree
│       └── extensions/        # SummaryChart, ExportData, Screenshot, Transform, DrawTool
├── .agents/skills/            # Compact workspace skills (backend, frontend, verify)
└── tests/
    └── app.test.js            # Unit & HTTP integration tests
```

---

## License

MIT © [Jazzyunity (Edenskull)](./LICENSE)
