/*
 * Image Finder — core logic (no browser APIs here, so it runs in Node tests too).
 * Text analysis (document type, vendor, amounts, dates), duplicate grouping and search.
 */
(function (root) {
  'use strict';

  // ---------- small helpers ----------
  function formatBytes(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }

  var MIME_EXT = {
    'image/jpeg': 'JPG', 'image/jpg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WEBP',
    'image/gif': 'GIF', 'image/heic': 'HEIC', 'image/heif': 'HEIF', 'image/bmp': 'BMP',
    'image/avif': 'AVIF', 'image/svg+xml': 'SVG', 'image/tiff': 'TIFF', 'application/pdf': 'PDF'
  };

  function formatOf(name, mime) {
    var m = /\.([a-z0-9]{2,5})$/i.exec(name || '');
    if (m) {
      var e = m[1].toUpperCase();
      if (e === 'JPEG') e = 'JPG';
      if (e === 'TIF') e = 'TIFF';
      return e;
    }
    return MIME_EXT[(mime || '').toLowerCase()] || ((mime || '').split('/')[1] || 'FILE').toUpperCase();
  }

  function normalize(s) {
    return String(s || '').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
  }

  // words + numbers (keeps 412.50, INV-2024-001)
  function tokenize(s) {
    var out = normalize(s).match(/[a-z0-9À-￿]+(?:[.\-\/][a-z0-9]+)*/g);
    return out || [];
  }

  // ---------- amounts ----------
  var CURRENCY_RE = /(s\$|sgd|us\$|usd|rm|myr|thb|฿|idr|rp|vnd|nt\$|twd|bnd|b\$|rmb|cny|¥|€|eur|£|\$)/i;
  var AMOUNT_RE = /(s\$|sgd|us\$|usd|rm|myr|thb|฿|idr|rp|vnd|nt\$|twd|bnd|b\$|rmb|cny|¥|€|eur|£|\$)?\s?(-?\d{1,3}(?:[,\s]\d{3})+(?:\.\d{1,2})?|-?\d+\.\d{2}|-?\d+)(?!\d)/gi;
  var TOTAL_WORDS = /(grand\s*total|total\s*amount|amount\s*due|total\s*due|balance\s*due|net\s*total|nett\s*total|total\s*payable|amount\s*payable|total\s*\(?incl|total|amount\s*paid|paid)/i;

  function parseNumber(str) {
    var s = String(str).replace(/[,\s]/g, '');
    var n = parseFloat(s);
    return isFinite(n) ? n : null;
  }

  function currencyCode(sym) {
    if (!sym) return '';
    var s = sym.toLowerCase();
    if (s === 's$' || s === 'sgd') return 'SGD';
    if (s === 'us$' || s === 'usd') return 'USD';
    if (s === 'rm' || s === 'myr') return 'MYR';
    if (s === 'thb' || s === '฿') return 'THB';
    if (s === 'idr' || s === 'rp') return 'IDR';
    if (s === 'vnd') return 'VND';
    if (s === 'nt$' || s === 'twd') return 'TWD';
    if (s === 'bnd' || s === 'b$') return 'BND';
    if (s === 'rmb' || s === 'cny' || s === '¥') return 'CNY';
    if (s === '€' || s === 'eur') return 'EUR';
    if (s === '£') return 'GBP';
    if (s === '$') return '$';
    return sym.toUpperCase();
  }

  // Returns { amounts: [numbers], total: number|null, currency: '' }
  function extractAmounts(text) {
    var lines = String(text || '').split(/\r?\n/);
    var amounts = [];
    var currencyVotes = {};
    var totalCandidates = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      // skip phone/date-ish lines for amount purposes
      var isTotalLine = TOTAL_WORDS.test(line) && !/sub\s*-?\s*total/i.test(line);
      var m;
      AMOUNT_RE.lastIndex = 0;
      var lineAmounts = [];
      while ((m = AMOUNT_RE.exec(line)) !== null) {
        var raw = m[2];
        var hasDecimals = /\.\d{2}$/.test(raw);
        var hasCur = !!m[1];
        if (!hasDecimals && !hasCur) continue; // plain integers are usually qty, phone, dates
        var n = parseNumber(raw);
        if (n === null || n === 0 || Math.abs(n) > 1e9) continue;
        if (hasCur) {
          var c = currencyCode(m[1]);
          currencyVotes[c] = (currencyVotes[c] || 0) + 1;
        }
        lineAmounts.push(n);
        amounts.push(n);
      }
      if (isTotalLine && lineAmounts.length) totalCandidates.push(lineAmounts[lineAmounts.length - 1]);
      else if (isTotalLine && i + 1 < lines.length) {
        // amount often on next line
        var next = lines[i + 1];
        AMOUNT_RE.lastIndex = 0;
        var mm, last = null;
        while ((mm = AMOUNT_RE.exec(next)) !== null) {
          if (/\.\d{2}$/.test(mm[2]) || mm[1]) last = parseNumber(mm[2]);
        }
        if (last) totalCandidates.push(last);
      }
    }
    var total = null;
    if (totalCandidates.length) total = Math.max.apply(null, totalCandidates);
    else if (amounts.length) total = Math.max.apply(null, amounts);
    var currency = '';
    var best = 0;
    Object.keys(currencyVotes).forEach(function (k) {
      if (currencyVotes[k] > best || (currencyVotes[k] === best && k !== '$')) { best = currencyVotes[k]; currency = k; }
    });
    // unique amounts, max 30
    var seen = {};
    var uniq = [];
    amounts.forEach(function (a) { if (!seen[a]) { seen[a] = 1; uniq.push(a); } });
    return { amounts: uniq.slice(0, 30), total: total, currency: currency };
  }

  // ---------- dates (day-first, as used in SG/MY/TH) ----------
  var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
    january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function iso(y, m, d) {
    if (y < 100) y += 2000;
    if (y > 2400) y -= 543; // Thai Buddhist year
    if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
    return y + '-' + pad(m) + '-' + pad(d);
  }

  function extractDates(text) {
    var s = String(text || '');
    var out = [];
    var m;
    var re1 = /\b(\d{4})[\-\/.](\d{1,2})[\-\/.](\d{1,2})\b/g; // 2026-11-03
    while ((m = re1.exec(s))) push(iso(+m[1], +m[2], +m[3]));
    var re2 = /\b(\d{1,2})[\-\/.](\d{1,2})[\-\/.](\d{2,4})\b/g; // 03/11/2026 day-first
    while ((m = re2.exec(s))) {
      var d = +m[1], mo = +m[2], y = +m[3];
      if (mo > 12 && d <= 12) { var t = d; d = mo; mo = t; } // US style fallback
      push(iso(y, mo, d));
    }
    var re3 = /\b(\d{1,2})(?:st|nd|rd|th)?[\s\-.,]*(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[a-z]*[\s\-.,']*(\d{2,4})\b/gi;
    while ((m = re3.exec(s))) push(iso(+m[3], MONTHS[m[2].toLowerCase()] || MONTHS[m[2].toLowerCase().slice(0, 3)], +m[1]));
    var re4 = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[a-z]*[\s.]+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi;
    while ((m = re4.exec(s))) push(iso(+m[3], MONTHS[m[1].toLowerCase()] || MONTHS[m[1].toLowerCase().slice(0, 3)], +m[2]));
    function push(v) { if (v && out.indexOf(v) < 0) out.push(v); }
    return out.slice(0, 10);
  }

  // ---------- document type ----------
  var TYPE_RULES = [
    { type: 'Invoice', words: [['tax invoice', 4], ['invoice no', 4], ['invoice number', 4], ['invoice date', 3], ['invoice', 3], ['inv no', 3], ['bill to', 2], ['due date', 2], ['payment terms', 2], ['gst reg', 1], ['ship to', 1]] },
    { type: 'Receipt', words: [['official receipt', 5], ['receipt', 3], ['thank you', 1], ['change', 1], ['cash', 1], ['subtotal', 1], ['visa', 1], ['mastercard', 1], ['nets', 1], ['approval code', 2], ['card no', 1], ['tid', 1], ['mid', 1], ['table', 1], ['cashier', 2], ['pax', 1], ['grab', 1], ['trip fare', 2], ['tips', 1]] },
    { type: 'Quotation', words: [['quotation', 5], ['quote no', 4], ['valid until', 2], ['validity', 2], ['proforma', 3]] },
    { type: 'Purchase order', words: [['purchase order', 5], ['p.o. no', 4], ['po no', 3], ['po number', 4]] },
    { type: 'Delivery order', words: [['delivery order', 5], ['delivery note', 5], ['do no', 3], ['received by', 2], ['proof of delivery', 5], ['goods received', 3]] },
    { type: 'Statement', words: [['statement of account', 5], ['bank statement', 5], ['opening balance', 3], ['closing balance', 3], ['account summary', 2], ['statement date', 3]] },
    { type: 'Payment', words: [['payment advice', 5], ['transfer successful', 5], ['payment successful', 5], ['transaction successful', 4], ['paynow', 3], ['transaction reference', 3], ['transaction id', 2], ['paid to', 2], ['fund transfer', 4], ['remittance', 3], ['alipay', 2], ['payment voucher', 5]] },
    { type: 'Travel', words: [['boarding pass', 5], ['booking reference', 3], ['e-ticket', 4], ['itinerary', 3], ['flight', 2], ['gate', 1], ['seat', 1], ['check-in', 2], ['hotel', 2], ['booking confirmation', 4], ['pnr', 3]] },
    { type: 'Name card', words: [['tel', 1], ['mobile', 1], ['email', 1], ['www.', 1], ['director', 1], ['manager', 1]] }
  ];

  // Returns { docType, confidence 0..1 }
  function classify(text, name, hints) {
    var t = normalize(text);
    var n = normalize(name);
    hints = hints || {};
    var best = { docType: '', score: 0 };
    TYPE_RULES.forEach(function (rule) {
      var score = 0;
      rule.words.forEach(function (w) {
        if (t.indexOf(w[0]) >= 0) score += w[1];
        if (n.indexOf(w[0]) >= 0) score += w[1];
      });
      if (rule.type === 'Name card') {
        // only if short text with contact markers
        if (t.length > 400 || score < 3) score = 0;
        else score = Math.min(score, 3);
      }
      if (score > best.score) best = { docType: rule.type, score: score };
    });
    if (best.score >= 3) return { docType: best.docType, confidence: Math.min(1, best.score / 8) };
    var isShot = /screenshot|screen_shot|screen shot|scrnli|截屏|截图/.test(n) || hints.screenshot;
    if (isShot) return { docType: 'Screenshot', confidence: 0.6 };
    if (t.replace(/[^a-z0-9]/g, '').length > 150) return { docType: 'Document', confidence: 0.4 };
    if (hints.isPdf) return { docType: 'Document', confidence: 0.3 };
    return { docType: 'Photo', confidence: 0.3 };
  }

  var VENDOR_SKIP = /^(tax\s*invoice|invoice|receipt|official receipt|quotation|statement|delivery order|purchase order|page \d|date|tel|fax|email|gst|uen|reg|no\.?|thank you|cash sale|bill)\b/i;
  function extractVendor(text) {
    var lines = String(text || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
    var top = lines.slice(0, 12);
    for (var i = 0; i < top.length; i++) {
      if (/\b(pte\.?\s*ltd|sdn\.?\s*bhd|co\.?,?\s*ltd|limited|llp|inc\.?|corp|company|enterprise|trading|clinic|hospital|medical|dental|pharmacy)\b/i.test(top[i])) {
        return clean(top[i]);
      }
    }
    for (var j = 0; j < Math.min(top.length, 6); j++) {
      var l = top[j];
      var letters = (l.match(/[a-z]/gi) || []).length;
      if (letters >= 3 && l.length <= 50 && !VENDOR_SKIP.test(l) && !/\d{4,}/.test(l)) return clean(l);
    }
    return '';
    function clean(s) { return s.replace(/[|_*~=]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60); }
  }

  function extractDocNumber(text) {
    var re = /\b(?:invoice|inv|receipt|rcpt|bill|quotation|quote|order|do|po|ref(?:erence)?|transaction|txn)[ \t]*(?:no\.?|number|num|#|id)?[ \t]*[:#.]?[ \t]*([A-Z0-9][A-Z0-9\-\/]{2,24})/gi;
    var s = String(text || '');
    var m;
    while ((m = re.exec(s)) !== null) {
      if (/\d/.test(m[1]) && !/^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}$/.test(m[1])) return m[1].toUpperCase();
    }
    return '';
  }

  // Full analysis of OCR text
  function analyze(text, name, hints) {
    var cls = classify(text, name, hints);
    var am = extractAmounts(text);
    var isMoneyDoc = /Invoice|Receipt|Quotation|Purchase order|Payment|Statement|Delivery order/.test(cls.docType);
    return {
      docType: cls.docType,
      typeConfidence: cls.confidence,
      vendor: isMoneyDoc || cls.docType === 'Document' || cls.docType === 'Name card' ? extractVendor(text) : '',
      amounts: am.amounts,
      total: isMoneyDoc ? am.total : null,
      currency: isMoneyDoc ? am.currency : '',
      dates: extractDates(text),
      docNo: isMoneyDoc ? extractDocNumber(text) : ''
    };
  }

  // ---------- perceptual hash ----------
  // gray: (cols+1) x rows grayscale values, row by row. Default 9x8 -> 64-bit hash (16 hex chars).
  // The app uses 17x16 -> 256-bit hash (64 hex chars), which separates white documents far better.
  function dhashFromGray(gray, cols, rows) {
    cols = cols || 8; rows = rows || 8;
    var w = cols + 1;
    var bits = '';
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        bits += gray[y * w + x] > gray[y * w + x + 1] ? '1' : '0';
      }
    }
    var hex = '';
    for (var i = 0; i < bits.length; i += 4) hex += parseInt(bits.substr(i, 4), 2).toString(16);
    return hex;
  }

  var POP = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
  function hamming(a, b) {
    if (!a || !b || a.length !== b.length) return 1024;
    var d = 0;
    for (var i = 0; i < a.length; i++) d += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
    return d;
  }

  // word set of the OCR text, used so two different documents on white paper are not called look-alikes
  function wordSet(it) {
    var set = {};
    var n = 0;
    tokenize(it.ocrText).forEach(function (t) { if (t.length >= 3 && !set[t]) { set[t] = 1; n++; } });
    return { set: set, n: n, known: it.ocrStatus === undefined || it.ocrStatus === 'done' };
  }
  function textSimilar(a, b) {
    var MIN = 5;
    if (!a.known || !b.known) return true; // text not read yet: rely on the picture for now
    if (a.n < MIN && b.n < MIN) return true; // both pictures without text: rely on the picture
    if (a.n < MIN || b.n < MIN) return false; // one has readable text, the other doesn't
    var inter = 0;
    Object.keys(a.set).forEach(function (k) { if (b.set[k]) inter++; });
    return inter / (a.n + b.n - inter) >= 0.5;
  }

  function hexWords(hex) {
    var out = [];
    for (var i = 0; i < hex.length; i += 8) out.push(parseInt(hex.substr(i, 8), 16) >>> 0);
    return out;
  }
  function pop32(v) {
    v = v - ((v >>> 1) & 0x55555555);
    v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
    return Math.imul((v + (v >>> 4)) & 0x0F0F0F0F, 0x01010101) >>> 24;
  }

  // Groups duplicates. items: [{id, sha, dhash, width, height, size, ocrText}]
  // threshold: max Hamming distance for "similar" on a 64-bit scale (0 = exact only);
  // scaled up automatically for longer hashes.
  function groupDuplicates(items, threshold) {
    if (threshold === undefined) threshold = 8;
    var parent = {};
    var kindOf = {};
    function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
    function union(a, b) { var ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; }
    items.forEach(function (it) { parent[it.id] = it.id; });
    // exact by sha
    var bySha = {};
    items.forEach(function (it) {
      if (!it.sha) return;
      if (bySha[it.sha]) union(bySha[it.sha], it.id); else bySha[it.sha] = it.id;
    });
    // similar by dhash (skip tiny/blank hashes)
    if (threshold > 0) {
      var hashed = items.filter(function (it) { return it.dhash && !/^(0+|f+)$/.test(it.dhash); });
      var words = {}, hw = {}, ratio = {};
      hashed.forEach(function (it) {
        words[it.id] = wordSet(it);
        hw[it.id] = hexWords(it.dhash);
        ratio[it.id] = it.width && it.height ? it.width / it.height : 1;
      });
      // sort by shape so we only compare pictures with nearly the same width/height ratio
      hashed.sort(function (a, b) { return ratio[a.id] - ratio[b.id]; });
      for (var i = 0; i < hashed.length; i++) {
        var a = hashed[i], ra = ratio[a.id], wa = hw[a.id];
        var limit = threshold * (a.dhash.length / 16);
        for (var j = i + 1; j < hashed.length; j++) {
          var b = hashed[j], rb = ratio[b.id];
          if ((rb - ra) / rb > 0.12) break; // sorted: everything after is even wider
          if (a.sha && a.sha === b.sha) continue;
          var wb = hw[b.id];
          if (wb.length !== wa.length) continue;
          var d = 0;
          for (var k = 0; k < wa.length && d <= limit; k++) d += pop32((wa[k] ^ wb[k]) >>> 0);
          if (d <= limit && textSimilar(words[a.id], words[b.id])) union(a.id, b.id);
        }
      }
    }
    var groups = {};
    items.forEach(function (it) {
      var r = find(it.id);
      (groups[r] = groups[r] || []).push(it);
    });
    var out = [];
    Object.keys(groups).forEach(function (k) {
      var g = groups[k];
      if (g.length < 2) return;
      // best = highest resolution, then largest file, then oldest added
      g.sort(function (a, b) {
        return ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)) || (b.size || 0) - (a.size || 0) || (a.addedAt || 0) - (b.addedAt || 0);
      });
      var allSame = g.every(function (x) { return x.sha && x.sha === g[0].sha; });
      var waste = g.slice(1).reduce(function (s, x) { return s + (x.size || 0); }, 0);
      out.push({ kind: allSame ? 'exact' : 'similar', keep: g[0].id, items: g, waste: waste });
    });
    out.sort(function (a, b) { return b.waste - a.waste; });
    return out;
  }

  // ---------- search ----------
  function editDistanceAtMost1(a, b) {
    if (a === b) return true;
    var la = a.length, lb = b.length;
    if (Math.abs(la - lb) > 1) return false;
    var i = 0, j = 0, edits = 0;
    while (i < la && j < lb) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (la > lb) i++; else if (lb > la) j++; else { i++; j++; }
    }
    return edits + (la - i) + (lb - j) <= 1;
  }

  var TYPE_WORDS = {
    invoice: 'Invoice', invoices: 'Invoice', inv: 'Invoice', receipt: 'Receipt', receipts: 'Receipt',
    quotation: 'Quotation', quote: 'Quotation', quotations: 'Quotation', po: 'Purchase order',
    statement: 'Statement', statements: 'Statement', payment: 'Payment', payments: 'Payment',
    screenshot: 'Screenshot', screenshots: 'Screenshot', photo: 'Photo', photos: 'Photo',
    travel: 'Travel', ticket: 'Travel', boarding: 'Travel', namecard: 'Name card', card: 'Name card', document: 'Document', documents: 'Document'
  };

  function searchText(item) {
    return normalize([item.name, item.folder, item.ocrText, item.docType, item.vendor, item.docNo,
      (item.tags || []).join(' '), item.aiSummary, item.format, (item.dates || []).join(' ')].join(' \n '));
  }

  // filler words from spoken searches ("search for nxgenz invoices", "show me the grab receipts")
  var STOP = {};
  ('search find show look looking get give me my mine the a an for of in on at to with from please all any some and ' +
    'i want need can you could would like those these that this which where is are was were image images picture pictures pic pics file files')
    .split(' ').forEach(function (w) { STOP[w] = 1; });

  function parseQuery(q) {
    var terms = [];
    var phrases = [];
    var s = String(q || '');
    s = s.replace(/"([^"]+)"/g, function (_, p) { phrases.push(normalize(p)); return ' '; });
    var all = tokenize(s);
    all.forEach(function (t) { if (t.length && !STOP[t]) terms.push(t); });
    if (!terms.length && !phrases.length && all.length) terms = all; // query was only filler words: use them as typed
    return { terms: terms, phrases: phrases };
  }

  // returns score (>0 match) or 0 for no match
  function scoreItem(item, parsed, cache) {
    if (!parsed.terms.length && !parsed.phrases.length) return 1;
    var text = cache && cache.text !== undefined ? cache.text : searchText(item);
    var tokens = cache && cache.tokens ? cache.tokens : tokenize(text);
    var score = 0;
    for (var p = 0; p < parsed.phrases.length; p++) {
      if (text.indexOf(parsed.phrases[p]) < 0) return 0;
      score += 5;
    }
    for (var i = 0; i < parsed.terms.length; i++) {
      var t = parsed.terms[i];
      var hit = 0;
      // number → compare against amounts
      if (/^\d+(\.\d+)?$/.test(t)) {
        var num = parseFloat(t);
        if ((item.amounts || []).some(function (a) { return Math.abs(a - num) < 0.005 || (t.indexOf('.') < 0 && Math.floor(a) === num); })) hit = 4;
        else if (item.total && Math.abs(item.total - num) < 0.005) hit = 5;
      }
      if (!hit && TYPE_WORDS[t] && item.docType === TYPE_WORDS[t]) hit = 4;
      if (!hit && text.indexOf(t) >= 0) hit = (normalize(item.name).indexOf(t) >= 0 || normalize(item.vendor).indexOf(t) >= 0) ? 3 : 2;
      if (!hit && t.length >= 5) {
        for (var k = 0; k < tokens.length; k++) {
          if (Math.abs(tokens[k].length - t.length) <= 1 && editDistanceAtMost1(tokens[k], t)) { hit = 1; break; }
        }
      }
      if (!hit) return 0;
      score += hit;
    }
    return score;
  }

  var SIZE_BANDS = {
    tiny: [0, 100 * 1024], small: [100 * 1024, 1048576], medium: [1048576, 5 * 1048576], large: [5 * 1048576, Infinity]
  };

  function passesFilters(item, f) {
    if (!f) return true;
    if (f.type && f.type !== 'All') {
      if (f.type === 'Documents') { if (!/Invoice|Receipt|Quotation|Purchase order|Delivery order|Statement|Payment|Document|Travel|Name card/.test(item.docType || '')) return false; }
      else if (item.docType !== f.type) return false;
    }
    if (f.formats && f.formats.length && f.formats.indexOf(item.format) < 0) return false;
    if (f.size && SIZE_BANDS[f.size]) {
      var b = SIZE_BANDS[f.size];
      if (!(item.size >= b[0] && item.size < b[1])) return false;
    }
    if (f.minMB && !(item.size >= f.minMB * 1048576)) return false;
    if (f.from || f.to) {
      var d = item.docDate || (item.lastModified ? new Date(item.lastModified).toISOString().slice(0, 10) : '');
      if (f.from && (!d || d < f.from)) return false;
      if (f.to && (!d || d > f.to)) return false;
    }
    return true;
  }

  function sortItems(list, how) {
    var arr = list.slice();
    var by = {
      newest: function (a, b) { return (b.addedAt || 0) - (a.addedAt || 0); },
      filedate: function (a, b) { return (b.lastModified || 0) - (a.lastModified || 0); },
      largest: function (a, b) { return (b.size || 0) - (a.size || 0); },
      smallest: function (a, b) { return (a.size || 0) - (b.size || 0); },
      name: function (a, b) { return String(a.name).localeCompare(String(b.name)); },
      amount: function (a, b) { return (b.total || 0) - (a.total || 0); },
      pixels: function (a, b) { return ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)); }
    };
    arr.sort(by[how] || by.newest);
    return arr;
  }

  // Android keeps thumbnail caches and trash in hidden folders (DCIM/.thumbnails, .trashed-...): skip them
  function isHiddenPath(relPath, name) {
    var p = String(relPath || '') + '/' + String(name || '');
    return /(^|\/)\.[^\/]+/.test(p) || /(^|\/)\.?thumbnails?(\/|$)/i.test(p);
  }

  // ---------- export ----------
  function csvCell(v) {
    var s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCSV(items) {
    var cols = ['name', 'folder', 'format', 'size_bytes', 'width', 'height', 'doc_type', 'vendor', 'doc_no', 'doc_date', 'currency', 'total', 'tags', 'file_date', 'added', 'text_preview'];
    var rows = [cols.join(',')];
    items.forEach(function (it) {
      rows.push([
        it.name, it.folder || '', it.format, it.size, it.width || '', it.height || '', it.docType || '', it.vendor || '',
        it.docNo || '', it.docDate || '', it.currency || '', it.total == null ? '' : it.total, (it.tags || []).join('; '),
        it.lastModified ? new Date(it.lastModified).toISOString().slice(0, 10) : '',
        it.addedAt ? new Date(it.addedAt).toISOString().slice(0, 10) : '',
        String(it.ocrText || '').replace(/\s+/g, ' ').slice(0, 200)
      ].map(csvCell).join(','));
    });
    return rows.join('\n');
  }

  var api = {
    formatBytes: formatBytes, formatOf: formatOf, normalize: normalize, tokenize: tokenize,
    extractAmounts: extractAmounts, extractDates: extractDates, classify: classify, extractVendor: extractVendor,
    extractDocNumber: extractDocNumber, analyze: analyze, dhashFromGray: dhashFromGray, hamming: hamming,
    groupDuplicates: groupDuplicates, editDistanceAtMost1: editDistanceAtMost1, searchText: searchText,
    parseQuery: parseQuery, scoreItem: scoreItem, passesFilters: passesFilters, sortItems: sortItems, toCSV: toCSV,
    currencyCode: currencyCode, isHiddenPath: isHiddenPath
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Core = api;
})(typeof self !== 'undefined' ? self : this);
