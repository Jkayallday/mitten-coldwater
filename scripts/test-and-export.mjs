#!/usr/bin/env node
/**
 * Mitten Coldwater — Automated Printable Hygiene Test & Dual-Format PDF Export Pipeline
 *
 * Usage:
 *   npm run test:printable -- --river south-branch-kalamazoo
 *   npm run test:printable -- --all
 *
 * Environment variables:
 *   VITE_PREVIEW_URL  Optional existing app server URL (skips spinning up a local static server for dist/)
 *   PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH  Optional custom Chromium/Chrome binary path
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import QRCode from 'qrcode';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const PRINTABLE_DIR = path.join(ROOT_DIR, 'printable-maps');
const RIVERS_DIR = path.join(PRINTABLE_DIR, 'rivers');
const OUT_DIR = path.join(PRINTABLE_DIR, 'out');
const TEMPLATE_FILE = path.join(PRINTABLE_DIR, 'river-sheet-template.html');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.pdf': 'application/pdf',
};

/**
 * Known Michigan county private tax-parcel hosts & Regrid tile patterns that MUST NEVER
 * fire when `?printable=1` data-hygiene mode is active.
 */
const FORBIDDEN_PRINTABLE_URL_PATTERNS = [
  /Regrid_Nationwide_Parcel_Boundaries/i,
  /gis\.kentcountymi\.gov/i,
  /gis\.miottawa\.org/i,
  /gis\.emmetcounty\.org/i,
  /gis\.kalcounty\.com/i,
  /gis\.battlecreekmi\.gov/i,
  /gis\.allegancounty\.org/i,
  /gisservices\.oakgov\.com/i,
  /TaxParcel|County.*Parcel|AllParcels|Parcels_PublicViewer|ParcelsPublicView/i,
];

const FORBIDDEN_BRAND_REGEX = /trout\s*routes|troutroutes|\bonx\b/i;

function parseArgs(argv) {
  const args = { river: null, all: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--all') {
      args.all = true;
    } else if (token === '--river' && argv[i + 1]) {
      args.river = argv[i + 1].replace(/\.json$/i, '');
      i += 1;
    } else if (token.startsWith('--river=')) {
      args.river = token.slice('--river='.length).replace(/\.json$/i, '');
    }
  }
  return args;
}

function listAllRiverSlugs() {
  if (!fs.existsSync(RIVERS_DIR)) return [];
  return fs
    .readdirSync(RIVERS_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/i, ''))
    .sort();
}

function startStaticServer(mountMap) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        let pathname = decodeURIComponent(reqUrl.pathname);

        let matchedMount = null;
        for (const mount of mountMap) {
          if (pathname === mount.prefix || pathname.startsWith(mount.prefix + '/') || mount.prefix === '') {
            if (!matchedMount || mount.prefix.length > matchedMount.prefix.length) {
              matchedMount = mount;
            }
          }
        }

        if (!matchedMount) {
          res.statusCode = 404;
          res.end('Not Found');
          return;
        }

        let relPath = matchedMount.prefix
          ? pathname.slice(matchedMount.prefix.length)
          : pathname;
        if (!relPath || relPath === '/') {
          relPath = '/index.html';
        }

        const safeRel = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
        let filePath = path.join(matchedMount.dir, safeRel);

        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          if (matchedMount.spaFallback) {
            filePath = path.join(matchedMount.dir, 'index.html');
          } else {
            res.statusCode = 404;
            res.end('Not Found');
            return;
          }
        }

        const ext = path.extname(filePath).toLowerCase();
        res.statusCode = 200;
        res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
        fs.createReadStream(filePath).pipe(res);
      } catch (err) {
        res.statusCode = 500;
        res.end(String(err));
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

function resolveChromiumExecutable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const candidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

function inspectPdfBuffer(buf) {
  const header = buf.subarray(0, 5).toString('ascii');
  const startsWithPdf = header === '%PDF-';
  const raw = buf.toString('latin1');
  const pageMatches = raw.match(/\/Type\s*\/Page\b(?!s)/g);
  const pageCount = pageMatches ? pageMatches.length : 0;
  return {
    startsWithPdf,
    byteLength: buf.byteLength,
    pageCount,
  };
}

function findUnverifiedFields(obj, prefix = '') {
  const found = [];
  if (typeof obj === 'string') {
    if (/UNVERIFIED/i.test(obj)) {
      found.push({ path: prefix || '(root)', value: obj });
    }
    return found;
  }
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => {
      found.push(...findUnverifiedFields(item, `${prefix}[${idx}]`));
    });
    return found;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      const nextPrefix = prefix ? `${prefix}.${k}` : k;
      found.push(...findUnverifiedFields(v, nextPrefix));
    }
  }
  return found;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function writeDashboardHtml(summary) {
  const rows = summary.rivers
    .map((r) => {
      const hygieneBadge = r.hygieneCheck.passed
        ? '<span class="badge pass">PASS</span>'
        : '<span class="badge fail">FAIL</span>';
      const pdf11Badge =
        r.pdfs.tabloid11x17.valid && r.pdfs.tabloid11x17.pageCount === 2
          ? `<span class="badge pass">PASS (2 pg · ${formatBytes(r.pdfs.tabloid11x17.bytes)})</span>`
          : `<span class="badge fail">FAIL (${r.pdfs.tabloid11x17.pageCount} pg)</span>`;
      const pdfLetterBadge =
        r.pdfs.letter.valid && r.pdfs.letter.pageCount === 2
          ? `<span class="badge pass">PASS (2 pg · ${formatBytes(r.pdfs.letter.bytes)})</span>`
          : `<span class="badge fail">FAIL (${r.pdfs.letter.pageCount} pg)</span>`;
      const unverifiedBadge =
        r.unverifiedFields.length === 0
          ? '<span class="badge pass">READY FOR PAYHIP</span>'
          : `<span class="badge warn">${r.unverifiedFields.length} UNVERIFIED FIELD${r.unverifiedFields.length === 1 ? '' : 'S'}</span>`;

      const unverifiedList =
        r.unverifiedFields.length > 0
          ? `<ul class="unverified-list">${r.unverifiedFields
              .map((u) => `<li><code>${escapeHtml(u.path)}</code>: ${escapeHtml(u.value)}</li>`)
              .join('')}</ul>`
          : '<p class="muted">All access points and gauge references verified.</p>';

      return `
      <section class="card">
        <div class="card-head">
          <div>
            <h2>${escapeHtml(r.title)}</h2>
            <div class="muted">Slug: <code>${escapeHtml(r.slug)}</code> · DNR Regs Verified: <strong>${escapeHtml(r.lastVerifiedYear)}</strong> · App Title: <code>${escapeHtml(r.hygieneCheck.documentTitle)}</code></div>
          </div>
          <div>${unverifiedBadge}</div>
        </div>

        <div class="links-row">
          <a class="btn primary" href="./${encodeURIComponent(path.basename(r.pdfs.tabloid11x17.file))}" target="_blank">11×17&quot; Tabloid PDF</a>
          <a class="btn primary" href="./${encodeURIComponent(path.basename(r.pdfs.letter.file))}" target="_blank">8.5×11&quot; Letter PDF</a>
          <a class="btn" href="./${encodeURIComponent(path.basename(r.mapPreviewPng))}" target="_blank">11×17 Map PNG</a>
          <a class="btn" href="./${encodeURIComponent(path.basename(r.mapPreviewLetterPng))}" target="_blank">Letter Map PNG</a>
          <a class="btn" href="${escapeHtml(r.livePrintableUrl)}" target="_blank">Live ?printable=1 Preview</a>
        </div>

        <div class="checklist">
          <div><strong>Printable Hygiene Check (0 County Parcels / 0 Old Brand / 0 App Chrome):</strong> ${hygieneBadge}</div>
          <div><strong>11×17&quot; Tabloid PDF (Exact 2 Pages):</strong> ${pdf11Badge}</div>
          <div><strong>US Letter PDF (Exact 2 Pages):</strong> ${pdfLetterBadge}</div>
          <div><strong>Payhip Commercial Readiness:</strong> ${unverifiedBadge}</div>
        </div>

        <div class="preview-grid">
          <div>
            <h3>Clean Map-Only Corridor Preview (Z${r.capturedTabloid?.zoom ? r.capturedTabloid.zoom.toFixed(1) : '?'})</h3>
            <img src="./${encodeURIComponent(path.basename(r.mapPreviewPng))}" alt="${escapeHtml(r.title)} Map Preview" />
          </div>
          <div>
            <h3>Pre-Sale Verification Checklist</h3>
            ${unverifiedList}
          </div>
        </div>
      </section>`;
    })
    .join('\n');

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Mitten Coldwater — Printable PDF Export Dashboard</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; margin: 0; padding: 24px; background: #f1f5f9; color: #0f172a; }
      .wrap { max-width: 1120px; margin: 0 auto; }
      header { background: #0f2d24; color: #f8fafc; padding: 18px 22px; border-radius: 12px; margin-bottom: 18px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; }
      header h1 { margin: 0; font-size: 20px; }
      .muted { color: #64748b; font-size: 13px; }
      .card { background: #ffffff; border: 1px solid #cbd5e1; border-radius: 12px; padding: 18px; margin-bottom: 18px; }
      .card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
      .card-head h2 { margin: 0 0 4px 0; font-size: 18px; }
      .links-row { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0; }
      .btn { display: inline-block; padding: 8px 14px; border-radius: 8px; border: 1px solid #cbd5e1; background: #f8fafc; color: #0f172a; text-decoration: none; font-weight: 700; font-size: 13px; }
      .btn.primary { background: #0f3d2e; color: #ffffff; border-color: #0f3d2e; }
      .checklist { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 8px; padding: 12px; background: #f8fafc; border-radius: 8px; border: 1px solid #e2e8f0; font-size: 13px; }
      .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 800; }
      .badge.pass { background: #dcfce7; color: #166534; }
      .badge.warn { background: #fef3c7; color: #92400e; }
      .badge.fail { background: #fee2e2; color: #991b1b; }
      .preview-grid { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 16px; margin-top: 14px; align-items: start; }
      .preview-grid img { width: 100%; border-radius: 8px; border: 1px solid #cbd5e1; }
      .preview-grid h3 { margin: 0 0 8px 0; font-size: 13px; text-transform: uppercase; letter-spacing: 0.05em; color: #0f3d2e; }
      .unverified-list { margin: 0; padding-left: 18px; font-size: 12px; line-height: 1.5; }
      code { background: #f1f5f9; padding: 1px 4px; border-radius: 4px; font-size: 11px; }
    </style>
  </head>
  <body>
    <div class="wrap">
      <header>
        <div>
          <h1>Mitten Coldwater — Printable River PDF Pipeline</h1>
          <div style="font-size: 12px; opacity: 0.85; margin-top: 3px">
            Generated ${escapeHtml(summary.generatedAt)} · Overall Status: <strong>${summary.passed ? 'ALL CHECKS PASSED' : 'FAILED'}</strong>
          </div>
        </div>
        <a class="btn" href="./summary.json" target="_blank">View summary.json</a>
      </header>
      ${rows}
    </div>
  </body>
</html>`;

  fs.writeFileSync(path.join(OUT_DIR, 'index.html'), html, 'utf8');
}

async function captureCleanMapCorridor(browser, url, viewport, outPngPath) {
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
  });
  const page = await ctx.newPage();

  const forbiddenRequests = [];
  page.on('request', (req) => {
    const reqUrl = req.url();
    if (FORBIDDEN_PRINTABLE_URL_PATTERNS.some((rx) => rx.test(reqUrl))) {
      forbiddenRequests.push(reqUrl);
    }
  });

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('#trout-map-canvas', { timeout: 15000 });

  // Wait for MapLibre idle after bbox fitBounds + network tiles/streams to settle
  try {
    await page.waitForFunction(() => window.__MITTEN_MAP_IDLE === true, { timeout: 20000 });
  } catch {
    // Fallback settle if offline/throttled
  }
  await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(1200);

  const audit = await page.evaluate(() => {
    const title = document.title || '';
    const text = document.body?.innerText || '';
    const html = document.documentElement?.innerHTML || '';
    const chromeCount = document.querySelectorAll(
      'header, #map-nav-controls, #quick-toggle-parcels-btn, #parcel-status-pill, #bottom-nav-bar, .maplibregl-ctrl-scale',
    ).length;
    const captured = window.__MITTEN_CAPTURED_BOUNDS || null;
    return { title, text, html, chromeCount, captured };
  });

  await page.screenshot({ path: outPngPath, fullPage: false });
  await ctx.close();

  const brandLeaks = [];
  if (!/Mitten Coldwater/i.test(audit.title)) {
    brandLeaks.push(`document.title missing "Mitten Coldwater": ${audit.title}`);
  }
  if (FORBIDDEN_BRAND_REGEX.test(audit.title)) {
    brandLeaks.push(`document.title matched forbidden brand: ${audit.title}`);
  }
  if (FORBIDDEN_BRAND_REGEX.test(audit.text)) {
    const m = audit.text.match(FORBIDDEN_BRAND_REGEX);
    brandLeaks.push(`body.innerText matched forbidden brand: ${m?.[0]}`);
  }
  if (FORBIDDEN_BRAND_REGEX.test(audit.html)) {
    const m = audit.html.match(FORBIDDEN_BRAND_REGEX);
    brandLeaks.push(`DOM HTML matched forbidden brand: ${m?.[0]}`);
  }

  return {
    forbiddenRequests,
    brandLeaks,
    chromeCount: audit.chromeCount,
    documentTitle: audit.title,
    captured: audit.captured,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let slugs = [];
  if (args.all) {
    slugs = listAllRiverSlugs();
  } else if (args.river) {
    slugs = [args.river];
  } else {
    slugs = listAllRiverSlugs();
  }

  if (slugs.length === 0) {
    console.error('No river JSON files found in printable-maps/rivers/.');
    process.exit(1);
  }

  if (!fs.existsSync(DIST_DIR) && !process.env.VITE_PREVIEW_URL) {
    console.error('dist/ directory not found. Run `npm run build` first or set VITE_PREVIEW_URL.');
    process.exit(1);
  }
  if (!fs.existsSync(TEMPLATE_FILE)) {
    console.error(`Missing template: ${TEMPLATE_FILE}`);
    process.exit(1);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });

  const mounts = [
    { prefix: '/printable-maps', dir: PRINTABLE_DIR, spaFallback: false },
  ];
  if (fs.existsSync(DIST_DIR)) {
    mounts.push(
      { prefix: '/mitten-coldwater', dir: DIST_DIR, spaFallback: true },
      { prefix: '', dir: DIST_DIR, spaFallback: true },
    );
  }

  const localSrv = await startStaticServer(mounts);
  const appBaseUrl = (process.env.VITE_PREVIEW_URL || `${localSrv.baseUrl}/mitten-coldwater/`).replace(
    /\/?$/,
    '/',
  );
  const templateBaseUrl = `${localSrv.baseUrl}/printable-maps`;

  const executablePath = resolveChromiumExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  const riverResults = [];
  let overallPassed = true;

  try {
    for (const slug of slugs) {
      const jsonPath = path.join(RIVERS_DIR, `${slug}.json`);
      if (!fs.existsSync(jsonPath)) {
        throw new Error(`River config not found: ${jsonPath}`);
      }
      const riverConfig = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      const unverifiedFields = findUnverifiedFields(riverConfig);

      // -----------------------------------------------------------------------
      // 1. Generate scannable inline SVG QR code locally (zero external requests)
      // -----------------------------------------------------------------------
      const qrTargetUrl =
        riverConfig.usgsGauge?.liveUrl || 'https://www.michigan.gov/FishingGuide';
      const qrSvgMarkup = await QRCode.toString(qrTargetUrl, {
        type: 'svg',
        margin: 1,
        width: 128,
        color: { dark: '#0f172a', light: '#ffffff' },
      });
      const qrSvgPath = path.join(OUT_DIR, `${slug}-qr.svg`);
      fs.writeFileSync(qrSvgPath, qrSvgMarkup, 'utf8');

      // -----------------------------------------------------------------------
      // 2. Capture clean map-only ?printable=1&bbox=... previews matched to
      //    BOTH 11x17 (.map-frame ~1.36:1) and Letter (.map-frame ~1.08:1)
      // -----------------------------------------------------------------------
      const bboxParam =
        Array.isArray(riverConfig.bbox) && riverConfig.bbox.length === 4
          ? `&bbox=${riverConfig.bbox.join(',')}`
          : '';
      const livePrintableUrl = `${appBaseUrl}?printable=1${bboxParam}`;

      const previewTabloidPath = path.join(OUT_DIR, `${slug}-map-preview.png`);
      const previewLetterPath = path.join(OUT_DIR, `${slug}-map-preview-letter.png`);

      const tabloidCapture = await captureCleanMapCorridor(
        browser,
        livePrintableUrl,
        { width: 1224, height: 900 }, // 1.36:1 exact match to 11x17 .map-frame
        previewTabloidPath,
      );

      const letterCapture = await captureCleanMapCorridor(
        browser,
        livePrintableUrl,
        { width: 972, height: 900 }, // 1.08:1 exact match to US Letter .map-frame
        previewLetterPath,
      );

      const forbiddenRequests = [
        ...tabloidCapture.forbiddenRequests,
        ...letterCapture.forbiddenRequests,
      ];
      const brandLeaks = Array.from(
        new Set([...tabloidCapture.brandLeaks, ...letterCapture.brandLeaks]),
      );
      const chromeCount = tabloidCapture.chromeCount + letterCapture.chromeCount;

      const hygienePassed =
        forbiddenRequests.length === 0 && brandLeaks.length === 0 && chromeCount === 0;
      if (!hygienePassed) {
        overallPassed = false;
      }

      // -----------------------------------------------------------------------
      // 3. Render river-sheet-template.html & export exact 2-page PDFs
      // -----------------------------------------------------------------------
      const exportPdf = async (sizeMode, widthIn, heightIn, mapImgRel, captureInfo, outFile) => {
        const pdfPage = await browser.newPage({
          viewport: {
            width: Math.round(widthIn * 96),
            height: Math.round(heightIn * 96),
          },
        });
        const capturedBboxStr = captureInfo?.bbox ? captureInfo.bbox.join(',') : '';
        const capturedZoomStr =
          typeof captureInfo?.zoom === 'number' ? captureInfo.zoom.toFixed(2) : '';

        const sheetUrl =
          `${templateBaseUrl}/river-sheet-template.html?river=${encodeURIComponent(slug)}` +
          `&size=${sizeMode}` +
          `&mapImg=${encodeURIComponent(mapImgRel)}` +
          `&qrSvg=${encodeURIComponent(`./out/${slug}-qr.svg`)}` +
          (capturedBboxStr ? `&capturedBbox=${encodeURIComponent(capturedBboxStr)}` : '') +
          (capturedZoomStr ? `&capturedZoom=${encodeURIComponent(capturedZoomStr)}` : '');

        await pdfPage.goto(sheetUrl, { waitUntil: 'networkidle', timeout: 30000 });
        await pdfPage.waitForFunction(() => window.__MITTEN_SHEET_READY === true, {
          timeout: 15000,
        });
        await pdfPage.evaluate(() => document.fonts?.ready);
        await pdfPage.emulateMedia({ media: 'print' });

        const pdfBuffer = await pdfPage.pdf({
          width: `${widthIn}in`,
          height: `${heightIn}in`,
          margin: { top: '0in', right: '0in', bottom: '0in', left: '0in' },
          printBackground: true,
          preferCSSPageSize: false,
        });
        fs.writeFileSync(outFile, pdfBuffer);
        await pdfPage.close();

        const inspection = inspectPdfBuffer(pdfBuffer);
        const valid =
          inspection.startsWithPdf && inspection.byteLength > 1000 && inspection.pageCount === 2;
        if (!valid) {
          overallPassed = false;
        }
        return {
          file: outFile,
          bytes: inspection.byteLength,
          pageCount: inspection.pageCount,
          startsWithPdf: inspection.startsWithPdf,
          valid,
        };
      };

      const tabloidPath = path.join(OUT_DIR, `${slug}-11x17.pdf`);
      const letterPath = path.join(OUT_DIR, `${slug}-letter.pdf`);

      const tabloidPdf = await exportPdf(
        'tabloid',
        17,
        11,
        `./out/${slug}-map-preview.png`,
        tabloidCapture.captured,
        tabloidPath,
      );
      const letterPdf = await exportPdf(
        'letter',
        11,
        8.5,
        `./out/${slug}-map-preview-letter.png`,
        letterCapture.captured,
        letterPath,
      );

      riverResults.push({
        slug,
        title: riverConfig.title || slug,
        lastVerifiedYear: riverConfig.lastVerifiedYear ?? null,
        livePrintableUrl,
        mapPreviewPng: previewTabloidPath,
        mapPreviewLetterPng: previewLetterPath,
        qrSvg: qrSvgPath,
        qrTargetUrl,
        capturedTabloid: tabloidCapture.captured,
        capturedLetter: letterCapture.captured,
        hygieneCheck: {
          passed: hygienePassed,
          documentTitle: tabloidCapture.documentTitle,
          chromeCount,
          forbiddenRequests,
          brandLeaks,
        },
        pdfs: {
          tabloid11x17: tabloidPdf,
          letter: letterPdf,
        },
        unverifiedFields,
      });
    }
  } finally {
    await browser.close();
    localSrv.server.close();
  }

  const summary = {
    brand: 'Mitten Coldwater',
    generatedAt: new Date().toISOString(),
    passed: overallPassed,
    outputDir: OUT_DIR,
    dashboardHtml: path.join(OUT_DIR, 'index.html'),
    summaryJson: path.join(OUT_DIR, 'summary.json'),
    rivers: riverResults,
  };

  fs.writeFileSync(summary.summaryJson, JSON.stringify(summary, null, 2), 'utf8');
  writeDashboardHtml(summary);

  console.log('\n=== Mitten Coldwater Printable Test & PDF Export Summary ===');
  for (const r of riverResults) {
    console.log(`\nRiver: ${r.title} (${r.slug})`);
    console.log(`  App Document Title:     ${r.hygieneCheck.documentTitle}`);
    console.log(
      `  Hygiene (?printable=1): ${r.hygieneCheck.passed ? 'PASS' : 'FAIL'} (forbiddenRequests=${r.hygieneCheck.forbiddenRequests.length}, brandLeaks=${r.hygieneCheck.brandLeaks.length}, appChromeCount=${r.hygieneCheck.chromeCount})`,
    );
    console.log(
      `  11x17 Map Capture:      ${r.mapPreviewPng} (Z${r.capturedTabloid?.zoom?.toFixed(2) ?? '?'}, streams=${r.capturedTabloid?.streamCount ?? '?'})`,
    );
    console.log(
      `  Letter Map Capture:     ${r.mapPreviewLetterPng} (Z${r.capturedLetter?.zoom?.toFixed(2) ?? '?'}, streams=${r.capturedLetter?.streamCount ?? '?'})`,
    );
    console.log(`  Scannable QR SVG:       ${r.qrSvg} -> ${r.qrTargetUrl}`);
    console.log(
      `  11x17 Tabloid PDF:      ${r.pdfs.tabloid11x17.file} (${formatBytes(r.pdfs.tabloid11x17.bytes)}, ${r.pdfs.tabloid11x17.pageCount} pages, ${r.pdfs.tabloid11x17.valid ? 'PASS' : 'FAIL'})`,
    );
    console.log(
      `  US Letter PDF:          ${r.pdfs.letter.file} (${formatBytes(r.pdfs.letter.bytes)}, ${r.pdfs.letter.pageCount} pages, ${r.pdfs.letter.valid ? 'PASS' : 'FAIL'})`,
    );
    console.log(`  UNVERIFIED fields:      ${r.unverifiedFields.length}`);
    for (const u of r.unverifiedFields) {
      console.log(`    - ${u.path}: ${u.value}`);
    }
  }
  console.log(`\nDashboard HTML: ${summary.dashboardHtml}`);
  console.log(`Summary JSON:   ${summary.summaryJson}`);

  if (!overallPassed) {
    console.error('\nERROR: One or more hygiene checks or 2-page PDF assertions failed!');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
