# AI Photobook — Design

Date: 2026-11-23
Status: Draft, awaiting approval

## Intent and the why

Trippal (trippal.in) sells printed travel photo albums. Customers upload photos, and a human designer lays out every page and sends a PDF preview about 3 days later. The user wants their own version in which **AI does the designer's job**. You drop in your trip photos, and within a few minutes you get a beautiful, memorable photobook with a strong cover, which you can tweak and then **save as a PDF**.

It is **for the user's personal use first**. It runs on their laptop. There are no accounts, payments or printing. It is a fresh product with its own name and look, not a copy of Trippal's branding.

"Memorable" is the bar. The book should feel like it was designed by someone who looked at every photo and understood the trip. It should not feel like photos poured into a grid.

## Goals

1. **Upload:** drag in a set of trip photos (JPEG, PNG and iPhone HEIC), from about 20 up to about 300.
2. **AI builds the whole book** in one pass, taking roughly 1–3 minutes for 100 photos:
   - It understands each photo: what is in it, its mood, its quality (blur and exposure), and the people and places in it.
   - It drops near-duplicates and weak shots, so the book keeps the best ones rather than all of them.
   - It orders the photos into a story, using EXIF date/time and GPS where they exist and the photo content otherwise, and groups them into **chapters** (days, places or moments).
   - It picks a layout for each page from a template library, varying the rhythm: some big hero pages and some quieter grids.
   - It writes a **book title and subtitle**, chapter titles, and short captions on some pages (not every photo).
   - It designs the **cover**: picks the best cover photo, the cover template and the typography.
   - It picks a **visual theme** (fonts, colours and paper tone) that fits the trip's mood.
3. **Preview:** flip through the book as two-page spreads in the browser, at true proportions.
4. **Edit what the AI got wrong** without starting over:
   - swap a photo in a slot, or drag it from a tray of unused photos
   - change a page's layout
   - edit any text (title, captions, chapter names)
   - reorder, add or delete pages
   - change the cover photo or cover style, and switch the theme
   - "Redo this page" asks the AI to redesign one page
5. **Save:**
   - **Export for print:** files a local print shop can turn into a **Trippal-style hardbound book** (see *Print output* below).
   - **Export preview PDF:** a lighter PDF laid out as spreads, for viewing on screen and sharing.
   - **Save project:** the book is saved to disk and can be reopened and edited later.

## Non-goals (for v1)

- Printing, ordering, payments, accounts, hosting or share links.
- Mobile layout. This is a desktop browser app.
- AI-generated artwork for interior pages. AI artwork is offered for the cover only (see *Cover designer*).
- Video, live photos, or photos pulled from Google Photos or iCloud.
- Collaborative editing.

## Anti-goals (failure even if it "works")

- **Looks templated or generic.** Same layout page after page, stock fonts, or everything centred in a grid.
- **Cheesy or invented captions.** Captions must not invent names, facts or events that are not visible or inferable. They should be short and specific, never "Making memories! ✨".
- **Bad crops.** Cutting off heads or faces, or cropping away the subject.
- **Blurry pages.** A low-resolution photo blown up to full-page bleed. The app avoids this, and warns when it can't.
- **Lost work.** Edits vanish on refresh or crash.

## Constraints

- Runs locally (`npm run dev` or similar) on macOS, in a modern Chrome-class browser.
- Supports **four AI providers: Anthropic Claude, Google Gemini, OpenAI and DeepSeek**, chosen with a model switcher (see *Model switcher*). The user supplies their own API keys in a local `.env`, and only providers with a key are offered. Keys never reach the browser.
- Privacy: only **downscaled copies** of photos (about 1024px on the long edge) plus EXIF date and coordinates are sent to the chosen provider. Full-resolution originals never leave the machine. No other external services by default.
- Cost target: well under US$1 per 100-photo book.
- Book format (v1): **hardbound, square 8.25 × 8.25 in** by default, with a 10.25 in option. Interior is 20–60 pages, always an even count. All print dimensions live in one print-settings object; nothing hard-codes a size.
- The user will print at a **local print shop** for now, and maybe an online print service later. Each shop's spec differs, so print settings must be editable, and a new "print profile" must be a config change, not a code change.

## Approaches considered

1. **Local browser app (chosen).** A web UI with live preview and editing, plus a small local server that holds the API key, calls Claude and renders the PDF. You can fix individual pages, which matters for "memorable".
2. **One-command script.** Point it at a folder and it writes a PDF. It is quickest to build, but there is no preview or editing, so any problem means a full rerun. Rejected because the details matter.
3. *(Dropped early.)* A hosted multi-user product like Trippal, with accounts, payments and print fulfilment. It is out of scope while this is for personal use.

The user picked **option 1**.

## The design

### Overall shape

```
Browser (React UI) ──HTTP──▶ Local server (Node) ──▶ Claude API
     │                           │
     │ photos uploaded once      ├─ stores project folder on disk
     └─ preview/edit book JSON   └─ renders PDF with headless Chromium
```

- **Frontend:** React + TypeScript (Vite). It renders pages with HTML/CSS from the book JSON. The same components are used for the on-screen preview and for the PDF, so what you see is what you get.
- **Local server:** Node + TypeScript. It receives uploads, makes thumbnails and EXIF reads, calls Claude, saves projects, and renders the PDF by loading a print route in headless Chromium (Playwright) at print size.
- **Storage:** `./projects/<project-id>/` holds `originals/`, `thumbs/`, `analysis.json` and `book.json`. Autosave runs on every edit, and the projects list is on the home screen.

### The book model (`book.json`)

A single JSON document is the source of truth. The AI produces it, the editor modifies it, and the renderer draws it.

- `theme`: theme id, plus any overrides.
- `cover`: template id, photo id, crop, title, subtitle, and optionally a date range or place line.
- `pages[]`: each page has a `layout` id, `slots[]` (photo id + crop/focal point), optional `text` fields (caption, chapter title, quote), and an optional `chapter` marker.
- `backCover`: a simple closing page.
- `unused[]`: photo ids left out, shown in the tray.

### AI pipeline (two stages)

1. **Photo understanding** (batched, about 10–20 thumbnails per call, run in parallel). For each photo it returns a description, setting/place guess, people count, mood tags, quality scores (sharpness, exposure, composition), a **focal point** for cropping, a "hero-worthiness" score, and the ids of near-duplicates within the batch. EXIF time, GPS and orientation are attached on the server.
2. **Book planning** (one call, text only, using the analyses from stage 1). It returns the full `book.json`: theme, cover, chapters, page-by-page layouts, photo placement and all text. It is constrained by the template list. Each layout declares its slot count and orientation preferences, plus rules: no layout repeated more than twice in a row, hero pages roughly every 4–6 pages, and portrait/landscape matched to slots.

Both stages use structured JSON output (tool use / schema) so results are validated, not parsed from prose. The server checks the plan: every photo id must exist, slot counts must match, and the page count must be even. Problems are fixed or the server asks the model again.

**"Redo this page"** sends the surrounding pages plus the candidate photos and asks for one new page.

The model for each stage comes from the model switcher below.

### Model switcher

The app's AI work is split into three **jobs**. Each job has its own provider and model dropdown, in a Settings panel and also on the Create screen:

| Job | What it does | Providers offered |
|---|---|---|
| **Photo understanding** | Stage 1: needs vision | Claude, Gemini, OpenAI. DeepSeek too, if the chosen DeepSeek model accepts images; otherwise it is greyed out with a reason. |
| **Book planning & writing** | Stage 2, "Redo this page", "Suggest titles", art prompts: text only | Claude, Gemini, OpenAI, DeepSeek |
| **Cover artwork** | Image generation and restyling | Gemini, OpenAI. Claude and DeepSeek can't generate images, so they are not listed. |

**Defaults:** Claude for understanding and planning, and Gemini for cover artwork.

**Built as one adapter per provider**, behind a common interface:
- `analyzePhotos`
- `planBook` (structured JSON)
- `generateText`
- `generateImage` / `editImage`

Each adapter declares its **capabilities**: vision, structured output and image generation. The UI only offers a provider for a job it can do.

**Model lists** come from a config file per provider, holding the model id, a display name and capabilities. New models can then be added without code changes.

**Structured output:** providers without reliable schema/tool support get a JSON-mode fallback plus the same server-side validation and retry. The plan validator is provider-neutral, so a weaker model produces errors that get fixed or retried, not a broken book.

**Recorded per project:** `book.json` records which provider and model made each stage, and the editor shows it ("planned with DeepSeek V…"). Each job also shows a rough cost estimate before running.

Switching models mid-project affects only what runs next ("Redo this page", new artwork, a rebuild). It never silently rewrites existing pages.

### Templates and themes

- **Layout library (about 12 to start):** full-bleed hero; hero with caption band; two-up (portrait pair); two-up (landscape stack); three-up asymmetric; four-grid; one large plus two small; photo with generous white margin and a caption; chapter opener (title + one photo); quote/text page; end page; and spread-wide panorama across two pages.
- **Cover templates (about 4):** full-bleed photo with title overlay; framed photo on a coloured cloth-like ground; title-first typographic cover with a small photo; and a collage cover.
- **Themes (about 4):** for example a warm film look (serif, cream paper), a clean modern look (sans-serif, white), a bold adventure look (heavy display type, dark accents) and a soft family look. Each theme sets fonts, colours, paper tone, margin scale and caption style. Fonts are bundled locally so the PDF is identical everywhere.
- **A single photo filling the whole page is always available:**
  - Any page can be switched to the full-bleed single-photo layout, or to the single photo with margin.
  - Any photo (on a page or in the tray) has a "Give this its own page" action, which inserts a new full-page spread for it. The book stays at an even page count.
  - A spread-wide option lets one photo span both pages.
  - When the user crops a full-page photo, the bleed and safe-zone guides are shown, and the low-DPI warning appears if the photo is too small for a full page.
- The builder should use the frontend-design approach to make these look distinctive. The templates are where "beautiful" lives.

### Cover designer (fully customisable)

The AI makes a first cover design, and from there the user controls everything. The cover is a small layered canvas with background, photo or artwork, shapes and text. It is not a fixed template: the cover templates are just starting arrangements of these layers.

**Cover background options**, switchable at any time:
1. One of the user's photos (the default, chosen by the AI).
2. **AI artwork**, which is optional and only made when the user asks for it. There are two modes:
   - **From my photo:** a chosen photo is restyled, for example as a watercolour, vintage travel poster, line-art sketch or gouache painting.
   - **From the trip:** new artwork is made from the trip's places and mood, for example "a vintage poster of Pangong Lake at dawn".

   The AI writes the art prompt from the trip analysis, and the user can edit the prompt, pick a style preset, and regenerate. Each generation returns about 2–4 options. All generated images are kept in the project, so you can go back to an earlier one.

   **Print quality:** image generators output about 1–2K pixels, but a hardbound front cover with bleed and wrap needs about 2,800 px at 300 DPI. Generated artwork is therefore upscaled (with the provider's upscaler or a local upscaler), and the low-DPI warning applies as usual.
3. A plain or textured colour, such as a cloth or linen look, for a title-first cover.

**Text is fully customisable.** Title, subtitle, a date/place line, spine text and back-cover text are separate text layers. Each one can be:
- edited freely, including line breaks
- moved by dragging and resized
- aligned
- given any bundled font
- set in size, weight, italic, letter-spacing, line-height, upper/title case, and colour (with picker, theme colours and colours sampled from the cover image)
- given an optional shadow, outline or background band for legibility
- shown or hidden

The user can also add extra text layers. "Suggest titles" asks the AI for about 5 alternative titles and subtitles to pick from.

**Guides:** the editor shows the trim, bleed, safe-zone and spine guides on the cover, so customised text never ends up in the fold or off the edge.

### Print output

"Export for print" writes a folder containing two PDFs plus a short `print-notes.txt` with sizes and page count, to hand to the shop:

1. **`interior.pdf`**
   - One page per PDF page, at trim size plus **3 mm bleed** on every side.
   - Page 1 is a right-hand page, and the even/odd pairing in the editor matches this, so spreads on screen equal spreads in the printed book.
   - A **safe zone** (about 6 mm inside the trim) is respected for text and faces.
   - A **gutter zone** at the inner edge keeps faces and text out of the fold. Panorama spreads are split into left and right halves, each with bleed, and the planner keeps faces away from the gutter.
   - Optional crop marks (off by default).
2. **`cover.pdf`**: one wrap-around sheet for case binding, laid out as back cover | spine | front cover.
   - It includes a **wrap allowance** (default about 18 mm) to fold around the boards.
   - The **spine** carries the book title when the spine is wide enough.
   - Spine width comes from the page count × a paper-thickness setting. It can be overridden, because the shop will tell you the real number.
   - The back cover gets a small photo or closing line from the AI plan.

**Print settings panel** (saved per project, with named presets such as "Local shop – 8.25 hardbound"):
- trim size, bleed, safe margin and gutter
- wrap allowance, paper thickness, and a spine-width override
- crop marks on/off

**Colour:** export is sRGB, which most Indian print shops accept for photo books. CMYK conversion (for example through Ghostscript and an ICC profile) is a later add-on for services that require it. It is not in v1.

All print files are rendered with images at their full original resolution, and text stays vector.

### Image handling

- HEIC is converted on upload. EXIF orientation is applied.
- Every slot computes its **effective DPI** for its print size. Below about 200 DPI the editor shows a warning badge, and the planner avoids putting low-res photos into full-bleed slots.
- Crops use the AI focal point by default (CSS `object-position`). The user can drag to re-crop within a slot.

### Screens

```
┌ Home ───────────────────────────┐   ┌ Editor ──────────────────────────────────────┐
│  [ + New photobook ]            │   │ Theme ▾  Cover  │  ◀  Spread 3–4 of 32  ▶    │
│  Recent:  Goa 2026 · Ladakh     │   │ ┌─────────┬─────────┐   Page: layout ▾       │
└─────────────────────────────────┘   │ │  photo  │ ▢ ▢     │   [Redo this page]     │
┌ Create ─────────────────────────┐   │ │  hero   │ ▢ ▢     │   Caption: ______      │
│  Drop photos here (or browse)   │   │ └─────────┴─────────┘                        │
│  Trip name (optional) ______    │   │ Page strip: ▭▭▭▭▭▭▭▭▭▭▭▭▭▭▭                  │
│  Anything to tell the AI? ____  │   │ Unused photos tray: ▫▫▫▫▫▫▫                  │
│  [ Make my book ]               │   │                [Save project] [Save PDF]     │
│  progress: analysing 48/112…    │   └──────────────────────────────────────────────┘
└─────────────────────────────────┘
```

The optional "Anything to tell the AI?" note (for example "our honeymoon, the kids are Aarav and Meera") gives the AI names and context it can't see in the photos. It is the only way real names enter captions.

## Decided by the user

- Personal use first, as a simple app that saves a PDF.
- A browser app with preview and editing (option 1).
- Trippal-style hardbound books, printed at a local print shop for now, possibly an online print service later.
- An optional AI-generated artwork cover.
- Fully customisable title and cover text.
- A single photo can fill a whole page whenever the user wants.
- A model switcher across Google Gemini, Claude, DeepSeek and OpenAI.

## My calls (please check)

- React + Vite frontend, Node server, Playwright for PDF rendering.
- There is a model switcher per job across Claude, Gemini, OpenAI and DeepSeek. The defaults are Claude for photos and planning, and Gemini for cover art. Only thumbnails are sent, and the user's own keys are used.
- DeepSeek is offered for photo understanding only if the model accepts images. Claude and DeepSeek aren't offered for artwork, because they can't make images.
- 8.25 in square by default (10.25 in option), 20–60 pages.
- Print export is a separate interior PDF plus a wrap-around cover PDF, in sRGB, with editable print settings. CMYK comes later.
- **Page count:** the AI proposes a length from the number of good, non-duplicate photos (aiming for an average of about 2–3 photos per page). The user can change it with a "more pages / fewer pages" control before or after generation, and the planner then culls or keeps photos to fit.
- **Names:** names from the user's note appear only at group level ("Aarav and Meera at the beach"). The AI never assigns a name to a specific face. Every caption can be edited.
- **Manual edits are protected:** any page or text the user edits is flagged `userEdited`, and "Redo this page" or a rebuild never overwrites it. Adding photos to an existing book is deferred to a later version.
- **Near-duplicates** are caught across the whole set with a local perceptual hash before the AI step. Stage 1 batching only refines this.
- The cover is a layered, fully customisable canvas. AI artwork is optional and cover-only, with both "from my photo" and "from the trip" modes, an editable prompt, several options per generation, and upscaling for print.
- Captions are sparse and grounded, and names come only from the user's note.
- Projects are saved as folders in `./projects/`, with autosave.

## Left to the builder

- Exact libraries (EXIF, HEIC conversion, drag-and-drop, state management).
- Exact prompt wording, batch sizes and concurrency.
- Specific fonts, colours and template visuals within the theme descriptions above.
- Testing approach (planner validation logic and the book-JSON reducers are the obvious unit-test targets).
