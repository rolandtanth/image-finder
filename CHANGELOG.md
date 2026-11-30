# Change log

Each entry says what changed and **why**.

## 1.0.1 — 30 Nov 2026
- **Why:** Roland's first real run picked his whole DCIM folder: 6,429 files, many of them Android's hidden thumbnail cache. v1.0.0 would have been slow and used about 2 GB of storage. His first spoken search ("search for nxgenz invoices") also found nothing, because words like "search" and "for" had to match.
- Hidden folders (`.thumbnails`, `.trashed-…`, any dot-folder) are skipped when adding a folder.
- Photos that aren't documents keep a 1024 px preview, not 1800 px, which cuts storage per photo by roughly 3×. Documents keep full detail for OCR.
- Files already in the list are skipped by name, size and date before being read, so re-adding a big folder only processes the new files.
- Duplicate check: 32-bit popcount and a sort by width/height ratio (about 0.5 s for 6,500 photos). Results are cached and only recomputed when the list changes, not on every screen refresh or while thousands of files are being added.
- Spoken searches ignore filler words (search, find, show, me, for, the…).
- The "looks like a document" check is a little looser, so receipts photographed on a table are read first.

## 1.0.0 — 30 Nov 2026
First release.
- **Why:** Roland wanted one place on his Android phone to find images and files by size and format, spot duplicates, and find invoices, receipts and other documents by what is written in them, using OCR. He wanted it installable with its own icon and kept in GitHub with automatic updates, like his other apps.
- Installable web app with an icon, shortcuts and an Android share target ("Share → Image Finder").
- On-phone OCR (Tesseract.js 5) with English plus Chinese, Thai, Indonesian or Vietnamese. PDF text through pdf.js.
- Document type, vendor, number, total, currency and date read from the text. Optional Gemini Smart AI read with his own key.
- Search by words, amounts, phrases and file names, with OCR-typo tolerance. Filters for type, format, size and date.
- Duplicate finder: exact copies (SHA-256) and look-alikes (dHash), with a Keep suggestion and the space that could be freed.
- CSV export, tags, copy text, share.
- Hosted on GitHub Pages from `main`. A service worker version stamp makes installed phones update automatically.
