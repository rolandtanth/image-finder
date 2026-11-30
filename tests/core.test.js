// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../core.js');

const INVOICE = `EASTLAND MEDICAL SUPPLIES PTE LTD
10 Ubi Crescent #05-12 Singapore 408564
GST Reg No: 201912345K
TAX INVOICE
Invoice No: INV-2026-0412
Invoice Date: 03/11/2026
Bill To: NxGenz Pte Ltd
Nitrile Gloves M x 10 boxes   S$ 85.00
Subtotal 378.00
GST 9% 34.02
Total Amount Due  S$ 412.02`;

const RECEIPT = `KOPI CORNER
Blk 123 Ang Mo Kio
Table 5   Pax 2   Cashier: Mei
Kopi O 1.40
Kaya Toast Set 5.20
Subtotal 6.60
TOTAL 6.60
NETS 6.60
Thank you! 28 Nov 2026`;

test('formatBytes and formatOf', () => {
  assert.equal(C.formatBytes(512), '512 B');
  assert.equal(C.formatBytes(2048), '2.0 KB');
  assert.equal(C.formatBytes(3.5 * 1048576), '3.5 MB');
  assert.equal(C.formatOf('IMG_001.jpeg', ''), 'JPG');
  assert.equal(C.formatOf('scan', 'application/pdf'), 'PDF');
  assert.equal(C.formatOf('photo.HEIC', 'image/heic'), 'HEIC');
});

test('invoice is classified with vendor, number, total, date', () => {
  const a = C.analyze(INVOICE, 'IMG_2201.jpg');
  assert.equal(a.docType, 'Invoice');
  assert.equal(a.vendor, 'EASTLAND MEDICAL SUPPLIES PTE LTD');
  assert.equal(a.docNo, 'INV-2026-0412');
  assert.equal(a.total, 412.02);
  assert.equal(a.currency, 'SGD');
  assert.ok(a.dates.includes('2026-11-03'));
});

test('receipt is classified and total is found', () => {
  const a = C.analyze(RECEIPT, 'receipt.jpg');
  assert.equal(a.docType, 'Receipt');
  assert.equal(a.total, 6.6);
  assert.ok(a.dates.includes('2026-11-28'));
});

test('screenshots and photos', () => {
  assert.equal(C.classify('12:30 hello', 'Screenshot_20261101-120000_WhatsApp.jpg').docType, 'Screenshot');
  assert.equal(C.classify('', 'IMG_5531.jpg').docType, 'Photo');
});

test('dates: day-first, month names, Thai year', () => {
  assert.deepEqual(C.extractDates('Date: 05/12/2026'), ['2026-12-05']);
  assert.deepEqual(C.extractDates('Nov 3, 2026'), ['2026-11-03']);
  assert.deepEqual(C.extractDates('3 Nov 2026'), ['2026-11-03']);
  assert.deepEqual(C.extractDates('15/11/2569'), ['2026-11-15']);
});

test('amounts ignore plain integers like phone numbers and qty', () => {
  const a = C.extractAmounts('Tel 6789 1234\nQty 10\nPrice 12.50\nTotal 125.00');
  assert.deepEqual(a.amounts, [12.5, 125]);
  assert.equal(a.total, 125);
});

test('dhash and hamming', () => {
  const g = Array.from({ length: 72 }, (_, i) => i % 9);
  const h = C.dhashFromGray(g);
  assert.equal(h.length, 16);
  assert.equal(C.hamming(h, h), 0);
  assert.equal(C.hamming('0000000000000000', '000000000000000f'), 4);
});

test('duplicate grouping: exact and similar, keeps highest resolution', () => {
  const items = [
    { id: 'a', sha: 'x1', dhash: 'f0f0f0f0f0f0f0f0', width: 4000, height: 3000, size: 3e6 },
    { id: 'b', sha: 'x1', dhash: 'f0f0f0f0f0f0f0f0', width: 4000, height: 3000, size: 3e6 },
    { id: 'c', sha: 'x2', dhash: 'f0f0f0f0f0f0f0f1', width: 1600, height: 1200, size: 4e5 },
    { id: 'd', sha: 'x3', dhash: '0f0f0f0f0f0f0f0f', width: 1600, height: 1200, size: 4e5 },
    { id: 'e', sha: 'x4', dhash: 'f0f0f0f0f0f0f0f0', width: 1000, height: 3000, size: 4e5 }
  ];
  const groups = C.groupDuplicates(items, 6);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].items.map(i => i.id).sort(), ['a', 'b', 'c']);
  assert.equal(groups[0].kind, 'similar');
  assert.ok(['a', 'b'].includes(groups[0].keep));
  const exactOnly = C.groupDuplicates(items, 0);
  assert.equal(exactOnly.length, 1);
  assert.equal(exactOnly[0].kind, 'exact');
  assert.equal(exactOnly[0].waste, 3e6);
});

test('look-alike white documents with different text are not grouped', () => {
  const h = 'f'.repeat(32) + '0'.repeat(32); // 256-bit hash
  const items = [
    { id: 'inv', sha: '1', dhash: h, width: 1000, height: 1300, size: 1, ocrText: INVOICE },
    { id: 'rec', sha: '2', dhash: h, width: 1000, height: 1300, size: 1, ocrText: RECEIPT + ' extra words here for length kopi corner kaya' },
    { id: 'inv2', sha: '3', dhash: h, width: 500, height: 650, size: 1, ocrText: INVOICE }
  ];
  const g = C.groupDuplicates(items, 5);
  assert.equal(g.length, 1);
  assert.deepEqual(g[0].items.map(i => i.id).sort(), ['inv', 'inv2']);
  assert.equal(C.dhashFromGray(Array.from({ length: 17 * 16 }, (_, i) => i % 17), 16, 16).length, 64);
});

test('search: words, vendor, amounts, type words, phrases, OCR typos', () => {
  const inv = Object.assign({ name: 'IMG_2201.jpg', ocrText: INVOICE }, C.analyze(INVOICE, 'IMG_2201.jpg'));
  const rec = Object.assign({ name: 'r.jpg', ocrText: RECEIPT }, C.analyze(RECEIPT, 'r.jpg'));
  const s = q => [inv, rec].filter(i => C.scoreItem(i, C.parseQuery(q)) > 0).map(i => i.name);
  assert.deepEqual(s('eastland'), ['IMG_2201.jpg']);
  assert.deepEqual(s('invoice'), ['IMG_2201.jpg']);
  assert.deepEqual(s('receipts'), ['r.jpg']);
  assert.deepEqual(s('412.02'), ['IMG_2201.jpg']);
  assert.deepEqual(s('412'), ['IMG_2201.jpg']);
  assert.deepEqual(s('"kaya toast"'), ['r.jpg']);
  assert.deepEqual(s('eastlnd gloves'), ['IMG_2201.jpg']); // typo tolerated
  assert.deepEqual(s('eastland kopi'), []);
  assert.equal(s('').length, 2);
});

test('filters: type, format, size band, date range', () => {
  const it = { docType: 'Receipt', format: 'JPG', size: 2 * 1048576, docDate: '2026-11-28' };
  assert.ok(C.passesFilters(it, { type: 'Receipt' }));
  assert.ok(C.passesFilters(it, { type: 'Documents' }));
  assert.ok(!C.passesFilters(it, { type: 'Invoice' }));
  assert.ok(C.passesFilters(it, { formats: ['JPG', 'PNG'] }));
  assert.ok(!C.passesFilters(it, { formats: ['PDF'] }));
  assert.ok(C.passesFilters(it, { size: 'medium' }));
  assert.ok(!C.passesFilters(it, { size: 'large' }));
  assert.ok(C.passesFilters(it, { from: '2026-11-01', to: '2026-11-30' }));
  assert.ok(!C.passesFilters(it, { from: '2026-12-01' }));
});

test('sorting and CSV export', () => {
  const list = [{ name: 'b', size: 1, total: 5 }, { name: 'a', size: 9, total: 50 }];
  assert.deepEqual(C.sortItems(list, 'largest').map(i => i.name), ['a', 'b']);
  assert.deepEqual(C.sortItems(list, 'name').map(i => i.name), ['a', 'b']);
  const csv = C.toCSV([{ name: 'x, "y".jpg', format: 'JPG', size: 10, total: 1.5, ocrText: 'hi\nthere' }]);
  assert.ok(csv.split('\n')[1].startsWith('"x, ""y"".jpg"'));
  assert.ok(csv.includes('hi there'));
});

test('spoken searches ignore filler words', () => {
  const inv = Object.assign({ name: 'IMG_2201.jpg', ocrText: INVOICE }, C.analyze(INVOICE, 'IMG_2201.jpg'));
  const p = C.parseQuery('Search for nxgenz invoices.');
  assert.deepEqual(p.terms, ['nxgenz', 'invoices']);
  assert.ok(C.scoreItem(inv, p) > 0);
  assert.ok(C.scoreItem(inv, C.parseQuery('show me the eastland invoice')) > 0);
  assert.deepEqual(C.parseQuery('the').terms, ['the']); // only filler: keep as typed
});

test('hidden Android folders (thumbnails, trash) are skipped', () => {
  assert.ok(C.isHiddenPath('DCIM/.thumbnails', '123.jpg'));
  assert.ok(C.isHiddenPath('DCIM/Camera/.trashed-1700000000-IMG_1.jpg', ''));
  assert.ok(C.isHiddenPath('', '.nomedia'));
  assert.ok(!C.isHiddenPath('DCIM/Camera', 'IMG_1.jpg'));
  assert.ok(!C.isHiddenPath('', 'IMG_1.jpg'));
});

test('duplicate check stays fast with 6,500 photos', () => {
  let seed = 7;
  const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0);
  const hex = () => Array.from({ length: 8 }, () => rnd().toString(16).padStart(8, '0')).join('');
  const items = Array.from({ length: 6500 }, (_, i) => ({ id: 'p' + i, sha: 's' + i, dhash: hex(), width: 4000, height: 3000, size: 3e6 }));
  items.push({ id: 'copy', sha: 's1', dhash: items[1].dhash, width: 4000, height: 3000, size: 3e6 });
  const t0 = Date.now();
  const g = C.groupDuplicates(items, 5);
  const ms = Date.now() - t0;
  assert.equal(g.length, 1);
  assert.ok(ms < 4000, 'took ' + ms + ' ms');
});
