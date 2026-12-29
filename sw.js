/* Moto Service Story — service worker PWA.
   Cache'uje WYŁĄCZNIE statyczne zasoby aplikacji (HTML/CSS/JS/ikony).
   Wywołania Supabase/API i dane użytkowników NIGDY nie trafiają do cache:
   obsługiwane są tylko żądania GET z tego samego pochodzenia (same-origin),
   a Supabase działa na innym originie, więc zawsze idzie prosto do sieci.
   Strategia: HTML network-first (świeża wersja, cache tylko jako fallback
   offline), assets cache-first z odświeżaniem w tle. */
'use strict';

var CACHE_VERSION = 'mss-pwa-v10';
var PRECACHE = [
  './',
  'index.html',
  'oferta.html',
  'manifest.webmanifest',
  'assets/app.css',
  'assets/logic.js',
  'assets/code-scanner.js',
  'assets/qrcode.js',
  'assets/pwa.js',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
  'assets/icons/icon-maskable-192.png',
  'assets/icons/icon-maskable-512.png',
  'assets/icons/apple-touch-icon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then(function (cache) { return cache.addAll(PRECACHE); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        return key === CACHE_VERSION ? null : caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);
  // Tylko własny origin: Supabase/API/zewnętrzne CDN zawsze prosto do sieci.
  if (url.origin !== self.location.origin) return;
  // Widok QR (public.html) zawsze świeży z sieci — mechanik/kupujący ma
  // widzieć aktualną historię, a strona i tak potrzebuje Supabase.
  if (url.pathname.endsWith('/public.html')) return;

  var isHtml = req.mode === 'navigate' ||
    (req.headers.get('accept') || '').indexOf('text/html') !== -1;

  if (isHtml) {
    // Network-first: świeża wersja aplikacji, cache tylko offline.
    event.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE_VERSION).then(function (cache) { cache.put(req, copy); });
        return res;
      }).catch(function () {
        return caches.match(req).then(function (hit) {
          return hit || caches.match('index.html');
        });
      })
    );
    return;
  }

  // Assets (CSS/JS/ikony/manifest): cache-first + odświeżenie w tle.
  event.respondWith(
    caches.match(req).then(function (hit) {
      var network = fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE_VERSION).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      }).catch(function () { return hit; });
      return hit || network;
    })
  );
});
