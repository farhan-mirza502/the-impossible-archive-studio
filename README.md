# TIA STUDIO — The Impossible Archive

Mobile-first editorial production-management web application for **THE IMPOSSIBLE ARCHIVE**.

## Status

- **Stage 1 (Current):** Mobile-first shell, brand design system, bundled typography (`Cormorant Garamond`, `Inter`, `JetBrains Mono`), IndexedDB/Dexie v1 schema + Zod domain models, error handling, honest empty states, bottom navigation, Archive drawer, Command Center, and System diagnostics.
- **Stage 2 (Next, awaiting approval):** Version history viewer, soft-delete Trash recovery, and validated JSON export/import with dry-run rollback snapshots.

## Architecture Decisions

- **Persistence:** Strictly local-first via IndexedDB (`dexie` + `dexie-react-hooks`) and `zod` schemas. No mock data is presented as real user data.
- **Media Storage:** Phase A Google Drive linking (zero OAuth, zero API keys, zero secrets in frontend code). Heavy media and JSON backups belong in Google Drive under `/THE_IMPOSSIBLE_ARCHIVE/`.
- **Cloud:** No Firebase or Google Cloud billing is connected.

## Local Development

```bash
npm install
npm run dev
npm run typecheck
npm run build
npm run preview
```

## Cloudflare Pages Free Deployment

Connect this private GitHub repository in **Cloudflare Dashboard → Workers & Pages → Create → Pages**:

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Framework preset | `React (Vite)` |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Node version | `22` (pinned via `.node-version`) |

### SPA Routing Note

Do **not** add a `404.html` file or `/* /index.html 200` inside `public/_redirects` — Cloudflare Pages automatically detects single-page apps when no top-level `404.html` exists and serves `/index.html` cleanly for client-side routes without triggering infinite-loop warnings. Security and cache headers are configured in `public/_headers`.