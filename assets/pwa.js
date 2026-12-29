/* Moto Service Story — instalacja PWA.
   Rejestruje service worker i pokazuje dyskretny kafelek instalacji:
   - Android/Chrome: po zdarzeniu beforeinstallprompt (natywny prompt),
   - iOS Safari: krótka instrukcja Udostępnij → Dodaj do ekranu początkowego.
   Kafelek nie pokazuje się, gdy aplikacja działa już jako zainstalowana
   (standalone) albo użytkownik go zamknął (localStorage). */
(function () {
  'use strict';

  if ('serviceWorker' in navigator) {
    // Wymuszenie aktualizacji: nowy SW przejmuje kontrolę (skipWaiting +
    // clients.claim w sw.js), a strona przeładowuje się dokładnie raz,
    // żeby telefon sam pobrał nową wersję bez czyszczenia danych.
    var hadController = !!navigator.serviceWorker.controller;
    var reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController || reloading) return; // pierwsza instalacja: bez reloadu
      reloading = true;
      window.location.reload();
    });
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
        .then(function (reg) {
          reg.update().catch(function () {});
          document.addEventListener('visibilitychange', function () {
            if (document.visibilityState === 'visible') reg.update().catch(function () {});
          });
        })
        .catch(function () { /* PWA opcjonalna */ });
    });
  }

  var DISMISS_KEY = 'mss-install-dismissed';
  var deferredPrompt = null;

  function isStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
  }
  function isIos() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function dismissed() {
    try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch (e) { return false; }
  }

  function showTile(mode) {
    var tile = document.getElementById('installTile');
    if (!tile || isStandalone() || dismissed()) return;
    var btn = document.getElementById('installBtn');
    var hint = document.getElementById('installHint');
    if (mode === 'prompt') {
      btn.classList.remove('hidden');
      hint.classList.add('hidden');
    } else {
      btn.classList.add('hidden');
      hint.classList.remove('hidden');
    }
    tile.classList.remove('hidden');
  }
  function hideTile() {
    var tile = document.getElementById('installTile');
    if (tile) tile.classList.add('hidden');
  }

  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    deferredPrompt = event;
    showTile('prompt');
  });

  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    hideTile();
  });

  document.addEventListener('DOMContentLoaded', function () {
    var btn = document.getElementById('installBtn');
    var close = document.getElementById('installClose');
    if (btn) {
      btn.addEventListener('click', function () {
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        deferredPrompt.userChoice.then(function () {
          deferredPrompt = null;
          hideTile();
        });
      });
    }
    if (close) {
      close.addEventListener('click', function () {
        try { localStorage.setItem(DISMISS_KEY, '1'); } catch (e) { /* ignoruj */ }
        hideTile();
      });
    }
    // iOS nie ma beforeinstallprompt — pokaż instrukcję ręcznej instalacji.
    if (isIos() && !isStandalone()) showTile('ios');
  });
})();
