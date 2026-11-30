# Image Finder

An Android app (installable web app) for searching the images and PDFs on Roland's phone by:

- **Text inside the image (OCR).** Search for `eastland`, `412.50`, `grab november`, `"tax invoice"`, and so on.
- **Document type.** Invoice, receipt, payment, quotation, PO, DO, statement, travel, name card, screenshot or photo.
- **Size and format.** JPG, PNG, WEBP, HEIC, PDF and others, filtered by size band, date range and dimensions.
- **Duplicates.** Exact copies (same bytes) and look-alikes (same photo resized or re-sent on WhatsApp). The best copy is marked **Keep**.

Live app: **https://rolandtanth.github.io/image-finder/**. Open it in Chrome and tap **Install**.

Your images never leave the phone. OCR runs on the phone with Tesseract. The index (thumbnails, previews, text) is stored in the phone's IndexedDB. The only exception is the optional **Smart AI read**, which sends the image you choose to Google Gemini using your own API key.

## How to use

1. **Add images.** Tap **＋ Add** and choose images or PDFs. In the Android picker, long-press one file, then tap **Select all** to take a whole folder. You can also use **Share → Image Finder** from Gallery, WhatsApp or Files.
2. Wait while it reads the text. A progress bar shows at the top, and the screen stays awake. Documents are read first. The first run downloads the text reader (about 10 MB) once.
3. **Search** with words, amounts, vendor names or file names. Narrow results with the type chips and **Filters** (format, size, date), and change the order with **Sort** (largest, newest, amount…).
4. **Duplicates tab.** Shows groups of copies and how much space they waste. The app can't delete phone files: delete the extras in Gallery, then tap **Remove from list**.
5. **More tab.** OCR languages (English, plus Chinese, Thai, Indonesian or Vietnamese), Smart AI read settings, CSV export (all files, or invoices and receipts only) and Install.

## How it is built

| File | What it does |
|---|---|
| `index.html`, `styles.css` | Screens: Search, Duplicates, More, the detail view and the sheets |
| `app.js` | Adding files, thumbnails, SHA-256 and dHash fingerprints, OCR queue (Tesseract.js 5), PDF text (pdf.js 3), Gemini Smart AI read, rendering, install and update logic |
| `core.js` | Pure logic used by the app and the tests: document classification, vendor, amount, date and number extraction, duplicate grouping, search scoring, filters, CSV |
| `sw.js` | Service worker: network-first app files (so every push reaches the phone), cache-first CDN libraries (OCR works offline after the first run), Android **share target** inbox |
| `manifest.webmanifest`, `icon-*.png` | Install, icon, shortcuts, share target |
| `scripts/stamp.mjs` | Writes the version into `app.js`, `sw.js` and `version.json` |
| `tests/` | `node --test tests/*.test.js`: core logic and PWA checks. CI runs them on every push |

Libraries are loaded from CDNs on first use: `tesseract.js@5.1.1` (jsDelivr) and `pdf.js 3.11.174` (cdnjs). There's no build step and no server. GitHub Pages serves `main` as-is.

## Release / update process (every change)

1. Edit the code, and add or adjust tests.
2. Bump `version` in `package.json` and add a `CHANGELOG.md` entry saying **why** the change was made.
3. `node scripts/stamp.mjs`, then `node --test tests/*.test.js`.
4. Commit and push to `main`. CI runs, and GitHub Pages redeploys in about a minute.
5. Phones pick up the new version automatically the next time the app opens. The new service worker version makes it reload once and shows "Updated to version …".

See `SCOPE.md` for what the app does and doesn't do, and `CHANGELOG.md` for the history.
