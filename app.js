/* Image Finder — app logic (browser). Data lives only on this phone, in IndexedDB. */
(function () {
  'use strict';

  var APP_VERSION = '1.0.1';
  var BUILD = '202611300631';
  var C = window.Core;

  var CDN = {
    tesseract: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
    pdfjs: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
    pdfWorker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
  };
  var THUMB_PX = 320;
  var PREVIEW_PX = 1800;        // documents: sharp enough for OCR and reading
  var PREVIEW_PHOTO_PX = 1024;  // ordinary photos: smaller to save phone storage
  var PAGE_SIZE = 60;
  var MAX_PDF_KEEP = 15 * 1048576;

  // ---------- settings (per phone) ----------
  var settings = { lang: 'eng', ocrMode: 'all', aiKey: '', aiModel: 'gemini-2.5-flash', aiAuto: false, dupeLevel: 5, sort: 'newest' };
  try { Object.assign(settings, JSON.parse(localStorage.getItem('if.settings') || '{}')); } catch (e) { /* storage blocked */ }
  function saveSettings() { try { localStorage.setItem('if.settings', JSON.stringify(settings)); } catch (e) { /* ignore */ } }

  // ---------- IndexedDB ----------
  var DB_NAME = 'image-finder';
  var DB_VERSION = 1;
  var dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        var d = req.result;
        if (!d.objectStoreNames.contains('items')) d.createObjectStore('items', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('inbox')) d.createObjectStore('inbox', { keyPath: 'k', autoIncrement: true });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
    return dbp;
  }
  function store(name, mode) { return db().then(function (d) { return d.transaction(name, mode).objectStore(name); }); }
  function reqP(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
  function idbGetAll(name) { return store(name, 'readonly').then(function (s) { return reqP(s.getAll()); }); }
  function idbGet(name, key) { return store(name, 'readonly').then(function (s) { return reqP(s.get(key)); }); }
  function idbPut(name, val) { return store(name, 'readwrite').then(function (s) { return reqP(s.put(val)); }); }
  function idbDel(name, key) { return store(name, 'readwrite').then(function (s) { return reqP(s.delete(key)); }); }
  function idbClear(name) { return store(name, 'readwrite').then(function (s) { return reqP(s.clear()); }); }

  // ---------- state ----------
  var items = [];
  var byId = {};
  var searchCache = {};
  var dataVersion = 0;          // bumps on every change; duplicate groups are recomputed only when it moves
  var seenKeys = {};            // name|size|date of files already in the list (skip without re-reading)
  var thumbUrls = {};
  var ui = { view: 'search', type: 'All', formats: [], size: '', from: '', to: '', shown: PAGE_SIZE, detailId: null };
  var queue = { running: false, paused: false, done: 0, total: 0, label: '' };

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function toast(msg, ms) {
    var t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, ms || 2600);
  }

  function fileKey(name, size, lastModified) { return name + '|' + size + '|' + (lastModified || 0); }
  function saveItem(it) {
    byId[it.id] = it;
    dataVersion++;
    delete searchCache[it.id];
    return idbPut('items', it);
  }

  // ---------- script loader ----------
  var loaded = {};
  function loadScript(src) {
    if (loaded[src]) return loaded[src];
    loaded[src] = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.async = true; s.crossOrigin = 'anonymous';
      s.onload = resolve;
      s.onerror = function () { delete loaded[src]; reject(new Error('Could not load ' + src + ' (check internet)')); };
      document.head.appendChild(s);
    });
    return loaded[src];
  }

  // ---------- image helpers ----------
  function decodeImage(blob) {
    if (window.createImageBitmap) {
      return createImageBitmap(blob, { imageOrientation: 'from-image' }).catch(function () { return decodeViaImg(blob); });
    }
    return decodeViaImg(blob);
  }
  function decodeViaImg(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () { resolve(img); setTimeout(function () { URL.revokeObjectURL(url); }, 1000); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Cannot read this image format on this phone')); };
      img.src = url;
    });
  }
  function dims(src) { return { w: src.naturalWidth || src.width, h: src.naturalHeight || src.height }; }
  function drawScaled(src, maxPx) {
    var d = dims(src);
    var k = Math.min(1, maxPx / Math.max(d.w, d.h));
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(d.w * k)); c.height = Math.max(1, Math.round(d.h * k));
    var g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }
  function canvasBlob(c, q) {
    return new Promise(function (resolve) { c.toBlob(function (b) { resolve(b); }, 'image/jpeg', q || 0.8); });
  }
  // dHash + "looks like a document" score, both from a small copy
  function fingerprint(src) {
    var c = document.createElement('canvas');
    c.width = 17; c.height = 16;
    var g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(src, 0, 0, 17, 16);
    var px = g.getImageData(0, 0, 17, 16).data;
    var gray = [];
    for (var i = 0; i < px.length; i += 4) gray.push(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
    var s = document.createElement('canvas');
    s.width = 48; s.height = 48;
    var sg = s.getContext('2d', { willReadFrequently: true });
    sg.drawImage(src, 0, 0, 48, 48);
    var d = sg.getImageData(0, 0, 48, 48).data;
    var bright = 0, satSum = 0, n = d.length / 4;
    for (var j = 0; j < d.length; j += 4) {
      var r = d[j], gg = d[j + 1], b = d[j + 2];
      var mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
      satSum += mx ? (mx - mn) / mx : 0;
      if (mx > 195 && (mx - mn) < 40) bright++;
    }
    var brightFrac = bright / n, sat = satSum / n;
    return { dhash: C.dhashFromGray(gray, 16, 16), docLike: (brightFrac > 0.28 && sat < 0.28) || sat < 0.08 };
  }

  function sha256(buf) {
    if (!(window.crypto && crypto.subtle)) return Promise.resolve('');
    return crypto.subtle.digest('SHA-256', buf).then(function (h) {
      return Array.prototype.map.call(new Uint8Array(h), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    });
  }

  // ---------- PDF ----------
  function loadPdfjs() {
    return loadScript(CDN.pdfjs).then(function () {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = CDN.pdfWorker;
      return window.pdfjsLib;
    });
  }
  function readPdf(buf) {
    return loadPdfjs().then(function (pdfjs) {
      return pdfjs.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
    }).then(function (pdf) {
      var pages = Math.min(pdf.numPages, 10);
      var texts = [];
      var chain = Promise.resolve();
      for (var p = 1; p <= pages; p++) {
        (function (pn) {
          chain = chain.then(function () { return pdf.getPage(pn); }).then(function (page) {
            return page.getTextContent().then(function (tc) {
              var lines = [], lastY = null, line = [];
              tc.items.forEach(function (it) {
                var y = Math.round(it.transform[5]);
                if (lastY !== null && Math.abs(y - lastY) > 3) { lines.push(line.join(' ')); line = []; }
                line.push(it.str); lastY = y;
              });
              lines.push(line.join(' '));
              texts.push(lines.join('\n'));
            });
          });
        })(p);
      }
      return chain.then(function () { return pdf.getPage(1); }).then(function (page) {
        var vp = page.getViewport({ scale: 1 });
        var scale = Math.min(2.5, PREVIEW_PX / Math.max(vp.width, vp.height));
        var v2 = page.getViewport({ scale: scale });
        var c = document.createElement('canvas');
        c.width = Math.round(v2.width); c.height = Math.round(v2.height);
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        return page.render({ canvasContext: g, viewport: v2 }).promise.then(function () {
          return { canvas: c, text: texts.join('\n\n').trim(), pages: pdf.numPages, w: Math.round(vp.width), h: Math.round(vp.height) };
        });
      });
    });
  }

  // ---------- adding files ----------
  function addFiles(fileList, source) {
    var hidden = 0;
    var files = Array.prototype.filter.call(fileList || [], function (f) {
      var ok = /^image\//.test(f.type) || f.type === 'application/pdf' || /\.(jpe?g|png|webp|gif|heic|heif|bmp|avif|tiff?|pdf)$/i.test(f.name);
      if (ok && C.isHiddenPath(f.webkitRelativePath, f.name)) { hidden++; return false; }
      return ok;
    });
    if (!files.length) { toast('No images or PDFs in that selection'); return Promise.resolve(); }
    closeSheets();
    var skipped = 0, added = 0, failed = 0;
    startWork('Adding', files.length);
    var chain = Promise.resolve();
    files.forEach(function (f) {
      chain = chain.then(function () {
        return ingest(f, source).then(function (r) { if (r === 'skip') skipped++; else added++; })
          .catch(function (e) { failed++; console.warn(f.name, e); })
          .then(function () { tick(); if ((queue.done % 25) === 0) scheduleRender(); });
      });
    });
    return chain.then(function () {
      endWork();
      var msg = added + ' added';
      if (skipped) msg += ', ' + skipped + ' already in list';
      if (failed) msg += ', ' + failed + ' could not be read';
      if (hidden) msg += ', ' + hidden + ' thumbnail/trash files ignored';
      toast(msg, 3500);
      render();
      runQueue();
    });
  }

  function ingest(file, source) {
    if (seenKeys[fileKey(file.name, file.size, file.lastModified)]) return Promise.resolve('skip');
    return file.arrayBuffer().then(function (buf) {
      return sha256(buf).then(function (sha) {
        if (sha && seenKeys['sha|' + sha + '|' + file.name]) return 'skip';
        var rel = file.webkitRelativePath || '';
        var it = {
          id: uid(), name: file.name, folder: rel ? rel.split('/').slice(0, -1).join('/') : (source === 'shared' ? 'Shared to app' : source === 'camera' ? 'Camera' : ''),
          mime: file.type, format: C.formatOf(file.name, file.type), size: file.size,
          lastModified: file.lastModified || 0, addedAt: Date.now(), source: source, sha: sha,
          width: 0, height: 0, dhash: '', docLike: false,
          ocrStatus: 'pending', ocrText: '', tags: [], amounts: [], dates: []
        };
        var isPdf = it.format === 'PDF' || file.type === 'application/pdf';
        var work = isPdf ? ingestPdf(it, buf, file) : ingestImage(it, file);
        return work.then(function (blobs) {
          items.push(it);
          rememberKeys(it);
          applyAnalysis(it); // uses PDF text if any, otherwise name-based type until OCR runs
          return idbPut('blobs', Object.assign({ id: it.id }, blobs)).then(function () { return saveItem(it); });
        });
      });
    });
  }

  function rememberKeys(it) {
    seenKeys[fileKey(it.name, it.size, it.lastModified)] = 1;
    if (it.sha) seenKeys['sha|' + it.sha + '|' + it.name] = 1;
  }

  function ingestImage(it, file) {
    return decodeImage(file).then(function (src) {
      var d = dims(src);
      it.width = d.w; it.height = d.h;
      var fp = fingerprint(src);
      it.dhash = fp.dhash; it.docLike = fp.docLike || /screenshot|scan|receipt|invoice|doc/i.test(it.name);
      var big = drawScaled(src, it.docLike ? PREVIEW_PX : PREVIEW_PHOTO_PX);
      var small = drawScaled(src, THUMB_PX);
      if (src.close) src.close();
      return Promise.all([canvasBlob(small, 0.72), canvasBlob(big, it.docLike ? 0.85 : 0.75)]).then(function (b) {
        if (settings.ocrMode === 'off' || (settings.ocrMode === 'docs' && !it.docLike)) it.ocrStatus = 'skipped';
        return { thumb: b[0], preview: b[1] };
      });
    }).catch(function () {
      // e.g. HEIC on a phone that cannot decode it: keep size/format/duplicate info
      it.ocrStatus = 'unreadable';
      return { thumb: null, preview: null };
    });
  }

  function ingestPdf(it, buf, file) {
    it.docLike = true;
    return readPdf(buf).then(function (r) {
      it.width = r.w; it.height = r.h; it.pages = r.pages;
      var fp = fingerprint(r.canvas);
      it.dhash = fp.dhash;
      var small = drawScaled(r.canvas, THUMB_PX);
      return Promise.all([canvasBlob(small, 0.72), canvasBlob(r.canvas, 0.85)]).then(function (b) {
        if (r.text.replace(/\s/g, '').length > 40) { it.ocrText = r.text; it.ocrStatus = 'done'; it.textSource = 'pdf'; }
        else if (settings.ocrMode === 'off') it.ocrStatus = 'skipped';
        var out = { thumb: b[0], preview: b[1] };
        if (file.size <= MAX_PDF_KEEP) out.original = file;
        return out;
      });
    }).catch(function (e) {
      console.warn('PDF', e);
      it.ocrStatus = 'unreadable';
      return { thumb: null, preview: null, original: file.size <= MAX_PDF_KEEP ? file : null };
    });
  }

  function applyAnalysis(it) {
    var a = C.analyze(it.ocrText, it.name, { isPdf: it.format === 'PDF' });
    if (!it.aiDone) {
      it.docType = a.docType; it.vendor = a.vendor; it.total = a.total; it.currency = a.currency; it.docNo = a.docNo;
      it.docDate = a.dates[0] || '';
    }
    it.amounts = a.amounts; it.dates = a.dates;
  }

  // ---------- OCR queue ----------
  var ocr = { worker: null, lang: null, starting: null };
  function getWorker() {
    if (ocr.worker && ocr.lang === settings.lang) return Promise.resolve(ocr.worker);
    if (ocr.starting) return ocr.starting;
    ocr.starting = (ocr.worker ? ocr.worker.terminate() : Promise.resolve()).then(function () {
      setProgressText('Getting text reader ready (first time downloads ~10 MB)…');
      return loadScript(CDN.tesseract);
    }).then(function () {
      return window.Tesseract.createWorker(settings.lang.split('+'), 1, {});
    }).then(function (w) { ocr.worker = w; ocr.lang = settings.lang; ocr.starting = null; return w; })
      .catch(function (e) { ocr.starting = null; throw e; });
    return ocr.starting;
  }

  function nextPending() {
    var pend = items.filter(function (x) { return x.ocrStatus === 'pending'; });
    pend.sort(function (a, b) { return (b.docLike ? 1 : 0) - (a.docLike ? 1 : 0) || a.addedAt - b.addedAt; });
    return pend;
  }

  function runQueue() {
    if (queue.running || queue.paused) return;
    var pend = nextPending();
    var aiPend = items.filter(function (x) { return x.aiPending; });
    if (!pend.length && !aiPend.length) return;
    queue.running = true;
    startWork('Reading text', pend.length + aiPend.length);
    (function step() {
      if (queue.paused) { queue.running = false; setProgressText('Paused — ' + nextPending().length + ' left'); return; }
      var next = nextPending()[0];
      if (next) {
        ocrOne(next).then(function () { tick(); scheduleRender(); }, function (e) {
          console.warn(e); tick();
          if (/load|internet|fetch|network/i.test(String(e && e.message))) {
            queue.running = false; endWork(); toast('Text reader needs internet the first time. Try again when online.', 5000); return;
          }
        }).then(function () { if (queue.running) setTimeout(step, 30); });
        return;
      }
      var ai = items.find(function (x) { return x.aiPending; });
      if (ai && settings.aiKey) {
        queue.label = 'Smart AI read';
        aiRead(ai).catch(function (e) { ai.aiPending = false; ai.aiError = String(e.message || e); saveItem(ai); toast('AI read: ' + ai.aiError, 5000); })
          .then(function () { tick(); scheduleRender(); setTimeout(step, 300); });
        return;
      }
      items.forEach(function (x) { x.aiPending = false; });
      queue.running = false; endWork(); render();
    })();
  }

  function ocrOne(it) {
    return idbGet('blobs', it.id).then(function (b) {
      if (!b || !b.preview) { it.ocrStatus = 'unreadable'; return saveItem(it); }
      return getWorker().then(function (w) {
        setProgressText('Reading text ' + (queue.done + 1) + ' of ' + queue.total + ' — ' + it.name);
        return w.recognize(b.preview);
      }).then(function (res) {
        it.ocrText = (res.data.text || '').trim();
        it.ocrConfidence = Math.round(res.data.confidence || 0);
        it.ocrStatus = 'done';
        it.textSource = 'ocr';
        applyAnalysis(it);
        if (settings.aiAuto && settings.aiKey && /Invoice|Receipt|Quotation|Purchase order|Delivery order|Statement|Payment|Travel/.test(it.docType)) {
          it.aiPending = true; queue.total++;
        }
        return saveItem(it);
      });
    });
  }

  // ---------- Smart AI read (Gemini, optional) ----------
  var AI_TYPES = ['Invoice', 'Receipt', 'Quotation', 'Purchase order', 'Delivery order', 'Statement', 'Payment', 'Travel', 'Name card', 'Screenshot', 'Document', 'Photo'];
  function blobToBase64(blob) {
    return new Promise(function (resolve) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result).split(',')[1]); };
      r.readAsDataURL(blob);
    });
  }
  function aiRead(it) {
    if (!settings.aiKey) return Promise.reject(new Error('Add your Gemini API key in More → Smart AI read'));
    return idbGet('blobs', it.id).then(function (b) {
      if (!b || !b.preview) throw new Error('No image to read');
      return blobToBase64(b.preview);
    }).then(function (b64) {
      var prompt = 'You read business documents from photos for a Singapore company. Return ONLY JSON with keys: ' +
        'docType (one of: ' + AI_TYPES.join(', ') + '), vendor (issuer/merchant name), docDate (YYYY-MM-DD or ""), ' +
        'total (number or null, the final amount payable), currency (ISO code like SGD, THB, MYR or ""), docNo (invoice/receipt number or ""), ' +
        'summary (one short line, max 15 words), tags (array of up to 5 short lowercase keywords useful for search), ' +
        'text (all readable text, keep line breaks). Use the OCR text below only as a hint.\nOCR hint:\n' + String(it.ocrText || '').slice(0, 3000);
      var model = (settings.aiModel || 'gemini-2.5-flash').trim();
      return fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(settings.aiKey), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: 'image/jpeg', data: b64 } }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }
        })
      });
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status));
        var txt = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts.map(function (p) { return p.text || ''; }).join('');
        var data = JSON.parse(String(txt).replace(/^```(json)?|```$/g, '').trim());
        if (AI_TYPES.indexOf(data.docType) >= 0) it.docType = data.docType;
        if (data.vendor) it.vendor = String(data.vendor).slice(0, 80);
        if (data.docDate && /^\d{4}-\d{2}-\d{2}$/.test(data.docDate)) it.docDate = data.docDate;
        if (typeof data.total === 'number') it.total = data.total;
        if (data.currency) it.currency = String(data.currency).toUpperCase().slice(0, 4);
        if (data.docNo) it.docNo = String(data.docNo).slice(0, 40);
        if (data.summary) it.aiSummary = String(data.summary).slice(0, 160);
        if (data.text && String(data.text).length > String(it.ocrText || '').length * 0.6) { it.ocrText = String(data.text); it.textSource = 'ai'; }
        if (Array.isArray(data.tags)) data.tags.slice(0, 5).forEach(function (t) { t = String(t).toLowerCase().trim(); if (t && it.tags.indexOf(t) < 0) it.tags.push(t); });
        if (typeof data.total === 'number' && it.amounts.indexOf(data.total) < 0) it.amounts.push(data.total);
        it.aiDone = true; it.aiPending = false; it.aiError = '';
        if (it.ocrStatus !== 'done') it.ocrStatus = 'done';
        return saveItem(it);
      });
    });
  }

  // ---------- progress / wake lock ----------
  var wake = null;
  function startWork(label, total) {
    queue.label = label; queue.done = 0; queue.total = total;
    $('progress').hidden = false;
    updateProgress();
    if (navigator.wakeLock && !wake) navigator.wakeLock.request('screen').then(function (w) { wake = w; w.addEventListener('release', function () { wake = null; }); }).catch(function () {});
  }
  function tick() { queue.done++; updateProgress(); }
  function updateProgress() {
    var pct = queue.total ? Math.min(100, Math.round(queue.done / queue.total * 100)) : 0;
    $('progressBar').style.width = pct + '%';
    setProgressText(queue.label + ' ' + Math.min(queue.done, queue.total) + ' of ' + queue.total + ' — keep the app open');
  }
  function setProgressText(t) { $('progressText').textContent = t; }
  function endWork() {
    $('progress').hidden = true;
    setTimeout(render, 50);
    if (wake) { wake.release().catch(function () {}); wake = null; }
  }

  // ---------- rendering ----------
  var renderTimer = null;
  function scheduleRender() { clearTimeout(renderTimer); renderTimer = setTimeout(render, 250); }

  function cacheFor(it) {
    var c = searchCache[it.id];
    if (!c) { var text = C.searchText(it); c = searchCache[it.id] = { text: text, tokens: C.tokenize(text) }; }
    return c;
  }

  function currentFilters() { return { type: ui.type, formats: ui.formats, size: ui.size, from: ui.from, to: ui.to }; }

  function filtered() {
    var parsed = C.parseQuery($('q').value);
    var f = currentFilters();
    var hasQ = parsed.terms.length || parsed.phrases.length;
    var list = [];
    items.forEach(function (it) {
      if (!C.passesFilters(it, f)) return;
      var s = C.scoreItem(it, parsed, cacheFor(it));
      if (s > 0) list.push({ it: it, s: s });
    });
    var sorted = C.sortItems(list.map(function (x) { it2s[x.it.id] = x.s; return x.it; }), settings.sort);
    if (hasQ && settings.sort === 'newest') sorted.sort(function (a, b) { return (it2s[b.id] || 0) - (it2s[a.id] || 0); });
    return sorted;
  }
  var it2s = {};

  var TYPE_CHIPS = ['All', 'Documents', 'Invoice', 'Receipt', 'Payment', 'Quotation', 'Purchase order', 'Delivery order', 'Statement', 'Travel', 'Name card', 'Screenshot', 'Photo'];
  var BADGE = { Invoice: 'inv', Receipt: 'rec', Payment: 'pay', Quotation: 'quo', Travel: 'trv', Statement: 'doc', Document: 'doc', 'Purchase order': 'quo', 'Delivery order': 'doc' };

  function render() {
    var total = items.reduce(function (s, x) { return s + (x.size || 0); }, 0);
    $('libLine').textContent = items.length ? items.length.toLocaleString() + ' files · ' + C.formatBytes(total) : 'No images yet';
    renderChips();
    if (ui.view === 'search') renderResults();
    if (ui.view === 'dupes') renderDupes();
    if (ui.view === 'more') renderStats();
    updateDupeBadge();
  }

  function renderChips() {
    var counts = {};
    items.forEach(function (x) { counts[x.docType || ''] = (counts[x.docType || ''] || 0) + 1; });
    var docsN = items.filter(function (x) { return C.passesFilters(x, { type: 'Documents' }); }).length;
    var html = TYPE_CHIPS.filter(function (t) { return t === 'All' || t === ui.type || (t === 'Documents' ? docsN : counts[t]); }).map(function (t) {
      var n = t === 'All' ? items.length : t === 'Documents' ? docsN : (counts[t] || 0);
      var label = t === 'All' ? 'All' : t === 'Documents' ? 'All documents' : t + (/(s|o)$/.test(t) ? '' : 's');
      if (t === 'Travel') label = 'Travel';
      return '<button class="chip' + (ui.type === t ? ' on' : '') + '" data-type="' + esc(t) + '">' + esc(label) + '<span class="n">' + n + '</span></button>';
    }).join('');
    $('typeChips').innerHTML = html;
    var fc = (ui.formats.length ? 1 : 0) + (ui.size ? 1 : 0) + (ui.from || ui.to ? 1 : 0);
    $('filterCount').textContent = fc ? ' · ' + fc : '';
  }

  function renderResults() {
    var list = filtered();
    $('emptyState').hidden = items.length > 0;
    document.querySelector('#view-search .toolbar').hidden = !items.length;
    $('typeChips').hidden = !items.length;
    var size = list.reduce(function (s, x) { return s + (x.size || 0); }, 0);
    $('resultLine').textContent = items.length ? (list.length === items.length ? list.length + ' files' : list.length + ' of ' + items.length) + ' · ' + C.formatBytes(size) : '';
    var shown = list.slice(0, ui.shown);
    $('results').innerHTML = shown.map(card).join('') || (items.length ? '<p class="muted">Nothing matches. Try fewer words, or check Filters.</p>' : '');
    $('moreBtn').hidden = list.length <= ui.shown;
    observeThumbs($('results'));
  }

  function moneyLine(it) {
    if (it.total == null) return '';
    var cur = it.currency && it.currency !== '$' ? it.currency + ' ' : '$';
    return cur + Number(it.total).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function card(it) {
    var badge = it.docType && it.docType !== 'Photo' ? '<span class="badge ' + (BADGE[it.docType] || '') + '">' + esc(it.docType) + '</span>' : '';
    var st = it.ocrStatus === 'pending' ? '<span class="status">⏳</span>' : it.aiPending ? '<span class="status">✨…</span>' : it.ocrStatus === 'unreadable' ? '<span class="status">⚠︎</span>' : '';
    var sub = it.vendor || it.aiSummary || it.folder || '';
    var dim = it.width ? it.width + '×' + it.height : '';
    return '<button class="item" data-id="' + it.id + '">' +
      '<span class="thumb" data-thumb="' + it.id + '"></span>' + badge + st +
      '<div class="meta"><div class="name">' + esc(it.name) + '</div>' +
      (moneyLine(it) ? '<div class="money">' + esc(moneyLine(it)) + (it.docDate ? ' <span class="muted small">' + esc(it.docDate) + '</span>' : '') + '</div>' : '') +
      (sub ? '<div class="line">' + esc(sub) + '</div>' : '') +
      '<div class="line">' + esc(it.format) + ' · ' + C.formatBytes(it.size) + (dim ? ' · ' + dim : '') + (it.pages ? ' · ' + it.pages + ' pg' : '') + '</div></div></button>';
  }

  // lazy thumbnails
  var io = 'IntersectionObserver' in window ? new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) { io.unobserve(e.target); loadThumb(e.target); } });
  }, { rootMargin: '300px' }) : null;
  function observeThumbs(root) {
    root.querySelectorAll('[data-thumb]').forEach(function (el) {
      var id = el.getAttribute('data-thumb');
      if (thumbUrls[id]) el.style.backgroundImage = 'url(' + thumbUrls[id] + ')';
      else if (io) io.observe(el); else loadThumb(el);
    });
  }
  function loadThumb(el) {
    var id = el.getAttribute('data-thumb');
    if (thumbUrls[id]) { el.style.backgroundImage = 'url(' + thumbUrls[id] + ')'; return; }
    idbGet('blobs', id).then(function (b) {
      if (b && b.thumb) {
        thumbUrls[id] = URL.createObjectURL(b.thumb);
        el.style.backgroundImage = 'url(' + thumbUrls[id] + ')';
      } else {
        var it = byId[id];
        el.style.display = 'grid'; el.style.placeItems = 'center'; el.style.fontSize = '30px';
        el.textContent = it && it.format === 'PDF' ? '📄' : '🖼️';
      }
    });
  }

  // duplicates
  var dupeCache = {};
  function busy() { return queue.running || !$('progress').hidden; }
  // allowStale: while adding/reading thousands of files, reuse the last result instead of recomputing
  function dupeGroups(level, allowStale) {
    if (level === undefined) level = settings.dupeLevel;
    var c = dupeCache[level];
    if (c && (c.ver === dataVersion || (allowStale && busy()))) return c.groups;
    var groups = C.groupDuplicates(items, level);
    dupeCache[level] = { ver: dataVersion, groups: groups };
    return groups;
  }
  function updateDupeBadge() {
    if (busy() && !dupeCache[5]) return;
    var n = dupeGroups(5, true).length;
    var b = $('dupeBadge'); b.hidden = !n; b.textContent = n;
  }
  function renderDupes() {
    document.querySelectorAll('#dupeLevel button').forEach(function (b) { b.classList.toggle('on', +b.dataset.v === settings.dupeLevel); });
    var groups = dupeGroups(undefined, true);
    var waste = groups.reduce(function (s, g) { return s + g.waste; }, 0);
    var extra = groups.reduce(function (s, g) { return s + g.items.length - 1; }, 0);
    $('dupeSummary').textContent = groups.length ? groups.length + ' groups · ' + extra + ' extra copies · ' + C.formatBytes(waste) + ' could be freed' : (items.length ? 'No duplicates found 🎉' : 'Add images first');
    $('dupeGroups').innerHTML = groups.slice(0, 150).map(function (g) {
      return '<div class="dgroup"><div class="head"><b>' + (g.kind === 'exact' ? 'Exact copies' : 'Look alike') + ' · ' + g.items.length + '</b><span class="muted">' + C.formatBytes(g.waste) + ' extra</span></div><div class="dstrip">' +
        g.items.map(function (it) {
          return '<div class="dcell"><div class="thumb" data-thumb="' + it.id + '" data-open="' + it.id + '"></div>' + (it.id === g.keep ? '<span class="keep">Keep</span>' : '') +
            '<div class="nm">' + esc(it.name) + '</div><div class="ln">' + esc(it.folder || '—') + '</div><div class="ln">' + C.formatBytes(it.size) + (it.width ? ' · ' + it.width + '×' + it.height : '') + '</div>' +
            (it.id !== g.keep ? '<button class="link" data-remove="' + it.id + '">Remove from list</button>' : '') + '</div>';
        }).join('') + '</div></div>';
    }).join('');
    observeThumbs($('dupeGroups'));
  }

  function renderStats() {
    var total = items.reduce(function (s, x) { return s + (x.size || 0); }, 0);
    var done = items.filter(function (x) { return x.ocrStatus === 'done'; }).length;
    var pend = items.filter(function (x) { return x.ocrStatus === 'pending'; }).length;
    var docs = items.filter(function (x) { return C.passesFilters(x, { type: 'Documents' }); }).length;
    var byFmt = {};
    items.forEach(function (x) { var f = byFmt[x.format] = byFmt[x.format] || { n: 0, s: 0 }; f.n++; f.s += x.size || 0; });
    var fmts = Object.keys(byFmt).sort(function (a, b) { return byFmt[b].s - byFmt[a].s; });
    var maxS = fmts.length ? byFmt[fmts[0]].s : 1;
    $('stats').innerHTML = '<div class="stat-grid">' +
      '<div class="stat"><b>' + items.length.toLocaleString() + '</b><span>files</span></div>' +
      '<div class="stat"><b>' + C.formatBytes(total) + '</b><span>total size</span></div>' +
      '<div class="stat"><b>' + docs + '</b><span>documents found</span></div>' +
      '<div class="stat"><b>' + done + (pend ? ' <small class="muted">+' + pend + ' waiting</small>' : '') + '</b><span>text read</span></div></div>' +
      '<div class="bars">' + fmts.map(function (f) {
        return '<div class="r"><span>' + esc(f) + ' <span class="muted">' + byFmt[f].n + '</span></span><div class="t"><div style="width:' + Math.max(2, byFmt[f].s / maxS * 100) + '%"></div></div><span class="v">' + C.formatBytes(byFmt[f].s) + '</span></div>';
      }).join('') + '</div>';
    $('verLine').textContent = APP_VERSION + ' (' + BUILD + ')';
  }

  // detail
  var detailUrl = null;
  function openDetail(id) {
    var it = byId[id]; if (!it) return;
    ui.detailId = id;
    $('detail').hidden = false;
    history.pushState({ detail: id }, '');
    fillDetail(it);
    idbGet('blobs', id).then(function (b) {
      if (detailUrl) URL.revokeObjectURL(detailUrl);
      detailUrl = b && (b.preview || b.thumb) ? URL.createObjectURL(b.preview || b.thumb) : null;
      $('dImg').src = detailUrl || '';
      $('dImg').hidden = !detailUrl;
    });
  }
  function fillDetail(it) {
    $('dTitle').textContent = it.name;
    var rows = [
      ['Type', (it.docType || '—') + (it.aiDone ? ' ✨' : '')],
      ['Vendor', it.vendor], ['Number', it.docNo], ['Date', it.docDate], ['Total', moneyLine(it)],
      ['Summary', it.aiSummary],
      ['Format', it.format + (it.pages ? ' · ' + it.pages + (it.pages === 1 ? ' page' : ' pages') : '')], ['Size', C.formatBytes(it.size) + ' (' + (it.size || 0).toLocaleString() + ' bytes)'],
      ['Dimensions', it.width ? it.width + ' × ' + it.height + ' px (' + (it.width * it.height / 1e6).toFixed(1) + ' MP)' : ''],
      ['Folder', it.folder], ['File date', it.lastModified ? new Date(it.lastModified).toLocaleString() : ''],
      ['Added', new Date(it.addedAt).toLocaleString()],
      ['Text', it.ocrStatus === 'done' ? (it.textSource === 'pdf' ? 'from PDF' : it.textSource === 'ai' ? 'Smart AI read' : 'OCR' + (it.ocrConfidence ? ' · ' + it.ocrConfidence + '% sure' : '')) : it.ocrStatus === 'pending' ? 'waiting to be read' : it.ocrStatus === 'skipped' ? 'not read (setting)' : 'could not read this image']
    ];
    var dupes = dupeGroups(5, true).find(function (g) { return g.items.some(function (x) { return x.id === it.id; }); });
    if (dupes) rows.push(['Duplicates', (dupes.items.length - 1) + ' other cop' + (dupes.items.length > 2 ? 'ies' : 'y') + (dupes.keep === it.id ? ' · this is the best one' : '')]);
    if (it.aiError) rows.push(['AI note', it.aiError]);
    $('dFacts').innerHTML = rows.filter(function (r) { return r[1]; }).map(function (r) { return '<dt>' + r[0] + '</dt><dd>' + esc(r[1]) + '</dd>'; }).join('');
    $('dTags').innerHTML = (it.tags || []).map(function (t) { return '<span class="chip tag-chip" data-tag="' + esc(t) + '">' + esc(t) + '<span class="x">✕</span></span>'; }).join('');
    $('dText').innerHTML = highlight(it.ocrText || (it.ocrStatus === 'pending' ? 'Waiting to be read…' : '(no text found)'), $('q').value);
    $('dAI').textContent = it.aiDone ? '✨ Smart AI read again' : '✨ Smart AI read';
  }
  function highlight(text, q) {
    var html = esc(text);
    var terms = C.parseQuery(q).terms.filter(function (t) { return t.length > 1; }).map(function (t) { return t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); });
    if (!terms.length) return html;
    return html.replace(new RegExp('(' + terms.join('|') + ')', 'gi'), '<mark>$1</mark>');
  }
  function closeDetail() {
    $('detail').hidden = true; ui.detailId = null;
    if (detailUrl) { URL.revokeObjectURL(detailUrl); detailUrl = null; }
    render();
  }

  function removeItem(id) {
    var gone = byId[id];
    if (gone) { delete seenKeys[fileKey(gone.name, gone.size, gone.lastModified)]; delete seenKeys['sha|' + gone.sha + '|' + gone.name]; }
    dataVersion++;
    items = items.filter(function (x) { return x.id !== id; });
    delete byId[id]; delete searchCache[id];
    if (thumbUrls[id]) { URL.revokeObjectURL(thumbUrls[id]); delete thumbUrls[id]; }
    return Promise.all([idbDel('items', id), idbDel('blobs', id)]);
  }

  function closeSheets() { $('addSheet').hidden = true; $('filterSheet').hidden = true; }

  function showView(v) {
    ui.view = v;
    document.querySelectorAll('.view').forEach(function (s) { s.classList.toggle('active', s.id === 'view-' + v); });
    document.querySelectorAll('.tabs [data-view]').forEach(function (b) { b.classList.toggle('on', b.dataset.view === v); });
    window.scrollTo(0, 0);
    render();
  }

  function renderFormatChips() {
    var fmts = {};
    items.forEach(function (x) { fmts[x.format] = (fmts[x.format] || 0) + 1; });
    $('formatChips').innerHTML = Object.keys(fmts).sort().map(function (f) {
      return '<button class="chip' + (ui.formats.indexOf(f) >= 0 ? ' on' : '') + '" data-fmt="' + esc(f) + '">' + esc(f) + '<span class="n">' + fmts[f] + '</span></button>';
    }).join('') || '<span class="muted small">Add images first</span>';
    document.querySelectorAll('#sizeSeg button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === ui.size); });
    $('fromDate').value = ui.from; $('toDate').value = ui.to;
  }

  function download(name, text, type) {
    var blob = new Blob([text], { type: type || 'text/csv' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ---------- events ----------
  function wire() {
    var qTimer;
    $('q').addEventListener('input', function () { clearTimeout(qTimer); qTimer = setTimeout(function () { ui.shown = PAGE_SIZE; renderResults(); }, 150); });
    $('typeChips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-type]'); if (!b) return;
      ui.type = b.dataset.type; ui.shown = PAGE_SIZE; render();
    });
    $('sortSel').value = settings.sort;
    $('sortSel').addEventListener('change', function () { settings.sort = this.value; saveSettings(); renderResults(); });
    $('moreBtn').addEventListener('click', function () { ui.shown += PAGE_SIZE; renderResults(); });
    $('results').addEventListener('click', function (e) { var c = e.target.closest('.item'); if (c) openDetail(c.dataset.id); });

    document.querySelectorAll('.tabs [data-view]').forEach(function (b) { b.addEventListener('click', function () { showView(b.dataset.view); }); });
    document.addEventListener('click', function (e) {
      if (e.target.closest('[data-add]')) { $('addSheet').hidden = false; return; }
      if (e.target.closest('[data-close]')) {
        if (!$('detail').hidden && e.target.closest('#detail')) { history.back(); return; }
        closeSheets(); render();
      }
    });
    ['addSheet', 'filterSheet'].forEach(function (id) {
      $(id).addEventListener('click', function (e) { if (e.target === this) { closeSheets(); render(); } });
    });
    $('pickFiles').addEventListener('click', function () { $('fileInput').click(); });
    $('pickFolder').addEventListener('click', function () { $('folderInput').click(); });
    $('pickCamera').addEventListener('click', function () { $('cameraInput').click(); });
    $('fileInput').addEventListener('change', function () { addFiles(this.files, 'picked'); this.value = ''; });
    $('folderInput').addEventListener('change', function () { addFiles(this.files, 'folder'); this.value = ''; });
    $('cameraInput').addEventListener('change', function () { addFiles(this.files, 'camera'); this.value = ''; });
    if (!('webkitdirectory' in document.createElement('input'))) $('pickFolder').hidden = true;

    $('filterBtn').addEventListener('click', function () { renderFormatChips(); $('filterSheet').hidden = false; });
    $('formatChips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-fmt]'); if (!b) return;
      var f = b.dataset.fmt, i = ui.formats.indexOf(f);
      if (i >= 0) ui.formats.splice(i, 1); else ui.formats.push(f);
      renderFormatChips(); renderResults(); renderChips();
    });
    $('sizeSeg').addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; ui.size = b.dataset.v; renderFormatChips(); renderResults(); renderChips(); });
    $('fromDate').addEventListener('change', function () { ui.from = this.value; renderResults(); renderChips(); });
    $('toDate').addEventListener('change', function () { ui.to = this.value; renderResults(); renderChips(); });
    $('clearFilters').addEventListener('click', function () { ui.formats = []; ui.size = ''; ui.from = ''; ui.to = ''; renderFormatChips(); renderResults(); renderChips(); });

    $('dupeLevel').addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; settings.dupeLevel = +b.dataset.v; saveSettings(); renderDupes(); });
    $('dupeGroups').addEventListener('click', function (e) {
      var r = e.target.closest('[data-remove]');
      if (r) { removeItem(r.dataset.remove).then(function () { toast('Removed from list'); render(); }); return; }
      var o = e.target.closest('[data-open]'); if (o) openDetail(o.dataset.open);
    });

    // detail actions
    window.addEventListener('popstate', function () { if (!$('detail').hidden) closeDetail(); });
    $('dCopy').addEventListener('click', function () {
      var it = byId[ui.detailId]; if (!it) return;
      navigator.clipboard.writeText(it.ocrText || '').then(function () { toast('Text copied'); }, function () { toast('Could not copy'); });
    });
    $('dShare').addEventListener('click', function () {
      var it = byId[ui.detailId]; if (!it) return;
      idbGet('blobs', it.id).then(function (b) {
        var file = b && b.original ? new File([b.original], it.name, { type: b.original.type || 'application/pdf' })
          : b && b.preview ? new File([b.preview], it.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' }) : null;
        if (file && navigator.canShare && navigator.canShare({ files: [file] })) return navigator.share({ files: [file], title: it.name, text: it.aiSummary || it.vendor || '' });
        if (file) { var a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); return; }
        toast('Nothing to share for this file');
      }).catch(function () {});
    });
    function addTag() {
      var it = byId[ui.detailId]; var v = $('dTagInput').value.trim().toLowerCase(); if (!it || !v) return;
      if (it.tags.indexOf(v) < 0) it.tags.push(v);
      $('dTagInput').value = '';
      saveItem(it).then(function () { fillDetail(it); });
    }
    $('dTagAdd').addEventListener('click', addTag);
    $('dTagInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') addTag(); });
    $('dTags').addEventListener('click', function (e) {
      var c = e.target.closest('[data-tag]'); var it = byId[ui.detailId]; if (!c || !it) return;
      it.tags = it.tags.filter(function (t) { return t !== c.dataset.tag; });
      saveItem(it).then(function () { fillDetail(it); });
    });
    $('dReread').addEventListener('click', function () {
      var it = byId[ui.detailId]; if (!it) return;
      it.ocrStatus = 'pending'; it.aiDone = false;
      saveItem(it).then(function () { fillDetail(it); toast('Reading again…'); runQueue(); });
    });
    $('dAI').addEventListener('click', function () {
      var it = byId[ui.detailId]; if (!it) return;
      if (!settings.aiKey) { toast('Add your Gemini API key first (More tab)', 4000); return; }
      $('dAI').textContent = '✨ Reading…';
      aiRead(it).then(function () { fillDetail(it); toast('Smart AI read done'); }, function (e) { toast('AI read: ' + e.message, 5000); fillDetail(it); });
    });
    $('dRemove').addEventListener('click', function () {
      var id = ui.detailId; if (!id) return;
      removeItem(id).then(function () { history.back(); toast('Removed from list (your phone file is untouched)'); });
    });

    // settings
    $('langSel').value = settings.lang;
    $('ocrMode').value = settings.ocrMode;
    $('langSel').addEventListener('change', function () { settings.lang = this.value; saveSettings(); toast('Language saved. New images use it; tap "Read again" for old ones.', 4000); });
    $('ocrMode').addEventListener('change', function () { settings.ocrMode = this.value; saveSettings(); });
    $('rereadBtn').addEventListener('click', function () {
      var n = 0;
      items.forEach(function (it) {
        if (it.textSource === 'pdf' || it.ocrStatus === 'unreadable' || it.aiDone) return;
        if (settings.ocrMode === 'off' || (settings.ocrMode === 'docs' && !it.docLike)) { if (it.ocrStatus === 'pending') it.ocrStatus = 'skipped'; return; }
        it.ocrStatus = 'pending'; n++; saveItem(it);
      });
      toast(n + ' images queued'); runQueue();
    });
    $('aiKey').value = settings.aiKey; $('aiModel').value = settings.aiModel; $('aiAuto').checked = !!settings.aiAuto;
    $('aiSave').addEventListener('click', function () {
      settings.aiKey = $('aiKey').value.trim(); settings.aiModel = $('aiModel').value.trim() || 'gemini-2.5-flash'; settings.aiAuto = $('aiAuto').checked;
      saveSettings(); toast('Saved on this phone');
    });
    $('aiAllBtn').addEventListener('click', function () {
      if (!settings.aiKey) { toast('Paste your Gemini API key and tap Save first', 4000); return; }
      var n = 0;
      items.forEach(function (it) { if (!it.aiDone && C.passesFilters(it, { type: 'Documents' })) { it.aiPending = true; n++; } });
      toast(n ? n + ' documents queued for Smart AI read' : 'No unread documents'); runQueue();
    });
    $('csvBtn').addEventListener('click', function () { download('image-finder-' + new Date().toISOString().slice(0, 10) + '.csv', C.toCSV(items)); });
    $('csvDocsBtn').addEventListener('click', function () {
      var docs = items.filter(function (x) { return /Invoice|Receipt|Payment/.test(x.docType || ''); });
      download('invoices-receipts-' + new Date().toISOString().slice(0, 10) + '.csv', C.toCSV(C.sortItems(docs, 'filedate')));
    });
    $('clearBtn').addEventListener('click', function () {
      var b = this;
      if (b.dataset.armed) {
        Promise.all([idbClear('items'), idbClear('blobs')]).then(function () {
          items = []; byId = {}; searchCache = {}; seenKeys = {}; dataVersion++;
          Object.keys(thumbUrls).forEach(function (k) { URL.revokeObjectURL(thumbUrls[k]); }); thumbUrls = {};
          delete b.dataset.armed; b.textContent = 'Clear everything'; toast('Cleared. Your phone files are untouched.'); render();
        });
      } else { b.dataset.armed = '1'; b.textContent = 'Tap again to clear the whole list'; setTimeout(function () { delete b.dataset.armed; b.textContent = 'Clear everything'; }, 4000); }
    });
    $('pauseBtn').addEventListener('click', function () {
      queue.paused = !queue.paused;
      this.textContent = queue.paused ? 'Resume' : 'Pause';
      if (!queue.paused) runQueue();
    });

    // voice search
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) $('micBtn').hidden = true;
    $('micBtn').addEventListener('click', function () {
      if (!SR) return;
      var r = new SR(); r.lang = 'en-SG'; r.interimResults = true;
      var btn = this; btn.classList.add('listening');
      r.onresult = function (e) { var t = ''; for (var i = 0; i < e.results.length; i++) t += e.results[i][0].transcript; $('q').value = t.replace(/\.$/, ''); renderResults(); };
      r.onend = r.onerror = function () { btn.classList.remove('listening'); };
      r.start();
    });

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') {
        if (swReg) swReg.update().catch(function () {});
        checkInbox();
        if (queue.running && navigator.wakeLock && !wake) navigator.wakeLock.request('screen').then(function (w) { wake = w; }).catch(function () {});
      }
    });
  }

  // ---------- share target inbox (files shared from Gallery) ----------
  function checkInbox() {
    return idbGetAll('inbox').then(function (rows) {
      if (!rows.length) return;
      var files = rows.map(function (r) { return new File([r.file], r.name || 'shared.jpg', { type: r.type || r.file.type, lastModified: r.lastModified || Date.now() }); });
      return idbClear('inbox').then(function () { showView('search'); return addFiles(files, 'shared'); });
    }).catch(function (e) { console.warn('inbox', e); });
  }

  // ---------- install (PWA) ----------
  var deferredPrompt = null;
  function isStandalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone; }
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); deferredPrompt = e;
    document.querySelectorAll('[data-install]').forEach(function (b) { b.hidden = false; });
    maybeShowInstallCard();
  });
  window.addEventListener('appinstalled', function () { $('installCard').hidden = true; deferredPrompt = null; toast('Installed — find Image Finder on your home screen'); });
  function dismissedRecently() { try { return Date.now() - (+localStorage.getItem('if.installLater') || 0) < 3 * 864e5; } catch (e) { return false; } }
  function maybeShowInstallCard() {
    if (isStandalone() || dismissedRecently()) return;
    $('installCard').hidden = false;
    $('installBtn').textContent = deferredPrompt ? 'Install' : 'How?';
  }
  function doInstall() {
    if (isStandalone()) { toast('Already installed. To add it to another phone, open this address in Chrome there.', 5000); return; }
    if (deferredPrompt) {
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then(function (c) { if (c.outcome === 'accepted') $('installCard').hidden = true; deferredPrompt = null; });
    } else {
      $('installCard').hidden = false;
      $('installHint').textContent = 'Chrome ⋮ → Add to Home screen → Install. Opened from WhatsApp? ⋮ → Open in Chrome first.';
      $('installBtn').textContent = 'How?';
    }
  }
  function wireInstall() {
    $('installBtn').addEventListener('click', doInstall);
    $('installLater').addEventListener('click', function () { $('installCard').hidden = true; try { localStorage.setItem('if.installLater', String(Date.now())); } catch (e) { /* ignore */ } });
    document.querySelectorAll('[data-install]').forEach(function (b) { b.addEventListener('click', doInstall); });
    if (isStandalone()) {
      $('installTop').hidden = true;
      $('installMore').textContent = '✅ Installed on this phone';
      $('installNote').textContent = 'To put it on another phone, open this same address in Chrome there.';
    }
    setTimeout(function () { if (!deferredPrompt) maybeShowInstallCard(); }, 4000);
  }

  // ---------- service worker + auto-update ----------
  var swReg = null;
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { scope: './' }).then(function (reg) {
      swReg = reg;
      setInterval(function () { reg.update().catch(function () {}); }, 30 * 60 * 1000);
    }).catch(function (e) { console.warn('SW', e); });
    var reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController || reloading) { hadController = true; return; }
      if (queue.running || !$('progress').hidden) { toast('App updated — it will refresh next time you open it', 4000); return; }
      reloading = true;
      try { sessionStorage.setItem('if.updated', '1'); } catch (e) { /* ignore */ }
      location.reload();
    });
    try { if (sessionStorage.getItem('if.updated')) { sessionStorage.removeItem('if.updated'); setTimeout(function () { toast('Updated to version ' + APP_VERSION); }, 600); } } catch (e) { /* ignore */ }
  }

  // ---------- start ----------
  function start() {
    wire();
    wireInstall();
    registerSW();
    idbGetAll('items').then(function (rows) {
      items = rows; byId = {};
      rows.forEach(function (r) { byId[r.id] = r; rememberKeys(r); if (r.aiPending) r.aiPending = false; });
      render();
      return checkInbox();
    }).then(function () {
      if (location.search.indexOf('add=1') >= 0) $('addSheet').hidden = false;
      if (location.search.indexOf('view=dupes') >= 0) showView('dupes');
      runQueue();
    }).catch(function (e) {
      console.error(e);
      toast('Storage is blocked in this browser. Open the app in Chrome (not private mode).', 6000);
      render();
    });
  }
  // test hook
  window.__IF = { get items() { return items; }, addFiles: addFiles, runQueue: runQueue, version: APP_VERSION };
  start();
})();
