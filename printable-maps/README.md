# Mitten Coldwater — Printable River Field Maps Pipeline

Automated hygiene verification and dual-format (**11×17" Tabloid** + **8.5×11" US Letter**) PDF generator for ready-to-sell Michigan trout stream field maps.

## 1-Line Commands (You, Antigravity, or Hermes)

### Export & Verify a Single River
```bash
npm run test:printable -- --river south-branch-kalamazoo
```

### Batch Export & Verify Every River in `printable-maps/rivers/`
```bash
npm run test:printable -- --all
```

### Reuse an Already-Running Preview Server (Optional)
```bash
VITE_PREVIEW_URL=http://127.0.0.1:4173/mitten-coldwater/ npm run test:printable -- --river south-branch-kalamazoo
```

## What the Pipeline Checks Automatically
1. **Printable Data Hygiene (`?printable=1`):** Intercepts live browser requests and fails if any county private tax-parcel endpoint or Regrid parcel boundary tile fires.
2. **Brand Cleanliness:** Audits `document.title`, rendered text, and DOM HTML to ensure zero leftover third-party brand strings appear.
3. **2-Page Print Lock:** Exports both `<river>-11x17.pdf` and `<river>-letter.pdf` with `printBackground: true` and `0in` margins, then verifies each file starts with `%PDF-` and has **exact page count = 2** (fails loudly if layout spills onto page 3).
4. **Pre-Sale Audit:** Lists every `UNVERIFIED` field still present in `printable-maps/rivers/<river>.json` so nothing unverified goes to Payhip.

## Where to Find Output Artifacts
All generated artifacts are written to `printable-maps/out/`:
- `printable-maps/out/index.html` — Local visual dashboard with direct links to both PDFs, the clean map preview PNG, and Payhip readiness badges.
- `printable-maps/out/summary.json` — Machine-readable test/export summary for Hermes or CI automation.
- `printable-maps/out/<river>-11x17.pdf` — 2-page Tabloid Landscape print-ready PDF.
- `printable-maps/out/<river>-letter.pdf` — 2-page US Letter Landscape print-ready PDF.
- `printable-maps/out/<river>-map-preview.png` — Clean `?printable=1` map corridor screenshot.

## Adding a New River
1. Copy `printable-maps/rivers/south-branch-kalamazoo.json` to `printable-maps/rivers/<new-slug>.json`.
2. Fill in the river's FO-200 regulation rules, 4-season hatch chart, ranked Tier A/B/C public access GPS points, USGS gauge ID, and nearby shops.
3. Run `npm run test:printable -- --river <new-slug>` and inspect `printable-maps/out/index.html`.
