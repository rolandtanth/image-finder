# Scope — Image Finder

Owner: Roland Tan. Started 30 Nov 2026.

## Goal
Find any image or PDF on Roland's Android phone quickly, using:
- what is written in it (OCR),
- what kind of document it is,
- its size, format and dimensions.

Also show duplicates so storage can be cleaned up. The app is used mostly on the phone, with no desktop step.

## In scope (v1)
- Installable Android web app with its own icon, shortcuts (Add, Duplicates) and an Android share target.
- Adding images and PDFs by picker (multi-select or whole folder where Chrome allows), camera, or Share from other apps.
- Per file: name, folder (when known), format, size, dimensions, file date, SHA-256, perceptual dHash, thumbnail and an 1800 px preview.
- On-phone OCR (Tesseract.js) with language choice. PDFs use their embedded text, with OCR on page 1 if there's none.
- Rule-based reading of the text: document type, vendor, document number, total and currency, dates (day-first, Thai Buddhist year supported).
- Optional Smart AI read through Google Gemini with Roland's own key, per document or in bulk. Improves type, vendor, date, total, number, summary and tags.
- Search: words, quoted phrases, amounts, type words, file names and tags, with tolerance for one OCR typo. Filters: type, format, size band, date range. Sorts: newest, file date, largest, smallest, pixels, amount, name.
- Duplicates: exact and look-alike, with a strictness switch, a Keep suggestion and the space that could be freed.
- Tags per file, copy text, share the file, CSV export (all, or invoices/receipts/payments).
- Auto-update through GitHub Pages and the service worker, with a version shown in the app.

## Out of scope (v1) and why
- **Scanning the whole gallery in the background, or deleting phone files.** Android only allows this for native apps (APK). A web app can only see files the user picks or shares.
- **Storing original images.** Only the preview and thumbnail are kept, to save phone storage. PDFs up to 15 MB are kept so they can be shared again.
- **Cloud sync between devices.** The index lives on one phone.

## Possible next steps
- Google Drive folder indexing (nightly Apps Script OCR), so phone photos synced to Drive are searchable without picking them.
- Send selected receipts and invoices straight into the Invoice Scanner (NxGenz bookkeeping) or LifeOS expenses.
- Native Android wrapper (TWA/Capacitor) if full-gallery background scanning becomes essential.
