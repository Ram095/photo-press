# AI Photobook Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local browser app. It turns a folder of trip photos into an AI-designed, fully editable hardbound photobook, and exports print-shop-ready PDFs (interior and wrap-around cover) plus a preview PDF.

**Architecture:** One TypeScript package in three layers:
- `src/shared`: pure model, layouts, themes, print geometry, book operations and the plan validator. These are used by both server and browser.
- `src/server`: Express. It stores projects on disk, ingests photos with sharp/exifr, runs AI pipelines through provider adapters, and renders PDFs with Playwright.
- `src/web`: React + Vite. It has the editor and the print routes, and the same page components render both the screen and the PDF.

**Tech Stack:**
- Runtime and build: Node 20, TypeScript, Vite, React 18, React Router, Express, multer
- Images: sharp, exifr, heic-convert
- AI providers: `@anthropic-ai/sdk`, `openai` (also used for DeepSeek through its OpenAI-compatible API), `@google/genai`
- Validation and PDF: zod, Playwright (Chromium), pdf-lib (tests only)
- Fonts: `@fontsource/*`
- UI: Tailwind CSS v4 (`@tailwindcss/vite`) and shadcn/ui (Radix-based, with lucide-react icons). These are for app chrome only. Book pages and the cover are rendered with computed mm inline styles, not Tailwind classes.
- Testing: Vitest and Testing Library

**Spec:** `docs/superpowers/specs/2026-11-23-ai-photobook-design.md` (read it before starting any task)

## Global Constraints

- Runs locally on macOS with Node 20. `npm run dev` starts the server on `:5174` and Vite on `:5173`, with `/api` proxied to the server.
- API keys live only in `.env` (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `DEEPSEEK_API_KEY`), are read only by the server, and never go into any response body.
- Only thumbnails (1024px long edge, JPEG q80) plus EXIF time and GPS are sent to AI providers. Originals never leave the machine.
- Book format: square trim, default **8.25 in (209.55 mm)** with a **10.25 in (260.35 mm)** option, 20–60 interior pages, always an even count.
- Print defaults: bleed **3 mm**, safe margin **6 mm**, gutter **10 mm**, cover wrap **18 mm**, paper thickness **0.25 mm per leaf**, spine extra **3 mm**, crop marks **off**. Colour is sRGB.
- Interior page 1 is a right-hand page. The spreads are (–,p1), (p2,p3), … , (pN,–).
- Low-resolution warning below **200 effective DPI**.
- Captions are sparse and grounded. Names from the user's note are used only at group level, never assigned to a face.
- Pages and text with `userEdited: true` are never overwritten by AI redo or rebuild.
- Jobs and providers:
  - `understand` (vision): claude, gemini, openai, and deepseek only if the model has vision
  - `plan` (text): all four
  - `art` (image): gemini and openai only
  - Defaults: claude / claude / gemini
- App chrome uses Tailwind + shadcn/ui components. `PageView`, `SpreadView` and `CoverView` must not use Tailwind spacing or size classes for page geometry, which comes only from `print.ts` values in mm. This keeps the screen identical to the PDF.
- Fonts are bundled locally (`@fontsource`). No CDN fonts, so PDFs are identical everywhere.
- Projects are stored at `./projects/<id>/` as `originals/`, `thumbs/`, `art/`, `exports/`, `photos.json`, `analysis.json` and `book.json`. Edits autosave.

## Review Focus

1. **Photos with no EXIF** (WhatsApp forwards, screenshots, edited exports). Ordering must fall back to filename order and photo content without crashing, and the date line is simply omitted. Pinned in Task 8.
2. **A provider fails mid-run** (timeout, 429, malformed or partial JSON). A batch is retried up to 2 times, then its photos get a neutral default analysis, so the build completes. The plan stage retries with the validator's errors. Pinned in Tasks 6 and 8.
3. **Fewer good photos than the minimum book** (for example 12 photos means 20 pages). The page target still clamps to 20, and the validator pads with chapter-opener, quote and single-photo pages, never empty-slot pages. Pinned in Tasks 4 and 9.
4. **Small images placed full-page** (WhatsApp-compressed 1600px photos in a full-bleed 8.25 in slot is about 190 DPI). The editor badges them, and the validator moves such photos out of full-bleed slots when the AI puts them there. Pinned in Tasks 1 and 4.
5. **Long or non-Latin titles** (Hindi/Devanagari, emoji, 60+ characters):
   - The cover must render the glyphs. Noto Sans Devanagari is bundled as a fallback in every theme font stack.
   - Spine text auto-hides when the spine is under 6 mm and shrinks to fit when it's too long.
   - Pinned in Tasks 1 and 14.

---

## File Structure

```
package.json, tsconfig.json, vite.config.ts, vitest.config.ts, .env.example, .gitignore
config/models.json                 provider → models + capabilities
config/print-presets.json          named PrintSettings presets
src/shared/
  book.ts          all model types + zod schemas
  print.ts         print geometry (mm), spine, cover sheet, effective DPI
  layouts.ts       12 page layouts + 4 cover templates (slot rects as fractions)
  themes.ts        4 themes (fonts, colours, paper, margins, caption style)
  bookOps.ts       pure edit operations on Book (even-count invariant, userEdited)
  pageTarget.ts    photo-count → page-count rule
  validatePlan.ts  validate + repair AI plans
src/server/
  index.ts         express app + routes wiring
  config.ts        env + paths
  projects.ts      project store on disk
  images.ts        ingest: HEIC→JPEG, orient, size, EXIF, thumb, dHash
  ai/types.ts      ProviderAdapter, Capabilities, requests
  ai/registry.ts   loads models.json, filters by keys, per-job options, defaults
  ai/json.ts       JSON extraction + schema-validated retry helper
  ai/providers/anthropic.ts | openai.ts | gemini.ts | deepseek.ts | fake.ts
  pipeline/analyze.ts   stage 1
  pipeline/plan.ts      stage 2 + build job
  pipeline/redo.ts      redo page, suggest titles
  pipeline/coverArt.ts  art prompt, generate, upscale
  pipeline/prompts.ts   all prompt text
  jobs.ts          in-memory job progress
  export/render.ts Playwright PDF export + print-notes
src/web/
  main.tsx, App.tsx, api.ts, fonts.css, index.css (Tailwind + shadcn theme tokens)
  components/ui/*  shadcn-generated components (button, dialog, dropdown-menu, select, slider, tabs, popover, tooltip, input, textarea, toggle-group, sonner)
  lib/utils.ts     shadcn cn() helper
  routes/Home.tsx, Create.tsx, Editor.tsx, Print.tsx
  book/PageView.tsx, SpreadView.tsx, CoverView.tsx, useBook.ts
  editor/PageStrip.tsx, Tray.tsx, LayoutPicker.tsx, PageInspector.tsx, CropDrag.tsx
  cover/CoverDesigner.tsx, TextLayerPanel.tsx, BackgroundPanel.tsx, CoverArtPanel.tsx
  settings/SettingsPanel.tsx
tests/ (mirrors src/), tests/fixtures/ (generated in test setup)
```

---

## Milestone 1 — Model and geometry

### Task 1: Scaffold, shared types, print geometry

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore` (node_modules, projects/, .env, dist), `.env.example`, `src/shared/book.ts`, `src/shared/print.ts`, `config/print-presets.json`
- Test: `tests/shared/print.test.ts`

**Interfaces:**
- Produces in `src/shared/book.ts`: these types plus a zod schema for each (`BookSchema`, …):
  ```ts
  type PhotoId = string; type PageId = string; type ArtId = string;
  type Job = 'understand' | 'plan' | 'art';
  type ProviderName = 'claude' | 'gemini' | 'openai' | 'deepseek' | 'fake';
  interface PhotoMeta { id: PhotoId; fileName: string; width: number; height: number;
    takenAt: string | null; gps: { lat: number; lon: number } | null; dhash: string }
  interface PhotoAnalysis { photoId: PhotoId; description: string; place: string | null;
    peopleCount: number; mood: string[]; quality: { sharpness: number; exposure: number; composition: number };
    focal: { x: number; y: number }; heroScore: number; duplicateOf: PhotoId | null; isDefault?: boolean }
  interface Crop { focalX: number; focalY: number; zoom: number }       // 0–1, 0–1, ≥1
  interface Slot { photoId: PhotoId | null; crop: Crop }
  interface Page { id: PageId; layout: LayoutId; slots: Slot[]; text: Record<string, string>;
    chapterTitle: string | null; userEdited: boolean }
  interface TextStyle { font: string; sizePt: number; weight: number; italic: boolean; letterSpacingEm: number;
    lineHeight: number; textCase: 'none' | 'upper' | 'title'; color: string; align: 'left' | 'center' | 'right';
    shadow: boolean; outline: { color: string; widthPt: number } | null; band: { color: string; opacity: number } | null }
  interface TextLayer { id: string; role: 'title' | 'subtitle' | 'dateline' | 'spine' | 'back' | 'custom';
    panel: 'front' | 'back' | 'spine'; text: string; x: number; y: number; w: number;  // fractions of panel
    style: TextStyle; visible: boolean }
  type CoverBackground = { kind: 'photo'; photoId: PhotoId; crop: Crop } | { kind: 'art'; artId: ArtId }
    | { kind: 'color'; color: string; texture: 'linen' | 'cloth' | null } | { kind: 'collage'; photoIds: PhotoId[] };
  interface Cover { templateId: CoverTemplateId; background: CoverBackground; backPhotoId: PhotoId | null;
    textLayers: TextLayer[]; userEdited: boolean }
  interface CoverArt { id: ArtId; mode: 'fromPhoto' | 'fromTrip'; prompt: string; style: string;
    provider: ProviderName; model: string; sourcePhotoId: PhotoId | null; file: string;
    upscaledFile: string | null; width: number; height: number; createdAt: string }
  interface PrintSettings { presetName: string; trimMm: number; bleedMm: number; safeMm: number; gutterMm: number;
    wrapMm: number; paperThicknessMm: number; spineExtraMm: number; spineOverrideMm: number | null; cropMarks: boolean }
  interface Provenance { provider: ProviderName; model: string; at: string }
  interface ModelChoice { provider: ProviderName; model: string }
  interface Book { version: 1; id: string; name: string; note: string; themeId: ThemeId;
    themeOverrides: Partial<ThemeColors>; cover: Cover; pages: Page[]; unused: PhotoId[]; coverArts: CoverArt[];
    print: PrintSettings; models: Record<Job, ModelChoice>; provenance: Partial<Record<Job, Provenance>> }
  ```
  `LayoutId`, `CoverTemplateId`, `ThemeId` and `ThemeColors` are re-exported from Task 2's files. For this task, declare them as string-literal unions here, and Task 2 moves them.
- Produces in `src/shared/print.ts`:
  - `DEFAULT_PRINT: PrintSettings` (Global Constraints values, presetName `"Local shop – 8.25 hardbound"`), `TRIM_8_25 = 209.55`, `TRIM_10_25 = 260.35`
  - `spineWidthMm(pageCount: number, p: PrintSettings): number`: the override if set, else `(pageCount / 2) * paperThicknessMm + spineExtraMm`
  - `interiorPageSizeMm(p): { w: number; h: number }`: `trim + 2·bleed` both ways
  - `coverSheet(pageCount, p): { w: number; h: number; back: Rect; spine: Rect; front: Rect }`: `w = 2·wrap + 2·trim + spine`, `h = 2·wrap + trim`, with panel rects in mm from the sheet's top-left
  - `effectiveDpi(photo: {width;height}, slotMm: {w;h}, crop: Crop): number`: the cover-fit scale × zoom, as min px per inch
  - `spineTextVisible(spineMm: number): boolean`: `spineMm >= 6`
  - `type Rect = { x: number; y: number; w: number; h: number }`

- [ ] **Step 1: Scaffold.**
  - Run `git init`.
  - Run `npm init -y`, then install the runtime dependencies (express multer sharp exifr heic-convert zod @anthropic-ai/sdk openai @google/genai react react-dom react-router-dom dotenv). Tailwind and shadcn are added in Task 11 and the dev dependencies (typescript vite @vitejs/plugin-react vitest @testing-library/react @testing-library/user-event jsdom tsx concurrently playwright pdf-lib @types/*).
  - Add the scripts `dev` (concurrently `tsx watch src/server/index.ts` + `vite`), `test` (`vitest run`) and `build`.
  - In `vitest.config.ts`, use the `node` environment by default and `jsdom` for `tests/web/**`.
- [ ] **Step 2: Write failing tests** in `tests/shared/print.test.ts`:
  ```ts
  test('spine width from page count', () => {
    expect(spineWidthMm(40, DEFAULT_PRINT)).toBeCloseTo(8);            // 20 leaves*0.25 + 3
    expect(spineWidthMm(40, { ...DEFAULT_PRINT, spineOverrideMm: 11 })).toBe(11);
  });
  test('interior page has bleed', () => {
    expect(interiorPageSizeMm(DEFAULT_PRINT)).toEqual({ w: 215.55, h: 215.55 });
  });
  test('cover sheet layout', () => {
    const s = coverSheet(40, DEFAULT_PRINT);
    expect(s.w).toBeCloseTo(18*2 + 209.55*2 + 8); expect(s.h).toBeCloseTo(18*2 + 209.55);
    expect(s.back.x).toBe(18); expect(s.spine.x).toBeCloseTo(18 + 209.55); expect(s.front.x).toBeCloseTo(18 + 209.55 + 8);
  });
  test('effective DPI: WhatsApp photo full-bleed is under 200', () => {
    expect(effectiveDpi({ width: 1600, height: 1200 }, { w: 215.55, h: 215.55 }, { focalX: .5, focalY: .5, zoom: 1 })).toBeLessThan(200);
    expect(effectiveDpi({ width: 4032, height: 3024 }, { w: 100, h: 75 }, { focalX: .5, focalY: .5, zoom: 1 })).toBeGreaterThan(300);
    expect(effectiveDpi({ width: 4032, height: 3024 }, { w: 100, h: 75 }, { focalX: .5, focalY: .5, zoom: 2 }))
      .toBeCloseTo(effectiveDpi({ width: 4032, height: 3024 }, { w: 100, h: 75 }, { focalX: .5, focalY: .5, zoom: 1 }) / 2);
  });
  test('spine text hides under 6mm', () => { expect(spineTextVisible(5.9)).toBe(false); expect(spineTextVisible(6)).toBe(true); });
  ```
  Page-count parity is not checked here. It is enforced by the Task 3 ops and the Task 4 validator.
- [ ] **Step 3: Run** `npx vitest run tests/shared/print.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 4: Implement** `src/shared/book.ts` (types + zod schemas) and `src/shared/print.ts`. Write `config/print-presets.json` as an array containing `DEFAULT_PRINT` plus a `"Local shop – 10.25 hardbound"` preset with `trimMm: 260.35`.
- [ ] **Step 5: Run** the tests. Expected: PASS.
- [ ] **Step 6: Commit** `feat: scaffold project, shared model types and print geometry`.

### Task 2: Layouts, cover templates, themes

**Files:**
- Create: `src/shared/layouts.ts`, `src/shared/themes.ts`
- Modify: `src/shared/book.ts` (import the unions from here)
- Test: `tests/shared/layouts.test.ts`

**Interfaces:**
- Produces:
  ```ts
  type LayoutId = 'full-bleed' | 'hero-caption' | 'two-portrait' | 'two-landscape' | 'three-asym' | 'four-grid'
    | 'one-big-two-small' | 'margin-caption' | 'chapter-opener' | 'quote' | 'end-page' | 'panorama';
  interface SlotDef { rect: Rect /* fractions of trim box; full-bleed slots extend to bleed via bleed:true */;
    bleed: boolean; prefer: 'portrait' | 'landscape' | 'any' }
  interface LayoutDef { id: LayoutId; label: string; slots: SlotDef[]; textFields: ('caption' | 'title' | 'quote')[];
    spread: boolean /* panorama: one photo across a left+right page pair */; fullPage: boolean }
  const LAYOUTS: Record<LayoutId, LayoutDef>;
  type CoverTemplateId = 'cover-fullbleed' | 'cover-framed' | 'cover-typographic' | 'cover-collage';
  function coverTemplate(id: CoverTemplateId, ctx: { title: string; subtitle: string; dateline: string | null;
    photoIds: PhotoId[]; themeId: ThemeId }): Pick<Cover, 'templateId' | 'background' | 'textLayers'>;
  type ThemeId = 'film' | 'modern' | 'adventure' | 'family';
  interface ThemeColors { paper: string; ink: string; accent: string; muted: string }
  interface Theme { id: ThemeId; label: string; colors: ThemeColors; displayFont: string; bodyFont: string;
    marginScale: number; captionStyle: 'italic-serif' | 'small-caps' | 'bold-sans' | 'handwritten' }
  const THEMES: Record<ThemeId, Theme>;
  function fontStack(font: string): string;   // always appends "'Noto Sans Devanagari', 'Noto Color Emoji', sans-serif"
  const BUNDLED_FONTS: string[];              // every font the UI may offer; all have @fontsource packages
  ```
- `full-bleed` and `margin-caption` are single-photo layouts. `panorama` has `spread: true` with one slot.

- [ ] **Step 1: Write failing tests:**
  - `LAYOUTS` has exactly the 12 ids.
  - Every slot rect is within [0,1].
  - `full-bleed` has 1 slot with `bleed: true` and `fullPage: true`.
  - `margin-caption` has 1 slot with `bleed: false` and a `caption` field.
  - `panorama.spread === true`.
  - Slot counts: two-* = 2, three-asym = 3, four-grid = 4, one-big-two-small = 3, quote = 0, chapter-opener = 1, end-page ≤ 1.
  - `coverTemplate('cover-typographic', …)` returns a `color` background, and the title layer is on `panel: 'front'`.
  - Every cover template includes a `spine` layer containing the title.
  - `fontStack('Fraunces')` contains `Noto Sans Devanagari`.
  - Every theme's fonts are in `BUNDLED_FONTS`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement both files.**
  - Before drawing the rects, load the `frontend-design` skill. Rhythm and margins are where "beautiful" lives, so the layouts must not look like plain grids. Asymmetric rects and generous white space are good.
  - Theme suggestions (the implementer chooses the final values):
    - film: Fraunces / Inter, cream `#F4EEE2`
    - modern: Inter Tight / Inter, white
    - adventure: Bebas Neue / Work Sans, charcoal accent
    - family: Playfair Display / Nunito, soft blush
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: layout library, cover templates and themes`.

### Task 3: Pure book operations

**Files:**
- Create: `src/shared/bookOps.ts`, `tests/helpers/makeBook.ts` (a builder for test books)
- Test: `tests/shared/bookOps.test.ts`

**Interfaces:**
- Produces (all pure, all return a new `Book`, all set `userEdited: true` on the touched page or cover):
  ```ts
  setSlotPhoto(b, pageId, slotIndex, photoId | null)   // displaced photo goes to b.unused; photo taken from unused or swapped from its old slot
  setCrop(b, pageId, slotIndex, crop)
  setLayout(b, pageId, layoutId)       // keeps photos in order; extras → unused; missing slots null
  setPageText(b, pageId, field, text)
  movePage(b, fromIndex, toIndex)
  insertPages(b, atIndex, pages: Page[])  // throws if pages.length is odd
  deletePageSpread(b, pageId)          // deletes the page and its spread partner; photos → unused; refuses below 20
  giveOwnPage(b, photoId, afterPageId) // inserts [full-bleed page with photo, margin-caption page left empty for filling]; refuses above 60
  setTheme(b, themeId) / setCover(b, patch: Partial<Cover>) / updateTextLayer(b, layerId, patch) / addTextLayer(b, layer) / removeTextLayer(b, id)
  spreads(b): Array<[Page | null, Page | null]>   // (–,p1),(p2,p3)…(pN,–)
  emptySlots(b): { pageId: PageId; slotIndex: number }[]
  ```
- Rules:
  - When setting a `panorama` layout on a page at an odd 1-based position (a right-hand page), the op moves the page to the next left position.
  - A panorama occupies a left page, and the right partner page is created or reused as a `panorama` continuation, signalled by `text.continuation = 'true'`.

- [ ] **Step 1: Write failing tests:**
  - `spreads` pairing for 20 pages gives 11 spreads, with `[0] = [null, p1]` and `[10] = [p20, null]`.
  - `setSlotPhoto` with an unused photo removes it from `unused` and puts the displaced photo into `unused`.
  - Swapping two placed photos exchanges them.
  - `setLayout('four-grid' → 'two-portrait')` sends 2 photos to unused.
  - `insertPages` with 1 page throws.
  - `deletePageSpread` at 20 pages throws `/minimum 20/`.
  - `giveOwnPage` raises the page count by 2, the new page is `full-bleed` with that photo, and it throws at 60 `/maximum 60/`.
  - Every op sets `userEdited` on the target.
  - Panorama on page 3 (right-hand) moves to page 4/5 as left/right.
  - Ops never mutate their input (compare with `structuredClone`).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: pure book editing operations`.

### Task 4: Page-target rule and plan validator/repair

**Files:**
- Create: `src/shared/pageTarget.ts`, `src/shared/validatePlan.ts`
- Test: `tests/shared/validatePlan.test.ts`

**Interfaces:**
- `pageTarget(goodPhotoCount: number, adjust: number = 0): number`: `even(clamp(round(goodPhotoCount / 2.5) + adjust·4, 20, 60))`, where `adjust` is the "more / fewer pages" step (−3…+3).
- `PlanDraft`: what the model returns, before ids are assigned:
  ```ts
  interface PlanDraft { title: string; subtitle: string; dateline: string | null; themeId: ThemeId;
    coverTemplateId: CoverTemplateId; coverPhotoId: PhotoId; backPhotoId: PhotoId | null;
    pages: { layout: LayoutId; photoIds: PhotoId[]; text: Record<string, string>; chapterTitle: string | null }[];
    unused: PhotoId[] }
  ```
  Export `PlanDraftSchema` (zod) and `planDraftJsonSchema` (JSON Schema for providers, made with `zod-to-json-schema`, so add that dependency).
- `validatePlan(d: PlanDraft, ctx: { photos: PhotoMeta[]; target: number; print: PrintSettings }): { errors: string[] }`. The errors are human-readable lines fed back to the model.
- `repairPlan(d, ctx): PlanDraft`: deterministic fixes, applied after the model's retry budget is spent:
  - drop unknown photo ids
  - de-duplicate photos used twice
  - truncate or extend slot lists to match the layout
  - move photos under 200 effective DPI out of `full-bleed`/`hero-caption`/`panorama` into `margin-caption`
  - fix panorama parity
  - pad to the target (or trim down to it) using single-photo pages from `unused`, then `chapter-opener`/`quote` pages
  - break up runs of more than 2 identical consecutive layouts
  - make sure the count is even and in [20, 60]
  - every photo ends up either placed or in `unused`
- `draftToBook(d, base: Pick<Book, 'id' | 'name' | 'note' | 'print' | 'models'>, analyses: PhotoAnalysis[]): Book`:
  - assigns page ids
  - sets crops from the analysis focal points (zoom 1)
  - builds the cover with `coverTemplate`
  - sets `userEdited: false` everywhere

- [ ] **Step 1: Write failing tests:**
  - `pageTarget(12) === 20`, `pageTarget(100) === 40`, `pageTarget(300) === 60`, `pageTarget(100, 1) === 44`, and every result is even.
  - `validatePlan` reports each of these: unknown id, duplicate photo, wrong slot count, odd page count, a low-DPI photo (1600×1200) in `full-bleed`, and 3× the same layout in a row.
  - `repairPlan` on a messy draft (with every defect above) gives `validatePlan(...).errors.length === 0`.
  - A 12-photo draft with 8 pages is repaired to 20 pages with no empty slots (Review Focus #3).
  - The set of placed and unused photo ids equals the input set.
  - `draftToBook` sets crop focal points from the analyses.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: page target rule and plan validator/repair`.

---

## Milestone 2 — Server, ingest, AI

### Task 5: Project store and photo ingest

**Files:**
- Create: `src/server/config.ts`, `src/server/projects.ts`, `src/server/images.ts`, `src/server/index.ts`
- Test: `tests/server/images.test.ts`, `tests/server/projects.test.ts`. Fixtures are generated in `tests/server/setup.ts` with sharp:
  - a 4000×3000 JPEG with EXIF DateTimeOriginal and GPS (use `sharp(...).withMetadata({ exif: { IFD0: …, GPS: … } })`, or a small checked-in fixture file if sharp cannot write GPS)
  - a 1600×1200 JPEG without EXIF
  - an EXIF orientation-6 JPEG

**Interfaces:**
- `config.ts`: exports `PROJECTS_DIR` (env `PROJECTS_DIR`, default `./projects`), `PORT = 5174`, and `keys: Partial<Record<ProviderName, string>>`.
- `projects.ts`:
  - `createProject(name: string, note: string): Promise<Book>`. The returned stub book has 0 pages and the default models and print settings.
  - `listProjects(): Promise<{ id; name; updatedAt; coverThumb: string | null }[]>`
  - `loadBook(id): Promise<Book>`
  - `saveBook(book): Promise<void>`. It writes atomically (temp file plus rename) and validates with `BookSchema`.
  - `loadPhotos(id): Promise<PhotoMeta[]>` and `savePhotos(id, photos)`
  - `loadAnalysis(id)` and `saveAnalysis(id, a: PhotoAnalysis[])`
  - `projectPath(id, ...parts): string`
- `images.ts`:
  - `ingestPhoto(projectId, file: { originalname: string; buffer: Buffer }): Promise<PhotoMeta>` does the following:
    - converts HEIC/HEIF to JPEG q92 with heic-convert (detected by magic bytes, not by extension)
    - applies orientation with `sharp().rotate()`
    - stores `originals/<id>.jpg` (or the original's extension) and `thumbs/<id>.jpg` (1024px long edge, q80)
    - reads EXIF with exifr: `takenAt` as ISO, `gps`
    - generates a uuid id
  - `dhash(buf: Buffer): Promise<string>`: a 64-bit difference hash (9×8 greyscale) as 16 hex characters
  - `hamming(a: string, b: string): number`
- Routes:
  - `POST /api/projects` with `{ name, note }` returns a Book
  - `GET /api/projects`
  - `GET /api/projects/:id` and `PUT /api/projects/:id`, which take the full Book and are used by autosave
  - `POST /api/projects/:id/photos`: multer memory storage, field `photos`, ingests one file at a time, appends to photos.json, returns `PhotoMeta[]`
  - `GET /api/projects/:id/photos`
  - `GET /api/projects/:id/photos/:photoId/thumb` and `/original`
  - The `:id` and `:photoId` path params are validated as uuids (path-traversal guard).

- [ ] **Step 1: Write failing tests:**
  - Ingesting the EXIF fixture gives `takenAt` set, `gps.lat` ≈ the fixture value, and a thumb whose longest side is 1024.
  - The no-EXIF fixture gives `takenAt === null` and `gps === null` (Review Focus #1).
  - The orientation-6 fixture is stored upright (the thumb's width < height when the source is landscape-with-rotate).
  - `hamming(dhash(a), dhash(resizedA)) <= 5` and `hamming(dhash(a), dhash(differentImage)) > 10`.
  - A `saveBook` → `loadBook` round trip works, and `saveBook` rejects an invalid book.
  - `projectPath('../x')` throws.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the modules and the Express wiring, with `express.json({ limit: '20mb' })` and an error middleware that returns `{ error }`.
- [ ] **Step 4: Run.** Expected: PASS. Also run `npx tsx src/server/index.ts` and `curl localhost:5174/api/projects`, which should return `[]`.
- [ ] **Step 5: Commit** `feat: project store and photo ingest`.

### Task 6: Provider layer, registry, fake provider, JSON helper

**Files:**
- Create: `src/server/ai/types.ts`, `src/server/ai/registry.ts`, `src/server/ai/json.ts`, `src/server/ai/providers/fake.ts`, `config/models.json`
- Modify: `src/server/index.ts` (adds `GET /api/providers`)
- Test: `tests/server/ai/registry.test.ts`, `tests/server/ai/json.test.ts`

**Interfaces:**
```ts
interface Capabilities { vision: boolean; structured: boolean; imageGen: boolean; imageEdit: boolean }
interface ModelConfig { id: string; label: string; capabilities: Capabilities;
  cost: { inPerMTokUsd?: number; outPerMTokUsd?: number; perImageUsd?: number } }
interface InputImage { mime: 'image/jpeg' | 'image/png'; data: Buffer; label: string }
interface TextRequest { system: string; user: string; images?: InputImage[]; maxTokens: number;
  json?: { name: string; schema: object } }          // JSON Schema
interface ImageRequest { prompt: string; source?: InputImage; count: number; size: '1024x1024' }
interface ProviderAdapter { name: ProviderName;
  text(model: string, req: TextRequest): Promise<string>;           // returns raw text (JSON text when req.json)
  images?(model: string, req: ImageRequest): Promise<Buffer[]> }
// registry.ts
function loadModels(): Record<ProviderName, ModelConfig[]>;
function jobOptions(job: Job): { provider: ProviderName; models: ModelConfig[]; disabledReason?: string }[];
function defaultModels(): Record<Job, ModelChoice>;   // claude-sonnet-5-5 / claude-sonnet-5-5 / first gemini imageGen model
function getAdapter(p: ProviderName): ProviderAdapter;
function estimateCostUsd(choice: ModelChoice, job: Job, units: { inTok?: number; outTok?: number; images?: number }): number;
// json.ts
async function generateValidated<T>(adapter, model, req: TextRequest, schema: ZodType<T>,
  opts?: { retries?: number /*default 2*/; extraCheck?: (v: T) => string[] }): Promise<T>;
function extractJson(raw: string): unknown;   // strips ``` fences, takes first balanced {...} or [...]
```
- Job filtering rules:
  - `understand` needs `vision`.
  - `art` needs `imageGen`.
  - Providers without an API key are excluded, and so is `fake` unless `AI_FAKE=1`.
  - A provider with a key but with no model fitting the job appears with `disabledReason`, for example `"DeepSeek models here can't read images"` or `"Claude can't generate images"`.
- `generateValidated` retries: on a parse, schema or `extraCheck` failure, it re-asks with an appended user message listing the errors. On thrown 429/5xx/timeout errors, it backs off 2 s and 8 s. After the retries it throws an `AiError` with `{ provider, model, lastErrors }`.
- `fake` provider (deterministic, used by the tests and by `AI_FAKE=1` dev):
  - For analysis schemas it returns plausible values derived from the image labels.
  - For plan requests it returns a simple draft, which `repairPlan` will fix.
  - Images are solid-colour PNGs made with sharp.
- `config/models.json`:
  - claude: `claude-sonnet-5-5` (default), `claude-opus-5-5` and `claude-haiku-5-5`, all `vision: true, structured: true, imageGen: false`
  - gemini, openai and deepseek: fill these in with **current** ids. Verify them with each provider's list-models endpoint (`GET https://generativelanguage.googleapis.com/v1beta/models`, `GET https://api.openai.com/v1/models`, `GET https://api.deepseek.com/models`) and their docs.
    - At least one text+vision model each for gemini and openai.
    - At least one image model each for gemini and openai, with `imageEdit` set where the model supports editing a supplied image.
    - deepseek's chat model has `vision` set to whatever its docs say.

- [ ] **Step 1: Write failing tests:**
  - With only `ANTHROPIC_API_KEY` set, `jobOptions('art')` contains claude with a `disabledReason` and no enabled entries.
  - With `GEMINI_API_KEY` set, gemini is enabled for art.
  - DeepSeek with a non-vision model is disabled for `understand` but enabled for `plan`.
  - No API key appears in the JSON of `GET /api/providers` (search the response for each key's value).
  - `extractJson` handles a fenced block, prose followed by a JSON object, and a top-level array.
  - `generateValidated` with a stub adapter that returns bad JSON, then schema-invalid JSON, then valid JSON resolves on the third call. The second request's user text contains the first round's errors. A stub that always fails throws `AiError` after 3 calls (Review Focus #2).
  - A stub that throws `{ status: 429 }` once then succeeds resolves. Use fake timers.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: provider registry, JSON validation helper, fake provider`.

### Task 7: Real text and vision adapters (Claude, OpenAI, Gemini, DeepSeek)

**Files:**
- Create: `src/server/ai/providers/anthropic.ts`, `openai.ts`, `gemini.ts`, `deepseek.ts`
- Modify: `src/server/ai/registry.ts` (`getAdapter`)
- Test: `tests/server/ai/adapters.test.ts`. Each SDK client is injected, so the tests pass a stub client and assert the request shape.

**Interfaces:**
- Each file exports `create<Name>Adapter(client?: <SDKClient>): ProviderAdapter`, which implements `text`. Images for OpenAI and Gemini are added in Task 15.
- Claude:
  - Load the `claude-api` skill before writing this adapter.
  - Use `@anthropic-ai/sdk` `messages.create`. Images go in as base64 `image` content blocks, each preceded by a text block with its `label`.
  - `req.json` maps to a single forced tool (`tool_choice: { type: 'tool', name }`) whose `input_schema` is the schema, and the tool input is returned as a JSON string.
  - The system prompt is passed as `system`, with `cache_control` on the system block. Analysis batches reuse it.
- OpenAI: use the `openai` SDK's Responses API, or Chat Completions with `response_format: { type: 'json_schema', json_schema: { name, schema, strict: false } }`. Images go in as data URLs.
- Gemini: use `@google/genai` `models.generateContent`, with `responseMimeType: 'application/json'` and `responseSchema`/`responseJsonSchema` when `req.json` is set. Images go in as `inlineData`.
- DeepSeek: the `openai` SDK with `baseURL: 'https://api.deepseek.com'`. Use `response_format: { type: 'json_object' }` and put the schema text into the system prompt (it has no schema enforcement, so it relies on `generateValidated`). Images are sent only if the model config says `vision`; otherwise it throws `"model does not accept images"`.

- [ ] **Step 1: Write failing tests (one per adapter, using stub clients):**
  - The request includes the model id.
  - The images appear in the provider-specific shape, with labels in order.
  - The JSON request uses the provider's structured mechanism (forced tool, json_schema, responseSchema, json_object plus the schema in the system prompt).
  - The return value is the JSON string.
  - The DeepSeek non-vision model with images rejects.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Manual smoke test.** For each key present in `.env`, run `npx tsx scripts/smoke-text.ts <provider> <model>`, which describes one fixture thumbnail as JSON. Create this script in this step. Expected: valid JSON printed for each.
- [ ] **Step 6: Commit** `feat: Claude, OpenAI, Gemini and DeepSeek text/vision adapters`.

### Task 8: Stage 1 — photo understanding

**Files:**
- Create: `src/server/pipeline/prompts.ts` (`ANALYZE_SYSTEM`, `analyzeUser(batch)`), `src/server/pipeline/analyze.ts`, `src/server/jobs.ts`
- Test: `tests/server/pipeline/analyze.test.ts`

**Interfaces:**
- `jobs.ts`:
  - `startJob(projectId, kind: 'build' | 'art', run: (progress: (p: JobProgress) => void) => Promise<void>): void`
  - `getJob(projectId): JobProgress | null`
  - `JobProgress = { kind; phase: 'dedupe' | 'analyze' | 'plan' | 'art' | 'done' | 'error'; done: number; total: number; message: string; error?: string }`
- `analyze.ts`:
  - `localDedupe(photos: PhotoMeta[]): Map<PhotoId, PhotoId>`: maps duplicate → keeper. Photos within Hamming distance ≤ 6 are duplicates. The keeper is the larger image, or the earlier one.
  - `orderPhotos(photos: PhotoMeta[]): PhotoMeta[]`: `takenAt` ascending. Photos without `takenAt` keep their filename-natural-sort position relative to their neighbours: they are placed after the nearest preceding dated photo in filename order, or at the start.
  - `analyzePhotos(projectId, photos, choice: ModelChoice, progress, opts?: { batchSize?: number /*12*/; concurrency?: number /*3*/ }): Promise<PhotoAnalysis[]>`
- Behaviour:
  - Locally-detected duplicates are not sent to the model. They get `duplicateOf` set and a copy of the keeper's analysis.
  - Each batch sends thumbs labelled `photo:<id>`, plus a text table of id, takenAt, gps and dimensions.
  - The model returns `{ photos: PhotoAnalysis[] }`, which is validated with zod. `extraCheck` ensures every id in the batch is present.
  - A batch failing after retries gives its photos a default analysis (`heroScore .3`, `focal .5/.5`, qualities `.5`, `isDefault: true`, description `""`), and the run continues.
  - `analysis.json` is saved at the end.
- `ANALYZE_SYSTEM` must ask for grounded descriptions, focal points on faces and subjects, honest quality scores, and within-batch near-duplicates. It must say: never guess names.

- [ ] **Step 1: Write failing tests (using the fake/stub adapter):**
  - 30 photos with batchSize 12 make 3 calls, and concurrency never exceeds 3 (instrument the stub).
  - A dHash duplicate pair sends only one of the two to the model, and the other gets `duplicateOf`.
  - A batch whose adapter always throws gives 12 default analyses, and the function still resolves with 30 results (Review Focus #2).
  - Progress `done` reaches `total`.
  - `orderPhotos` on a mix of dated and undated photos (`IMG_0003` undated between `IMG_0002` (Day 1) and `IMG_0004` (Day 2)) puts the undated photo between them. An all-undated set comes out in natural filename order (`IMG_2.jpg` before `IMG_10.jpg`) (Review Focus #1).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: stage 1 photo understanding with batching and dedupe`.

### Task 9: Stage 2 — book planning and the build job

**Files:**
- Create: `src/server/pipeline/plan.ts`
- Modify: `src/server/pipeline/prompts.ts` (`PLAN_SYSTEM`, `planUser(...)`), `src/server/index.ts`
- Test: `tests/server/pipeline/plan.test.ts`, `tests/server/build.route.test.ts`

**Interfaces:**
- `planBook(input: { photos: PhotoMeta[] /*ordered*/; analyses: PhotoAnalysis[]; note: string; name: string; target: number; print: PrintSettings }, choice: ModelChoice): Promise<PlanDraft>`
  - It calls `generateValidated(…, PlanDraftSchema, { extraCheck: d => validatePlan(d, ctx).errors })`, then applies `repairPlan` to the result.
  - If generation throws `AiError`, it falls back to `repairPlan` on a skeletal draft: all good photos in order, layouts cycled, the first hero as the cover. Both branches end in a valid draft.
- The `PLAN_SYSTEM` prompt contains:
  - the layout catalogue (generated from `LAYOUTS`, with slot counts, orientation preferences and full-page flags)
  - the themes and cover templates
  - the rhythm rules: no layout more than 2× in a row, a hero or full-page roughly every 4–6 pages, chapter openers at day/place changes, and portrait/landscape matched to slots
  - the caption rules: sparse (about 1 per 3 pages), specific, grounded, no clichés or emoji, names from the note only at group level, never "Making memories"
  - the exact target page count
  - "photos under 200 DPI for full page", given as a list of ids computed beforehand with `effectiveDpi`
  - panorama spreads: only photos whose subject focal point is outside the central 15 % (to keep faces out of the gutter)
  - the title rules: short, evocative and specific to the place/people/moment, plus a subtitle and dateline from the EXIF range, or null
- `buildBook(projectId, opts: { adjust: number; models: Record<Job, ModelChoice> }): Promise<Book>`: dedupe → analyze → good photos (not a duplicate, `quality.sharpness ≥ .35`, not `isDefault`, or all photos if that leaves fewer than 20) → `pageTarget` → `planBook` → `draftToBook`.
  - On a rebuild, any existing page with `userEdited: true` is kept at its index, and the cover is kept if `cover.userEdited`. Photos on kept pages are excluded from planning.
  - It sets `provenance.understand` and `provenance.plan` and saves.
- Routes:
  - `POST /api/projects/:id/build` with `{ adjust, models }` returns 202 and starts the job.
  - `GET /api/projects/:id/job` returns the `JobProgress`.
  - `GET /api/projects/:id/estimate?job=understand|plan` returns `{ usd }`, using `estimateCostUsd` with about 1,200 input tokens per thumbnail.

- [ ] **Step 1: Write failing tests:**
  - With the fake provider and 40 photos, `buildBook` gives a book where `validatePlan`-equivalent invariants hold: even page count = `pageTarget(good)`, every slot filled, and placed + unused = all photos.
  - A stub whose plan has errors on the first call and is valid on the second: the second request contains the validator's error lines.
  - An always-failing plan provider still produces a valid book (Review Focus #2).
  - 12 photos give 20 pages and no empty slots (Review Focus #3).
  - A rebuild after marking page 5 `userEdited` keeps page 5 identical.
  - The provenance records the provider and model.
  - Route: POST build → poll job until `phase === 'done'` (fake provider) → GET project has pages.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Real-model check.** With a real key and about 30 of the user's own photos, run the build through `curl` and read the titles and captions. They should be specific, not generic. Adjust the prompt wording if they read as generic. Note any prompt changes in the commit.
- [ ] **Step 6: Commit** `feat: stage 2 book planning and build job`.

### Task 10: Redo page and suggest titles

**Files:**
- Create: `src/server/pipeline/redo.ts`
- Modify: `prompts.ts`, `index.ts`
- Test: `tests/server/pipeline/redo.test.ts`

**Interfaces:**
- `redoPage(book: Book, pageId: PageId, ctx: { photos; analyses }, choice: ModelChoice): Promise<Page>`
  - The model sees the 2 pages on either side, the photos currently on the page, and up to 20 unused candidates. It returns one `{ layout, photoIds, text, chapterTitle }`, which is validated against the layout's slot count and ids.
  - Throws `409 "page was edited by you"` if `userEdited`, unless `force: true` is passed.
  - The route applies it, and photos that left the page go to `unused`.
- `suggestTitles(book, ctx, choice): Promise<{ title: string; subtitle: string }[]>` returns 5 suggestions.
- Routes:
  - `POST /api/projects/:id/pages/:pageId/redo` with `{ force?: boolean }` returns the Book
  - `POST /api/projects/:id/titles` returns `{ suggestions }`

- [ ] **Step 1: Write failing tests (stub adapter):**
  - `redoPage` returns a page with a layout from `LAYOUTS` and the right slot count.
  - Neighbouring pages are unchanged.
  - A `userEdited` page without `force` gives a 409.
  - `suggestTitles` returns exactly 5, each with a non-empty title.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: redo single page and title suggestions`.

---

## Milestone 3 — Web app

### Task 11: Web shell, Home and Create

**Files:**
- Create: `vite.config.ts` (proxy `/api` → `:5174`, `@tailwindcss/vite` plugin, `@` alias → `src/web`), `index.html`, `components.json`, `src/web/index.css`, `src/web/lib/utils.ts`, `src/web/components/ui/*`, `src/web/main.tsx`, `App.tsx`, `api.ts`, `fonts.css`, `routes/Home.tsx`, `routes/Create.tsx`
- Test: `tests/web/Create.test.tsx`

**Interfaces:**
- `api.ts` holds typed wrappers for every route in Tasks 5–10: `createProject`, `listProjects`, `getBook`, `putBook`, `uploadPhotos(id, files, onProgress)`, `getProviders`, `startBuild`, `getJob`, `estimate`, `redoPage`, `suggestTitles`. Tasks 14–17 add the rest.
- Routes: `/` Home, `/new` Create, `/book/:id` Editor (a placeholder until Task 13), and `/print/:id/:kind` (Task 17).
- `fonts.css` imports every `BUNDLED_FONTS` family through `@fontsource`, plus Noto Sans Devanagari and Noto Color Emoji.
- Create screen:
  - a drop zone (also accepts `.heic`)
  - the photo count and thumbnails
  - trip name and an "Anything to tell the AI?" textarea
  - "Book length: fewer ← → more", mapped to `adjust` −3…+3, showing the computed page count
  - a compact model picker per job (from `getProviders`, with disabled entries shown together with their `disabledReason`)
  - the cost estimate
  - **Make my book**, then a progress view that polls `getJob` every 1 s and shows `phase`, `done/total` and the message, then navigates to `/book/:id` when done

- [ ] **Step 0: Set up Tailwind + shadcn.**
  - Install `tailwindcss @tailwindcss/vite`.
  - Run `npx shadcn@latest init` (Vite, aliases at `@/`).
  - Add the components listed in File Structure with `npx shadcn@latest add …`.
  - Set the theme tokens in `index.css` (warm neutral palette, per frontend-design).
  - In `tests/web/setup.ts`, polyfill `ResizeObserver`, `PointerEvent`, `hasPointerCapture` and `scrollIntoView` for Radix under jsdom.
- [ ] **Step 1: Write a failing test.** Mock `api`. Render Create, drop 3 files, type a note, click "Make my book". `uploadPhotos` and `startBuild` are called with the note and the default models. A disabled art provider shows its reason text.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Load the `frontend-design` skill first. The app's own chrome should be calm and warm, with the photos as the hero.
- [ ] **Step 4: Run.** Expected: PASS. Then run `npm run dev` with `AI_FAKE=1` and create a book end to end in the browser.
- [ ] **Step 5: Commit** `feat: web shell, home and create flow`.

### Task 12: Page and spread rendering

**Files:**
- Create: `src/web/book/PageView.tsx`, `SpreadView.tsx`, `CoverView.tsx`, `src/web/book/units.ts`
- Test: `tests/web/PageView.test.tsx`

**Interfaces:**
- `PageView({ book, page, side: 'left' | 'right', mode: 'screen' | 'print', scale?: number, photoUrl: (id, size: 'thumb' | 'preview' | 'original') => string, overlays?: boolean })`
  - It lays out in **mm**, using CSS `width: calc(var(--mm) * N)`, where `--mm` is `1mm` in print mode and a scale factor on screen.
  - Print mode renders the bleed box (`trim + 2·bleed`). Screen mode renders the bleed box clipped to trim, and `overlays` shows the bleed, safe and gutter guides.
  - Slots use `object-fit: cover; object-position: focalX% focalY%; transform: scale(zoom)`.
  - The gutter side is computed from `side`.
  - Panorama pages render their half of the shared photo (left = 0–50 %, right = 50–100 %, with continuous bleed).
  - Text uses the theme fonts via `fontStack` and the theme caption style.
  - Print mode uses the `original` images, screen mode the `thumb` images, and the preview export uses `preview`. The 1600 px variant is added in Task 17.
- `SpreadView({ book, spread: [Page|null, Page|null], ... })`
- `CoverView({ book, mode, part: 'sheet' | 'front', overlays? })`
  - It renders the `coverSheet` geometry with the back, spine and front panels, the background types (photo, art, color with a CSS linen/cloth texture, collage), and the text layers positioned by panel fractions.
  - The back panel renders `cover.backPhotoId`, if set, as a small framed photo above the back text layer.
  - Spine text is rotated 90°. It is hidden if `!spineTextVisible`, and shrunk to fit the spine height (font-size reduced until `scrollHeight <= panel height`).
- `DpiBadge` comes from `units.ts`: it shows on a slot when `effectiveDpi < 200`.

- [ ] **Step 1: Write failing tests:**
  - A print-mode `full-bleed` page's root has width `215.55mm`.
  - A screen-mode left page puts the gutter guide on its right edge.
  - A slot with focal (.2, .8) gets `object-position: 20% 80%`.
  - A 1600×1200 photo in `full-bleed` renders a `DpiBadge`, and a 4000×3000 photo doesn't.
  - CoverView with 20 pages (spine 5.5 mm) renders no spine text.
  - A title "लद्दाख की यादें" renders in an element whose font-family includes `Noto Sans Devanagari` (Review Focus #5).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Load the `frontend-design` skill, and tune the layouts and themes visually here using the fake book plus a real-photo book.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: print-faithful page, spread and cover rendering`.

### Task 13: Editor

**Files:**
- Create: `src/web/book/useBook.ts`, `src/web/routes/Editor.tsx`, `src/web/editor/PageStrip.tsx`, `Tray.tsx`, `LayoutPicker.tsx`, `PageInspector.tsx`, `CropDrag.tsx`
- Test: `tests/web/useBook.test.ts`, `tests/web/Editor.test.tsx`

**Interfaces:**
- `useBook(id): { book: Book | null; apply: (op: (b: Book) => Book) => void; undo(); redo(); saving: 'idle' | 'saving' | 'saved' | 'error'; replace(b: Book) }`
  - It wraps the Task 3 ops.
  - It debounces `putBook` by 800 ms and flushes on `beforeunload` (with `navigator.sendBeacon`, or a `fetch` with `keepalive`).
  - The undo stack holds 50 entries.
- Editor layout (see the spec's Screens sketch):
  - top bar: theme dropdown, a "Cover" button (Task 14), spread navigation, the saving indicator, and the Export buttons (Task 17)
  - a central `SpreadView` with overlays
  - a right `PageInspector`: `LayoutPicker` (thumbnails of all 12 layouts, with single-photo ones first), text fields for the layout's `textFields`, "Redo this page" (disabled and labelled when the page is `userEdited`, with "Redo anyway" asking for confirmation inline, not through `confirm()`), and "Delete spread"
  - a bottom `PageStrip` (drag to reorder via `movePage`)
  - a `Tray` of unused photos
- Drag a tray photo onto a slot → `setSlotPhoto`. Drag a slot onto a slot → swap. Each photo's context menu has "Give this its own page" → `giveOwnPage`.
- `CropDrag`: dragging inside a slot changes focal, the scroll wheel or a slider changes zoom (1–3), and the DPI badge updates live.

- [ ] **Step 1: Write failing tests:**
  - `useBook`: `apply` updates the state, and `putBook` is called once after 800 ms for 3 rapid applies. `undo` restores the prior book.
  - Editor (api mocked):
    - Choosing `full-bleed` in the LayoutPicker makes the page show 1 slot.
    - "Give this its own page" on a tray photo raises the page count by 2.
    - Typing into the caption updates the rendered caption.
    - The Redo button on a `userEdited` page shows "Redo anyway".
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Use native HTML5 drag-and-drop or `@dnd-kit/core` (the implementer chooses).
- [ ] **Step 4: Run.** Expected: PASS. Then manually edit a fake book, refresh the page, and check the edits persist.
- [ ] **Step 5: Commit** `feat: book editor with drag/drop, layouts, crop, autosave`.

### Task 14: Cover designer (fully customisable)

**Files:**
- Create: `src/web/cover/CoverDesigner.tsx`, `TextLayerPanel.tsx`, `BackgroundPanel.tsx`
- Modify: `Editor.tsx` (the "Cover" button opens the designer)
- Test: `tests/web/CoverDesigner.test.tsx`

**Interfaces:**
- `CoverDesigner({ book, apply })` shows a large `CoverView` (sheet view, with toggles for "front only" and guides showing the trim, bleed/wrap, safe zone and spine folds).
- Template picker (4): applying a template replaces the background and the default layers. If the user has edited the text layers, it asks inline "Keep my text?", and the default is to keep it.
- `BackgroundPanel`: Photo (choose from all photos, with crop drag), AI artwork (opens the Task 15 panel), Colour (picker, theme swatches, the linen/cloth texture toggle) and Collage (pick 3–6 photos).
- `TextLayerPanel`: for the selected layer, edit:
  - the text (multiline)
  - the font (`BUNDLED_FONTS` dropdown, previewed in its own face)
  - size (pt), weight, italic, letter spacing, line height, case
  - colour, chosen from a picker, theme colours, or 5 colours sampled from the background image (average colours of a 3×3 grid of a downscaled canvas, the 5 most distinct)
  - alignment, shadow, outline, band
  - visibility
  - "Add text" and "Delete layer"
- Direct manipulation: click to select a layer on the canvas, drag to move it (updates `x/y`), and resize it with the right-edge handle (updates `w`). While dragging, a layer snaps to its panel's centre lines and the safe zone.
- "Suggest titles" calls `suggestTitles` and shows 5 chips; clicking one sets the title and subtitle layer texts.
- Every change goes through `updateTextLayer` or `setCover`, so `cover.userEdited = true`.

- [ ] **Step 1: Write failing tests:**
  - Selecting the title layer and changing the font to "Playfair Display", the size to 48 and the case to upper updates the rendered title's computed style.
  - Dragging the title by (+20 px, 0) changes `x`.
  - A suggestion chip sets the title text.
  - "Add text" adds a `custom` layer.
  - Switching the background to Colour/linen renders the texture class.
  - Typing a 70-character title keeps the spine text inside the spine panel's bounds (Review Focus #5).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Load the `frontend-design` skill.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: fully customisable cover designer`.

### Task 15: AI cover artwork

**Files:**
- Create: `src/server/pipeline/coverArt.ts`, `src/web/cover/CoverArtPanel.tsx`
- Modify: `providers/openai.ts`, `providers/gemini.ts` (add `images`), `prompts.ts` (`ART_PROMPT_SYSTEM`), `index.ts`, `api.ts`
- Test: `tests/server/pipeline/coverArt.test.ts`, extend `tests/server/ai/adapters.test.ts`

**Interfaces:**
- Adapter `images(model, req)`:
  - OpenAI: the image generation endpoint, or the image edit endpoint when `req.source` is set. Base64 output.
  - Gemini: an image-capable model via `generateContent`, with the source image as `inlineData` when present. Read the image parts from the response.
  - Both return `Buffer[]` of length `req.count` (loop if the API caps `n`).
- `ART_STYLES = ['watercolour', 'vintage travel poster', 'line-art sketch', 'gouache painting', 'risograph print', 'paper-cut collage']`
- `suggestArtPrompt(book, analyses, mode, style, sourcePhotoId | null, choice: ModelChoice /* the plan model */): Promise<string>`
  - It writes a vivid, place-specific prompt.
  - The prompt includes "no text, no lettering", so the user's typography stays in control, and composition space for a title.
  - For `fromPhoto`, it says to keep the scene recognisable.
- `generateCoverArt(projectId, req: { mode; style; prompt; sourcePhotoId: PhotoId | null; count: 2 | 3 | 4 }, choice: ModelChoice): Promise<CoverArt[]>`
  - For `fromPhoto`, it sends the **thumbnail** (never the original) as `source`. If the chosen model lacks `imageEdit`, it throws `"This model can't restyle a photo — pick another or use From the trip"`.
  - It saves each output to `art/<id>.png`.
  - It upscales each to cover the front panel plus bleed and wrap at 300 DPI (`ceil((trim + 2·wrap)/25.4·300)` px square), using `sharp.resize({ kernel: 'lanczos3' })` followed by a mild `sharpen()`. The result is saved as `art/<id>@print.jpg` (q92) in `upscaledFile`.
  - It appends to `book.coverArts` (all generations are kept), sets `provenance.art`, and saves.
  - It runs as a `startJob(projectId, 'art', …)` job.
- Routes:
  - `POST /api/projects/:id/art/prompt` with `{ mode, style, sourcePhotoId }` returns `{ prompt }`
  - `POST /api/projects/:id/art` with `{ mode, style, prompt, sourcePhotoId, count }` returns 202 (poll the job)
  - `GET /api/projects/:id/art/:artId` with `?size=preview|print`
- `CoverArtPanel`:
  - mode toggle, style chips, source photo picker (fromPhoto)
  - the art prompt textarea, prefilled from `art/prompt` and editable
  - the art-model dropdown with its cost estimate
  - "Generate 3", then a progress view, then a grid of results plus a **History** of all past `coverArts`
  - clicking one sets `cover.background = { kind: 'art', artId }`
  - shown only when `jobOptions('art')` has an enabled entry; otherwise it shows "Add a Gemini or OpenAI key to enable AI artwork"

- [ ] **Step 1: Write failing tests:**
  - With the fake image provider, `generateCoverArt(count: 3)` gives 3 `CoverArt` entries with files present, and each upscaled file is ≥ `ceil((209.55 + 36)/25.4·300)` = **2,901 px** square.
  - `fromPhoto` passes a source of thumbnail size (≤ 1024 px), not the original.
  - A model without `imageEdit` plus `fromPhoto` throws the stated message.
  - The adapter tests check OpenAI and Gemini image request shapes with stub clients.
  - Generating twice gives `book.coverArts.length === 6`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS. Then do a real-key check with Gemini: restyle one of the user's photos as a watercolour and set it as the cover.
- [ ] **Step 5: Commit** `feat: optional AI cover artwork with upscaling and history`.

### Task 16: Settings — model switcher and print presets

**Files:**
- Create: `src/web/settings/SettingsPanel.tsx`
- Modify: `index.ts` (adds `GET /api/print-presets` and `PUT /api/print-presets`, which writes `config/print-presets.json`), `api.ts`, `Editor.tsx`
- Test: `tests/web/SettingsPanel.test.tsx`, `tests/server/presets.route.test.ts`

**Interfaces:**
- `SettingsPanel({ book, apply })` has two tabs:
  - **AI models:**
    - three rows (Photo understanding, Book planning & writing, Cover artwork), each a provider then model dropdown from `getProviders`, with disabled entries and reasons visible
    - the current `provenance` ("This book was planned with …")
    - changing a model writes `book.models` only, and helper text says "Applies to what you run next"
  - **Print:**
    - a preset dropdown, plus fields for every `PrintSettings` value (mm)
    - trim, chosen from 8.25 in / 10.25 in / custom
    - a live readout of spine width (`spineWidthMm`) and cover sheet size
    - "Save as preset…" (inline name field) and "Update preset"
    - changes write `book.print`
- `PUT /api/print-presets` validates the presets with zod (`PrintSettings[]`, unique names).

- [ ] **Step 1: Write failing tests:**
  - Changing the plan provider to deepseek sets `book.models.plan.provider === 'deepseek'` and leaves `pages` untouched.
  - Setting the spine override to 12 shows "Spine: 12 mm".
  - Saving a preset calls PUT with the new name.
  - The route rejects duplicate preset names with a 400.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: settings panel with model switcher and print presets`.

### Task 17: Export — print files and preview PDF

**Files:**
- Create: `src/web/routes/Print.tsx`, `src/server/export/render.ts`
- Modify: `index.ts`, `api.ts`, `Editor.tsx` (adds the "Export for print" and "Export preview PDF" buttons and a result dialog with "Open folder" and download links)
- Test: `tests/server/export.test.ts`, an integration test that launches the real Vite build and Playwright

**Interfaces:**
- `Print.tsx` at `/print/:id/:kind`, with kind `interior | cover | preview`:
  - It renders with `mode: 'print'`, no app chrome, and `@page { size: <w>mm <h>mm; margin: 0 }`.
    - interior: every page in sequence, each one a `PageView` at bleed size
    - cover: one `CoverView` sheet
    - preview: the cover front, then all spreads side by side at trim size, using thumbs above 1600 px (the `photoUrl` size `'preview'` serves a 1600 px variant generated on demand by the photo route)
  - It sets `window.__READY__ = true` after `document.fonts.ready` and every `<img>` has loaded (`img.decode()`).
  - Crop marks: when `cropMarks` is on, the page is extended by 10 mm per side, the trim lines are drawn as 0.25 pt black lines in the extension, and the page size grows to match.
- `exportBook(projectId, kind: 'print' | 'preview'): Promise<{ dir: string; files: string[] }>`
  - It launches Chromium, opens `http://localhost:<port>/print/...` (the server serves the built web app in production, and uses the Vite dev URL in dev via `WEB_ORIGIN`), waits for `__READY__`, and runs `page.pdf({ preferCSSPageSize: true, printBackground: true })`.
  - For `'print'` it writes `exports/<timestamp>/interior.pdf`, `cover.pdf` and `print-notes.txt`. The notes are the trim, bleed, page count, spine width, cover sheet size, colour "sRGB", the preset name, and a checklist: "Ask your shop: RGB OK? spine width? wrap allowance?".
  - For `'preview'` it writes `preview.pdf`.
  - It refuses with a 400 if `emptySlots(book).length > 0`, listing the pages.
- Routes:
  - `POST /api/projects/:id/export` with `{ kind }` returns `{ files: string[] }`
  - `GET /api/projects/:id/exports/:stamp/:file` downloads a file
  - `POST /api/projects/:id/exports/:stamp/reveal` runs `open <dir>` (macOS, local only)

- [ ] **Step 1: Write failing tests (pdf-lib reads the outputs, with the fake-provider book of 20 pages):**
  - `interior.pdf` has 20 pages, each **611.0 × 611.0 pt ±1** (215.55 mm).
  - `cover.pdf` has 1 page of `(36 + 419.1 + spine) mm × 245.55 mm` in pt ±1.
  - With `cropMarks` on, the interior pages are 235.55 mm.
  - `print-notes.txt` contains "Spine:" and "sRGB".
  - A book with an empty slot gives a 400 listing the page number.
  - The embedded images of a full-bleed page in `interior.pdf` have a pixel width of at least the original's (proving the originals were used, not the thumbs). Check the page's XObject image width with pdf-lib's low-level API.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Also run `npx playwright install chromium` and add it as a `postinstall` note in the README.
- [ ] **Step 4: Run.** Expected: PASS. Then manually open `interior.pdf` and `cover.pdf` from a real-photo book in Preview.app, check the fonts, bleed and spine, and compare against the editor.
- [ ] **Step 5: Commit** `feat: print-ready interior/cover export and preview PDF`.

### Task 18: End-to-end smoke test and README

**Files:**
- Create: `tests/e2e/smoke.spec.ts` (Playwright test runner, config `playwright.config.ts` starting `AI_FAKE=1 npm run dev`), `README.md`
- Test: `tests/e2e/smoke.spec.ts`

**Interfaces:** consumes everything above; produces nothing new.

- [ ] **Step 1: Write the e2e test:**
  1. Home → New
  2. Upload 25 fixture JPEGs (including 3 without EXIF and 1 HEIC fixture, if one can be checked in; otherwise skip HEIC here and rely on Task 5)
  3. Make my book → editor visible
  4. Change one page to `full-bleed`
  5. Edit the cover title to "Goa, Finally" in Playfair Display 54 pt
  6. Reload → the title persists
  7. Export for print → the response lists `interior.pdf` and `cover.pdf`
- [ ] **Step 2: Run** `npx playwright test`. Expected: PASS. Fix whatever breaks in the owning task's files.
- [ ] **Step 3: Write `README.md`:**
  - setup (`npm i`, `npx playwright install chromium`, `.env` keys and which ones enable what)
  - `npm run dev`
  - where projects and exports live
  - what to hand the print shop and the questions to ask them
  - how to add a model to `config/models.json`
- [ ] **Step 4: Run the full suite** with `npm test && npx playwright test`. Expected: all pass.
- [ ] **Step 5: Commit** `test: end-to-end smoke; docs: README`.
