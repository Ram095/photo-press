# Keepsake

A local AI photobook app: drop in trip photos, get a print-ready hardbound book.
Everything runs on your own computer. Your photos stay in a folder here; only the small pictures the AI needs
to look at are sent to the AI company you choose.

## Setup

You need Node.js 20 or newer.

```sh
npm i
npx playwright install chromium   # the browser that renders the print PDFs (run once after install)
cp .env.example .env              # then open .env and paste in your keys (see below)
```

### Keys in `.env`

Each key switches on one AI company. You only need the ones you want. Leave the rest blank.

| Key | What it enables |
| --- | --- |
| `ANTHROPIC_API_KEY` | Claude. Reads your photos and plans the layout. The default choice. |
| `GEMINI_API_KEY` | Gemini. Reads photos and plans layout, **and makes cover art**. |
| `OPENAI_API_KEY` | OpenAI (GPT). Reads photos and plans layout, **and makes cover art**. |
| `DEEPSEEK_API_KEY` | DeepSeek. Layout planning only (text, no photo reading, no art). |
| `AI_FAKE` | Set to `1` to use a pretend AI. No key, no cost, no internet. |

Cover art needs a Gemini or OpenAI key. Claude and DeepSeek cannot draw. Without one of those keys the art
buttons are simply unavailable and you can still use your own photos on the cover.

After editing `.env`, restart the app.

### Try it without any keys

```sh
AI_FAKE=1 npm run dev
```

The pretend AI builds a plain, valid book from your photos so you can click through everything, including export.
The captions and ideas are placeholders, not real writing.

## Running it

Two ways to run it:

- `npm run dev`: for everyday use and for changing the code. Vite serves the web app on `WEB_PORT` (default 5173,
  strict: it fails rather than moving to another port) and the API server runs on `PORT` (default 5174). The dev
  script sets the server's `WEB_ORIGIN` to `http://localhost:$WEB_PORT`, so exports always print from the live app.
  Open http://localhost:5173. If you change `PORT`, also set `API_PORT` to the same value so Vite's `/api` proxy follows it.
- `npm start`: builds the app into `dist/`, and the server serves it on `PORT` and prints exports from itself.
  Open http://localhost:5174. Use this if you just want to use the app and not touch the code.

The server serves `dist/` only when `WEB_ORIGIN` is unset, so a stale build is never used during development.

PDF export uses Playwright's bundled Chromium. If it isn't installed, Keepsake falls back to your system
Google Chrome; set `KEEPSAKE_BROWSER=chrome` or `KEEPSAKE_BROWSER=chromium` to force one.

## Where your files live

- `projects/<id>/` holds one book: `originals/` (your photos, untouched), `thumbs/`, `art/` (AI cover art) and
  `exports/`. The book itself is the JSON file in that folder. Copy the folder to back it up.
- `projects/<id>/exports/<timestamp>/` is one export. "Export for print" writes `interior.pdf`, `cover.pdf` and
  `print-notes.txt`. "Export preview PDF" writes a lighter `preview.pdf` to look through or share.
  "Open folder" in the export window shows the files in Finder.

Set `PROJECTS_DIR` to keep projects somewhere else.

## What to hand the print shop

Give them all three files from one export folder:

1. `interior.pdf`: the inside pages, in reading order, with bleed.
2. `cover.pdf`: the whole cover as one flat sheet (back, spine, front, plus the wrap that folds round the boards).
3. `print-notes.txt`: the sizes and page count in plain words.

Questions to ask the shop before you export (the answers go in Settings, Print):

- Is RGB colour OK? Keepsake's files are sRGB, not CMYK.
- What spine width do they want for this page count? Keepsake calculates one; they may want their own number.
- What wrap allowance do they need on the cover? (Keepsake starts at 18 mm.)
- What bleed do they need? (Starts at 3 mm.)
- What trim size and binding? (Presets cover the 8.25 in and 10.25 in square hardbound books.)
- Do they want crop marks?

If the answers differ, change them in Settings and export again; the cover is rebuilt to match.

## Adding a model

Models are listed in `config/models.json`, grouped by company (`claude`, `gemini`, `openai`, `deepseek`).
Copy an existing entry in the right group and change it:

```json
{
  "id": "gpt-5-mini",
  "label": "GPT-5 mini",
  "verified": false,
  "capabilities": { "vision": true, "structured": true, "imageGen": false, "imageEdit": false },
  "cost": { "inPerMTokUsd": 0.25, "outPerMTokUsd": 2 }
}
```

- `id` is the exact model name the company's API expects.
- `capabilities` decides where it shows up: `vision` (can read photos), `structured` (can return the layout plan),
  `imageGen` and `imageEdit` (cover art).
- `cost` is used for the estimate on the New Book page. Text models use `inPerMTokUsd` and `outPerMTokUsd`
  (dollars per million tokens); image models use `perImageUsd`.
- `verified` is your own note of whether you have run this model for real and it worked. New entries start as
  `false`; change it to `true` after the checks under "First real run". The app does not block unverified
  models, it is a record for you. Claude entries leave it out because the app was built against them.

Restart the app after editing the file.

## First real run

Everything has been tested with the pretend AI. Before you trust a real key, check it once.

1. Put the keys you have in `.env`.
2. For every non-Claude text model you plan to use, check that its model id is right and that it can answer:

   ```sh
   npx tsx scripts/smoke-text.ts gemini gemini-2.5-flash
   npx tsx scripts/smoke-text.ts openai gpt-5
   npx tsx scripts/smoke-text.ts deepseek deepseek-flash
   ```

   Each one describes a photo from `sample-photos/` (put one `.jpg` there first) and prints JSON. A missing key
   prints `skip` and exits quietly. If a model id is wrong you will see the company's error; fix `id` in
   `config/models.json`. When it prints sensible JSON, set that model's `verified` to `true`.
3. Check the cover art for real: with a Gemini key set, open a book, go to Cover, choose **Restyle a photo**,
   pick a photo, choose the **Watercolour** style, and press **Generate 3**. When you pick one for the cover
   and export for print, the cover art in the print file must be **2901 px** wide. If it isn't, the art was
   not upscaled properly; don't send that to the printer.
4. Do one full run with a small book (about 10 photos) before a big one, and open the exported PDFs.

## Tests

```sh
npm test            # unit and server tests (fast)
npm run test:e2e    # browser smoke test: builds the app and exports a real book, using the pretend AI
npx tsc --noEmit    # type check
```

The e2e test starts its own server on port 5490 with a temporary projects folder, so it never touches your
running app or your books. It makes its own test photos.

## Troubleshooting

**"Port 5173 is already in use" or `EADDRINUSE`.** An earlier run is still going. Find it and stop it:

```sh
lsof -nP -iTCP:5173 -iTCP:5174 -sTCP:LISTEN     # shows the process id (PID)
kill <PID>                                       # stop it politely; use kill -9 <PID> only if it ignores that
```

Or use other ports: `WEB_PORT=5180 PORT=5190 API_PORT=5190 npm run dev`. If the page shows an old version of
the app, a stale server is answering: stop it as above and start again.

**Export says the browser is missing.** Run `npx playwright install chromium`, or set `KEEPSAKE_BROWSER=chrome`.

**A model is greyed out in the picker.** Its key is missing from `.env`, or you haven't restarted since adding it.
