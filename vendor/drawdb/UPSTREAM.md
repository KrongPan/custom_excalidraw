# Vendored drawDB

This directory is a source copy of [drawdb-io/drawdb](https://github.com/drawdb-io/drawdb),
pinned at commit **`499532beb0c0ff13aa03172ac3c16f0b157fc9ab`** (2026-12-09,
"Keep index names when importing SQLite (#1228)"). `LICENSE` is the upstream
AGPL-3.0 text and is copied next to the built SPA by `app/Dockerfile`.

## Why the copy is patched

The hosted app needs drawDB to use this project's board API instead of its
IndexedDB/gist storage, and to expose only the one-diagram editor. The patch is
intentionally small and lives in these files (`vendor/drawdb/src/host/hosted.js`
is the whole adapter):

- `src/host/hosted.js` — load/save via `/api/boards/<id>/diagram`, optimistic
  version, preview upload, theme bridge, hosted exit.
- `src/App.jsx`, `src/main.jsx` — hosted-only router, no landing/templates/gists.
- `src/components/Workspace.jsx` — use the hosted storage extension.
- `src/components/EditorHeader/ControlPanel.jsx` — hosted save/exit hooks and
  the mobile header class.
- `src/components/EditorSidePanel/SidePanel.jsx`, `src/index.css`,
  `src/context/LayoutContext.jsx` — hide chrome that the shell already owns on
  a phone.
- `src/api/gists.js` — gist/share calls are refused when hosted.
- `src/i18n/i18n.js` — default language Thai.
- `vite.config.js` — build under the `/drawdb/` base.
- `package.json` / `package-lock.json` — only the dependencies this build uses.

## Updating the pin

1. Clone upstream and check out the new commit.
2. Copy the source over this directory, excluding `.git`, `node_modules` and
   `dist`; keep this file and re-apply the hosted patch above (diff against
   `src/host/hosted.js` and the listed files).
3. Run `npm ci && npm run build` here, then `node scripts/test-drawdb.mjs` and
   the browser e2e (`scripts/e2e-drawdb.mjs`).
4. Update the commit hash in this file and in the README's drawDB section.

The source link in the running app is
<https://github.com/KrongPan/custom_excalidraw>.
