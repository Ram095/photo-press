# Keepsake

A local AI photobook app: drop in trip photos, get a print-ready hardbound book.

## Setup

```sh
npm install
npx playwright install chromium   # the browser that renders the print PDFs (run once after install)
```

Two ways to run it:

- `npm run dev`: development. Vite serves the web app on `WEB_PORT` (default 5173, strict: it fails rather
  than moving to another port) and the API server runs on `PORT` (default 5174). The dev script sets the
  server's `WEB_ORIGIN` to `http://localhost:$WEB_PORT`, so exports always print from the live dev app.
  If you change `PORT`, also set `API_PORT` to the same value so Vite's `/api` proxy follows it.
- `npm start`: builds the app into `dist/`, and the server serves it on `PORT` and prints exports from itself.

The server serves `dist/` only when `WEB_ORIGIN` is unset, so a stale build is never used during development.

PDF export uses Playwright's bundled Chromium. If it isn't installed, Keepsake falls back to your system
Google Chrome; set `KEEPSAKE_BROWSER=chrome` or `KEEPSAKE_BROWSER=chromium` to force one.

## Export

"Export for print" writes `projects/<id>/exports/<timestamp>/` with `interior.pdf`, `cover.pdf` and
`print-notes.txt` (sizes and questions for the print shop). "Export preview PDF" writes a lighter
`preview.pdf` of the cover and spreads.
