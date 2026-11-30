/* Image Finder service worker
 * - App files: network first (so every GitHub push reaches the phone), cached copy when offline.
 * - Text-reader / PDF libraries from CDN: cached after first use, so OCR works offline.
 * - Share target: images shared from Gallery are put in the "inbox" store for the app to pick up.
 * No user data is ever sent anywhere by this worker.
 */
var VERSION = '1.0.0+202611300621';
var SHELL = 'if-shell-' + VERSION;
var LIBS = 'if-libs-v1';
var SHELL_FILES = ['./', 'index.html', 'styles.css', 'core.js', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', function (e) {
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then(function (c) { return c.addAll(SHELL_FILES); }).catch(function () {}));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('if-shell-') === 0 && k !== SHELL; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function openDB() {
  return new Promise(function (resolve, reject) {
    var req = indexedDB.open('image-finder', 1);
    req.onupgradeneeded = function () {
      var d = req.result;
      if (!d.objectStoreNames.contains('items')) d.createObjectStore('items', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('inbox')) d.createObjectStore('inbox', { keyPath: 'k', autoIncrement: true });
    };
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error); };
  });
}

function handleShare(request) {
  return request.formData().then(function (form) {
    var files = form.getAll('files').filter(function (f) { return f && typeof f === 'object' && f.size; });
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('inbox', 'readwrite');
        var st = tx.objectStore('inbox');
        files.forEach(function (f) { st.add({ file: f, name: f.name, type: f.type, lastModified: f.lastModified }); });
        tx.oncomplete = resolve; tx.onerror = function () { reject(tx.error); };
      });
    });
  }).then(function () {
    return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
  }).catch(function () {
    return Response.redirect(new URL('./?shared=error', self.registration.scope).href, 303);
  });
}

var OFFLINE = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title>' +
  '<body style="font-family:system-ui;padding:40px 20px;text-align:center"><h2>No connection</h2><p>Image Finder could not load.</p>' +
  '<button onclick="location.reload()" style="font-size:16px;padding:10px 18px">Try again</button></body>';

self.addEventListener('fetch', function (e) {
  var req = e.request;
  var url = new URL(req.url);

  if (req.method === 'POST' && url.pathname.endsWith('/share')) { e.respondWith(handleShare(req)); return; }
  if (req.method !== 'GET') return;

  // CDN libraries (tesseract, pdf.js, language data): cache first
  if (/cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|tessdata/.test(url.hostname + url.pathname) && url.origin !== self.location.origin) {
    e.respondWith(caches.open(LIBS).then(function (c) {
      return c.match(req).then(function (hit) {
        return hit || fetch(req).then(function (res) { if (res.ok || res.type === 'opaque') c.put(req, res.clone()); return res; });
      });
    }));
    return;
  }

  if (url.origin !== self.location.origin) return;

  // app files: network first, cache fallback
  e.respondWith(fetch(req, { cache: 'no-cache' }).then(function (res) {
    if (res.ok) { var copy = res.clone(); caches.open(SHELL).then(function (c) { c.put(req, copy); }); }
    return res;
  }).catch(function () {
    return caches.match(req, { ignoreSearch: req.mode === 'navigate' }).then(function (hit) {
      if (hit) return hit;
      if (req.mode === 'navigate') return caches.match('./').then(function (h) { return h || new Response(OFFLINE, { headers: { 'Content-Type': 'text/html' } }); });
      return Response.error();
    });
  }));
});
