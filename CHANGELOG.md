# Change log

Each entry says what changed and **why**.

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
