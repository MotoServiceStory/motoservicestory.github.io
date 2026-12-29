/* Moto Service Story — skanowanie kodu pojazdu kamerą (OCR).
 *
 * Kamera otwiera się wyłącznie po kliknięciu użytkownika. Obraz jest
 * przetwarzany tylko na telefonie: natywne TextDetector API tam, gdzie
 * przeglądarka je udostępnia, w przeciwnym razie Tesseract.js ładowany
 * z CDN dopiero przy pierwszym skanowaniu. Żadne zdjęcie nie jest
 * wysyłane na serwer — z telefonu wychodzi co najwyżej sam odczytany
 * kod, gdy użytkownik kliknie „Otwórz historię”.
 *
 * Użycie: window.MSSCodeScanner.open({ onCode: function (code) {...} })
 */
(function () {
  'use strict';

  var TESSERACT_CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
  var tesseractPromise = null;
  var workerPromise = null;

  function logic() {
    return window.MSSLogic || null;
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (!tesseractPromise) {
      tesseractPromise = new Promise(function (resolve, reject) {
        var script = document.createElement('script');
        script.src = TESSERACT_CDN;
        script.onload = function () { resolve(window.Tesseract); };
        script.onerror = function () {
          tesseractPromise = null;
          reject(new Error('Nie udało się załadować rozpoznawania tekstu. Sprawdź połączenie albo wpisz kod ręcznie.'));
        };
        document.head.appendChild(script);
      });
    }
    return tesseractPromise;
  }

  function getWorker() {
    if (!workerPromise) {
      workerPromise = loadTesseract().then(function (Tesseract) {
        return Tesseract.createWorker('eng');
      }).then(function (worker) {
        return worker.setParameters({
          tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-',
          tessedit_pageseg_mode: '6'
        }).then(function () { return worker; });
      }).catch(function (e) {
        workerPromise = null;
        throw e;
      });
    }
    return workerPromise;
  }

  /* Kadr z kamery przycięty do ramki celowniczej (środkowy pas),
     powiększony i progowany — marker na owiewce czyta się lepiej
     w czerni i bieli niż w kolorze. */
  function captureFrame(video, canvas) {
    var vw = video.videoWidth;
    var vh = video.videoHeight;
    if (!vw || !vh) return null;
    var cropW = Math.floor(vw * 0.92);
    var cropH = Math.floor(vh * 0.34);
    var cropX = Math.floor((vw - cropW) / 2);
    var cropY = Math.floor((vh - cropH) / 2);
    var scale = Math.max(1, Math.min(2, 1400 / cropW));
    canvas.width = Math.floor(cropW * scale);
    canvas.height = Math.floor(cropH * scale);
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, cropX, cropY, cropW, cropH, 0, 0, canvas.width, canvas.height);
    var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    var d = img.data;
    for (var i = 0; i < d.length; i += 4) {
      var gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      var v = gray > 140 ? 255 : 0;
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  function open(options) {
    options = options || {};
    var onCode = typeof options.onCode === 'function' ? options.onCode : function () {};
    var L = logic();

    var overlay = el('div', 'scanner-overlay');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Skanowanie kodu pojazdu kamerą');

    var title = el('p', 'scanner-title', 'SKIERUJ KAMERĘ NA KOD POD SIEDZENIEM');
    var hint = el('p', 'scanner-hint',
      'Kod ma być w ramce, napisany dużymi literami, np. MSS-7K2P9. Zdjęcie nie opuszcza telefonu.');
    var stage = el('div', 'scanner-stage');
    var video = document.createElement('video');
    video.className = 'scanner-video';
    video.setAttribute('playsinline', '');
    video.setAttribute('autoplay', '');
    video.setAttribute('muted', '');
    video.muted = true;
    video.disablePictureInPicture = true;
    /* Osobny, ukryty element wideo tylko do pobierania kadrów OCR.
       Na części telefonów Android rysowanie kadru (drawImage) wprost
       z widocznego podglądu gasi podgląd sprzętowy: kamera działa,
       OCR czyta, a ekran robi się czarny po pierwszej klatce.
       Widoczny podgląd zostaje więc nietknięty przez canvas. */
    var captureVideo = document.createElement('video');
    captureVideo.className = 'scanner-capture-video';
    captureVideo.setAttribute('playsinline', '');
    captureVideo.setAttribute('autoplay', '');
    captureVideo.setAttribute('muted', '');
    captureVideo.muted = true;
    captureVideo.setAttribute('aria-hidden', 'true');
    var frame = el('div', 'scanner-frame');
    stage.appendChild(video);
    stage.appendChild(captureVideo);
    stage.appendChild(frame);

    var status = el('p', 'scanner-status', 'Uruchamiam kamerę…');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    var foundBox = el('div', 'scanner-found hidden');
    var foundLabel = el('p', 'scanner-found-label', 'Odczytany kod:');
    var foundCode = el('p', 'scanner-found-code', '');
    var openBtn = el('button', 'scanner-btn scanner-btn-primary', 'Otwórz historię');
    openBtn.type = 'button';
    var againBtn = el('button', 'scanner-btn', 'Skanuj ponownie');
    againBtn.type = 'button';
    foundBox.appendChild(foundLabel);
    foundBox.appendChild(foundCode);
    foundBox.appendChild(openBtn);
    foundBox.appendChild(againBtn);

    /* Ręczne wpisanie kodu w tym samym overlayu skanera. Wcześniej
       przycisk tylko zamykał overlay, więc na starcie (gdzie karta
       kodu jest ukryta po zalogowaniu) użytkownik wracał na stronę
       główną bez pola do wpisania. Teraz pole pokazuje się tutaj,
       bez zamykania ekranu skanowania. */
    var manualBox = el('div', 'scanner-manual hidden');
    var manualLabel = el('label', 'scanner-manual-label', 'Kod pojazdu');
    manualLabel.htmlFor = 'scannerManualCodeInput';
    var manualInput = document.createElement('input');
    manualInput.id = 'scannerManualCodeInput';
    manualInput.className = 'scanner-manual-input';
    manualInput.type = 'text';
    manualInput.maxLength = 12;
    manualInput.autocomplete = 'off';
    manualInput.setAttribute('autocapitalize', 'characters');
    manualInput.setAttribute('spellcheck', 'false');
    manualInput.placeholder = 'MSS-XXXXX';
    manualInput.setAttribute('aria-label', 'Kod pojazdu');
    var manualSubmitBtn = el('button', 'scanner-btn scanner-btn-primary', 'Pokaż historię');
    manualSubmitBtn.type = 'button';
    var manualBackBtn = el('button', 'scanner-btn', 'Wróć do skanowania');
    manualBackBtn.type = 'button';
    var manualCloseBtn = el('button', 'scanner-btn', 'Zamknij');
    manualCloseBtn.type = 'button';
    manualBox.appendChild(manualLabel);
    manualBox.appendChild(manualInput);
    manualBox.appendChild(manualSubmitBtn);
    manualBox.appendChild(manualBackBtn);
    manualBox.appendChild(manualCloseBtn);

    var actions = el('div', 'scanner-actions');
    var retryBtn = el('button', 'scanner-btn scanner-btn-primary hidden', 'Spróbuj ponownie');
    retryBtn.type = 'button';
    var torchBtn = el('button', 'scanner-btn hidden', 'Latarka');
    torchBtn.type = 'button';
    var manualBtn = el('button', 'scanner-btn', 'Wpisz kod ręcznie');
    manualBtn.type = 'button';
    var closeBtn = el('button', 'scanner-btn', 'Zamknij');
    closeBtn.type = 'button';
    actions.appendChild(retryBtn);
    actions.appendChild(torchBtn);
    actions.appendChild(manualBtn);
    actions.appendChild(closeBtn);

    overlay.appendChild(title);
    overlay.appendChild(hint);
    overlay.appendChild(stage);
    overlay.appendChild(status);
    overlay.appendChild(foundBox);
    overlay.appendChild(manualBox);
    overlay.appendChild(actions);
    document.body.appendChild(overlay);

    var stream = null;
    var timer = null;
    var watchdog = null;
    var busy = false;
    var closed = false;
    var failed = false;
    var restarts = 0;
    var lastTime = -1;
    var frozenChecks = 0;
    var startedAt = Date.now();
    var hintShown = false;
    var canvas = document.createElement('canvas');
    var detector = null;
    if ('TextDetector' in window) {
      try { detector = new window.TextDetector(); } catch (e) { detector = null; }
    }

    function setStatus(text) { status.textContent = text; }

    function stopTracks() {
      if (timer) { clearInterval(timer); timer = null; }
      if (watchdog) { clearInterval(watchdog); watchdog = null; }
      if (stream) {
        stream.getTracks().forEach(function (t) { t.stop(); });
        stream = null;
      }
      video.srcObject = null;
      captureVideo.srcObject = null;
    }

    function close() {
      if (closed) return;
      closed = true;
      stopTracks();
      overlay.remove();
    }

    function fail(message) {
      if (closed || failed) return;
      failed = true;
      stopTracks();
      stage.classList.add('hidden');
      torchBtn.classList.add('hidden');
      retryBtn.classList.remove('hidden');
      setStatus(message + ' Możesz spróbować ponownie albo wpisać kod ręcznie poniżej.');
      retryBtn.focus();
    }

    retryBtn.addEventListener('click', function () {
      close();
      open(options);
    });

    function found(code) {
      if (timer) { clearInterval(timer); timer = null; }
      foundCode.textContent = code;
      foundBox.classList.remove('hidden');
      setStatus('Sprawdź kod. Jeśli się zgadza, otwórz historię.');
      openBtn.onclick = function () {
        close();
        onCode(code);
      };
      againBtn.onclick = function () {
        foundBox.classList.add('hidden');
        startedAt = Date.now();
        hintShown = false;
        setStatus('Szukam kodu…');
        startLoop();
      };
    }

    function handleText(text) {
      if (!L || !text) return false;
      var code = L.extractVehicleCodeFromText(text);
      if (code) {
        found(code);
        return true;
      }
      return false;
    }

    function maybeHint() {
      if (!hintShown && Date.now() - startedAt > 20000) {
        hintShown = true;
        setStatus('Nie widzę kodu. Popraw światło, przybliż telefon i upewnij się, ' +
          'że napis jest czytelny, dużymi literami. Możesz też wpisać kod ręcznie.');
      }
    }

    function scanOnce() {
      if (closed || busy || !stream) return;
      busy = true;
      var done = function () { busy = false; maybeHint(); };

      if (detector) {
        detector.detect(captureVideo).then(function (blocks) {
          var text = (blocks || []).map(function (b) { return b.rawValue || ''; }).join('\n');
          handleText(text);
          done();
        }).catch(function () {
          /* TextDetector padł — przełącz na Tesseract na stałe. */
          detector = null;
          done();
        });
        return;
      }

      var frameCanvas = captureFrame(captureVideo, canvas);
      if (!frameCanvas) { done(); return; }
      getWorker().then(function (worker) {
        return worker.recognize(frameCanvas);
      }).then(function (result) {
        handleText(result && result.data ? result.data.text : '');
        done();
      }).catch(function (e) {
        if (!closed) fail(e && e.message ? e.message : 'Rozpoznawanie tekstu nie działa na tym telefonie.');
        done();
      });
    }

    function startLoop() {
      if (timer) clearInterval(timer);
      scanOnce();
      timer = setInterval(scanOnce, detector ? 800 : 1600);
    }

    function showManualEntry() {
      if (closed) return;
      stopTracks();
      stage.classList.add('hidden');
      foundBox.classList.add('hidden');
      actions.classList.add('hidden');
      manualBox.classList.remove('hidden');
      title.textContent = 'WPISZ KOD POJAZDU';
      hint.textContent = 'Wpisz kod pojazdu, np. MSS-7K2P9.';
      setStatus('');
      manualInput.focus();
    }

    function backToScanning() {
      if (closed) return;
      manualBox.classList.add('hidden');
      stage.classList.remove('hidden');
      actions.classList.remove('hidden');
      retryBtn.classList.add('hidden');
      title.textContent = 'SKIERUJ KAMERĘ NA KOD POD SIEDZENIEM';
      hint.textContent =
        'Kod ma być w ramce, napisany dużymi literami, np. MSS-7K2P9. Zdjęcie nie opuszcza telefonu.';
      failed = false;
      restarts = 0;
      startedAt = Date.now();
      hintShown = false;
      setStatus('Uruchamiam kamerę…');
      startCamera();
    }

    function submitManualCode() {
      var code = L ? L.normalizeVehicleCode(manualInput.value) : null;
      if (!code) {
        setStatus('Wpisz prawidłowy kod pojazdu, np. MSS-7K2P9.');
        manualInput.focus();
        manualInput.select();
        return;
      }
      close();
      onCode(code);
    }

    manualBtn.addEventListener('click', showManualEntry);
    manualSubmitBtn.addEventListener('click', submitManualCode);
    manualBackBtn.addEventListener('click', backToScanning);
    manualCloseBtn.addEventListener('click', close);
    manualInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') submitManualCode();
    });
    closeBtn.addEventListener('click', close);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      fail('Ten telefon albo przeglądarka nie udostępnia kamery stronie.');
      return;
    }

    /* Łagodne parametry: pełna rozdzielczość sensora + OCR potrafi
       przeciążyć podgląd na słabszych telefonach. Jak urządzenie
       odrzuci parametry, schodzimy do prostszych. */
    var constraintSets = [
      { video: { facingMode: { ideal: 'environment' },
                 width: { ideal: 1280 }, height: { ideal: 720 },
                 frameRate: { ideal: 30, max: 30 } }, audio: false },
      { video: { facingMode: { ideal: 'environment' } }, audio: false },
      { video: true, audio: false }
    ];

    function requestStream(index) {
      return navigator.mediaDevices.getUserMedia(constraintSets[index]).catch(function (e) {
        var name = e && e.name ? e.name : '';
        var retryable = name === 'OverconstrainedError' || name === 'NotReadableError' ||
          name === 'AbortError';
        if (retryable && index + 1 < constraintSets.length) return requestStream(index + 1);
        throw e;
      });
    }

    function attachStream(s) {
      stream = s;
      video.srcObject = s;
      captureVideo.srcObject = s;
      var track = s.getVideoTracks()[0];
      if (track) {
        track.addEventListener('ended', function () {
          if (!closed && !failed) restartOrFail('Kamera przestała działać.');
        });
      }
      var playPreview = video.play();
      var playCapture = captureVideo.play();
      return Promise.all([
        playPreview && playPreview.catch ? playPreview : Promise.resolve(),
        playCapture && playCapture.catch ? playCapture.catch(function () {}) : Promise.resolve()
      ]);
    }

    function setupTorch(s) {
      var track = s.getVideoTracks()[0];
      var caps = track && track.getCapabilities ? track.getCapabilities() : null;
      if (caps && caps.torch) {
        torchBtn.classList.remove('hidden');
        var torchOn = false;
        torchBtn.onclick = function () {
          torchOn = !torchOn;
          track.applyConstraints({ advanced: [{ torch: torchOn }] }).catch(function () {
            torchBtn.classList.add('hidden');
          });
        };
      }
    }

    /* Watchdog podglądu: czarny/zamarznięty obraz nie może zostać
       bez wyjaśnienia. Najpierw próbujemy wznowić odtwarzanie,
       potem raz restartujemy stream, na końcu komunikat + retry. */
    function startWatchdog() {
      if (watchdog) clearInterval(watchdog);
      lastTime = -1;
      frozenChecks = 0;
      watchdog = setInterval(function () {
        if (closed || failed || !stream) return;
        var track = stream.getVideoTracks()[0];
        if (!track || track.readyState === 'ended') {
          restartOrFail('Kamera przestała działać.');
          return;
        }
        if (video.paused) {
          var p = video.play();
          if (p && p.catch) p.catch(function () {});
        }
        if (captureVideo.paused) {
          var pc = captureVideo.play();
          if (pc && pc.catch) pc.catch(function () {});
        }
        if (video.readyState >= 2 && video.currentTime === lastTime) {
          frozenChecks++;
          if (frozenChecks >= 3) restartOrFail('Podgląd kamery się zawiesił.');
        } else {
          frozenChecks = 0;
        }
        lastTime = video.currentTime;
      }, 1000);
    }

    function restartOrFail(message) {
      if (closed || failed) return;
      if (restarts >= 1) { fail(message); return; }
      restarts++;
      setStatus('Wznawiam kamerę…');
      if (timer) { clearInterval(timer); timer = null; }
      if (watchdog) { clearInterval(watchdog); watchdog = null; }
      if (stream) {
        stream.getTracks().forEach(function (t) { t.stop(); });
        stream = null;
      }
      video.srcObject = null;
      captureVideo.srcObject = null;
      startCamera();
    }

    function startCamera() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        fail('Ten telefon albo przeglądarka nie udostępnia kamery stronie.');
        return;
      }
      requestStream(0).then(function (s) {
        if (closed) {
          s.getTracks().forEach(function (t) { t.stop(); });
          return;
        }
        return attachStream(s).then(function () {
          if (closed) return;
          setStatus(detector
            ? 'Szukam kodu…'
            : 'Szukam kodu… Pierwsze skanowanie może chwilę potrwać (ładowanie rozpoznawania).');
          setupTorch(s);
          startWatchdog();
          startLoop();
        });
      }).catch(function (e) {
        if (closed) return;
        var name = e && e.name ? e.name : '';
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          fail('Brak zgody na kamerę. Zezwól na kamerę w przeglądarce.');
        } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
          fail('Nie znaleziono kamery w tym telefonie.');
        } else {
          fail('Nie udało się uruchomić kamery.');
        }
      });
    }

    startCamera();
  }

  window.MSSCodeScanner = { open: open };
})();
