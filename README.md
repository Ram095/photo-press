# Keepsake

A local AI photobook app: drop in trip photos, get a print-ready hardbound book.

## Setup

```sh
npm install
npx playwright install chromium   # the browser that renders the print PDFs (run once after install)
npm run dev                       # server on :5174, web app on :5173
```

PDF export uses Playwright's bundled Chromium. If it isn't installed, Keepsake falls back to your system
Google Chrome; set `KEEPSAKE_BROWSER=chrome` or `KEEPSAKE_BROWSER=chromium` to force one.

In development the export prints from the Vite dev server (`WEB_ORIGIN`, default `http://localhost:5173`).
After `npm run build` the server serves the built app from `dist/` and prints from itself.

## Export

"Export for print" writes `projects/<id>/exports/<timestamp>/` with `interior.pdf`, `cover.pdf` and
`print-notes.txt` (sizes and questions for the print shop). "Export preview PDF" writes a lighter
`preview.pdf` of the cover and spreads.
