/* Moto Service Story — instalacja PWA.
   Rejestruje service worker i obsługuje stały, wyraźny przycisk
   „Pobierz aplikację” (ekran logowania i strona oferty) oraz małą
   kostkę „Zainstaluj aplikację” na starcie po zalogowaniu:
   - Android/Chrome: zdarzenie beforeinstallprompt → natywny prompt instalacji,
   - bez zdarzenia (iOS Safari, inna przeglądarka): krótka instrukcja ręczna,
   - aplikacja już zainstalowana (standalone): przycisk znika, widać status.
   Aplikacji nie ma w Google Play ani App Store — instaluje się z przeglądarki. */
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

  var deferredPrompt = null;

  function isStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
  }
  function isIos() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function isAndroid() {
    return /android/i.test(navigator.userAgent);
  }

  function boxes() {
    return Array.prototype.slice.call(document.querySelectorAll('[data-install-box]'));
  }
  function markInstalled() {
    boxes().forEach(function (box) {
      // Kostka na starcie po zalogowaniu znika w całości, gdy aplikacja
      // działa jako zainstalowana PWA — bez statusu „zainstalowana”.
      if (box.hasAttribute('data-install-hide-when-installed')) {
        box.classList.add('hidden');
        return;
      }
      var btn = box.querySelector('[data-install-btn]');
      var note = box.querySelector('[data-install-note]');
      var help = box.querySelector('[data-install-help]');
      var done = box.querySelector('[data-install-done]');
      if (btn) btn.classList.add('hidden');
      if (note) note.classList.add('hidden');
      if (help) help.classList.add('hidden');
      if (done) done.classList.remove('hidden');
    });
  }
  function showHelp(box) {
    var help = box.querySelector('[data-install-help]');
    if (!help) return;
    if (isIos()) {
      help.textContent = 'Na iPhonie: stuknij Udostępnij (kwadrat ze strzałką w górę) ' +
        '→ Dodaj do ekranu początkowego → Dodaj. Ikona MSS pojawi się na ekranie głównym.';
    } else if (isAndroid()) {
      help.textContent = 'Na Androidzie w Chrome: menu ⋮ w prawym górnym rogu ' +
        '→ Zainstaluj aplikację (albo Dodaj do ekranu głównego).';
    } else {
      help.textContent = 'W Chrome: ikona instalacji po prawej stronie paska adresu ' +
        'albo menu ⋮ → Zainstaluj Moto Service Story. Na telefonie otwórz tę stronę ' +
        'w Chrome (Android) albo Safari (iPhone).';
    }
    help.classList.remove('hidden');
  }

  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    deferredPrompt = event;
  });

  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    markInstalled();
  });

  document.addEventListener('DOMContentLoaded', function () {
    if (isStandalone()) { markInstalled(); return; }
    boxes().forEach(function (box) {
      var btn = box.querySelector('[data-install-btn]');
      if (!btn) return;
      btn.addEventListener('click', function () {
        if (!deferredPrompt) { showHelp(box); return; }
        var promptEvent = deferredPrompt;
        deferredPrompt = null;
        promptEvent.prompt();
        promptEvent.userChoice.then(function (choice) {
          if (choice && choice.outcome === 'accepted') markInstalled();
          else showHelp(box);
        }).catch(function () { showHelp(box); });
      });
    });
  });
})();
