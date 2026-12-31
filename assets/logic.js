/*
 * Moto Service Story — czysta logika frontendu (bez DOM, bez sieci).
 * Działa w przeglądarce (window.MSSLogic) i w Node (module.exports),
 * dzięki czemu te same reguły walidacji i etykiety testuje tests/logic.test.mjs.
 * Bez zależności.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.MSSLogic = api;
  }
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : null, function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Limity pól (zgodne z walidacją backendu z kontraktu pilota)         */
  /* ------------------------------------------------------------------ */
  var LIMITS = {
    titleMax: 120,
    noteMax: 1000,
    workshopNameMin: 2,
    workshopNameMax: 120,
    vehicleNameMin: 1,
    vehicleNameMax: 80,
    vehicleModelMax: 80,
    vinMax: 17,
    mileageMin: 0,
    mileageMax: 2000000,
    disputeReasonMax: 500,
    pinLength: 6,
    transferCodeLength: 10,
    deadlineSoonDays: 30
  };

  /* Kategorie usług do wyboru w formularzu. Podopcje zapisujemy
     w istniejącym polu type jako wartość złożoną (np.
     hamulce-przod-klocki), bez migracji bazy. Stare wartości
     z v36 i wcześniejsze nadal mają etykiety poniżej. */
  var SERVICE_TYPES = [
    { value: 'olej', label: 'Olej i filtry' },
    { value: 'przygotowanie-sezonu', label: 'Przygotowanie do sezonu' },
    { value: 'naped', label: 'Napęd', options: [
      { value: 'lancuch', label: 'Łańcuch' },
      { value: 'zebatki', label: 'Zębatki' },
      { value: 'komplet', label: 'Komplet' }
    ] },
    { value: 'opony', label: 'Opony', options: [
      { value: 'przod', label: 'Przód' },
      { value: 'tyl', label: 'Tył' },
      { value: 'komplet', label: 'Komplet' }
    ] },
    { value: 'hamulce', label: 'Hamulce', optionGroups: [
      { label: 'Hamulce — przód / tył', options: [
        { value: 'przod', label: 'Przód' },
        { value: 'tyl', label: 'Tył' }
      ] },
      { label: 'Hamulce — zakres', options: [
        { value: 'klocki', label: 'Klocki' },
        { value: 'tarcze', label: 'Tarcze' },
        { value: 'klocki-tarcze', label: 'Klocki i tarcze' }
      ] }
    ], options: [
      { value: 'przod-klocki', label: 'Przód — klocki' },
      { value: 'przod-tarcze', label: 'Przód — tarcze' },
      { value: 'przod-klocki-tarcze', label: 'Przód — klocki i tarcze' },
      { value: 'tyl-klocki', label: 'Tył — klocki' },
      { value: 'tyl-tarcze', label: 'Tył — tarcze' },
      { value: 'tyl-klocki-tarcze', label: 'Tył — klocki i tarcze' }
    ] },
    { value: 'zawieszenie', label: 'Serwis zawieszenia', options: [
      { value: 'przod', label: 'Przód' },
      { value: 'tyl', label: 'Tył' },
      { value: 'przod-tyl', label: 'Przód i tył' }
    ] },
    { value: 'silnik', label: 'Silnik' },
    { value: 'zawory', label: 'Zawory' },
    { value: 'synchro-gaznikow', label: 'Synchro gaźników' },
    { value: 'sprzeglo-skrzynia', label: 'Sprzęgło i skrzynia' },
    { value: 'elektryka', label: 'Elektryka i akumulator' },
    { value: 'chlodzenie', label: 'Układ chłodzenia' },
    { value: 'wydech', label: 'Układ wydechowy' },
    { value: 'rozrzad', label: 'Rozrząd' },
    { value: 'lozyska', label: 'Łożyska' },
    { value: 'uklad-kierowniczy', label: 'Układ kierowniczy' },
    { value: 'klimatyzacja', label: 'Klimatyzacja' },
    { value: 'diagnostyka', label: 'Diagnostyka' },
    { value: 'przeglad', label: 'Przegląd techniczny' },
    { value: 'owiewki', label: 'Owiewki' },
    { value: 'mechaniczne', label: 'Naprawy mechaniczne' },
    { value: 'inne', label: 'Inne' }
  ];

  var LEGACY_TYPE_LABELS = {
    tarcze: 'Hamulce — tarcze',
    klocki: 'Hamulce — klocki',
    plyn: 'Hamulce — płyn hamulcowy',
    lagi: 'Serwis zawieszenia — olej w lagach',
    'hamulce-klocki': 'Hamulce — klocki',
    'hamulce-tarcze': 'Hamulce — tarcze',
    'hamulce-plyn': 'Hamulce — płyn hamulcowy',
    'hamulce-przewody': 'Hamulce — przewody',
    'hamulce-zaciski': 'Hamulce — zaciski',
    'hamulce-inne': 'Hamulce — inne',
    nadwozie: 'Nadwozie i lakier'
  };

  function serviceTypeOptions(category) {
    for (var i = 0; i < SERVICE_TYPES.length; i++) {
      if (SERVICE_TYPES[i].value === category) {
        return SERVICE_TYPES[i].options || [];
      }
    }
    return [];
  }

  function serviceTypeOptionGroups(category) {
    for (var i = 0; i < SERVICE_TYPES.length; i++) {
      if (SERVICE_TYPES[i].value === category) {
        if (SERVICE_TYPES[i].optionGroups) return SERVICE_TYPES[i].optionGroups;
        if (SERVICE_TYPES[i].options) {
          return [{ label: SERVICE_TYPES[i].label + ' — wybierz opcję',
            options: SERVICE_TYPES[i].options }];
        }
        return [];
      }
    }
    return [];
  }

  /* Typ pojazdu — ikona przy pojeździe (Kuba 2026-12-29, jak na
     reklamie: motocykl albo samochód). Domyślnie motocykl, także
     dla pojazdów sprzed tej zmiany i nieznanych wartości. */
  var VEHICLE_TYPES = [
    { value: 'motorcycle', label: 'Motocykl' },
    { value: 'car', label: 'Samochód' }
  ];

  function normalizeVehicleType(value) {
    return value === 'car' ? 'car' : 'motorcycle';
  }

  function vehicleTypeLabel(value) {
    return normalizeVehicleType(value) === 'car' ? 'Samochód' : 'Motocykl';
  }

  var STATUS_LABELS = {
    approved: 'Zatwierdzony',
    pending: 'Oczekuje na akceptację',
    disputed: 'Sporny',
    rejected: 'Odrzucony'
  };

  var AUTHOR_LABELS = {
    owner: 'Wpis właściciela',
    workshop: 'Warsztat',
    workshop_unverified: 'Warsztat (niezweryfikowany)'
  };

  /* ------------------------------------------------------------------ */
  /* Escapowanie HTML — każde dane użytkownika wstawiane do innerHTML    */
  /* muszą przejść przez tę funkcję (preferowane jest textContent).      */
  /* ------------------------------------------------------------------ */
  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /* ------------------------------------------------------------------ */
  /* Transliteracja polskich znaków (PDF ze standardowym fontem).        */
  /* ------------------------------------------------------------------ */
  var PL_MAP = {
    'ą': 'a', 'ć': 'c', 'ę': 'e', 'ł': 'l', 'ń': 'n', 'ó': 'o',
    'ś': 's', 'ź': 'z', 'ż': 'z',
    'Ą': 'A', 'Ć': 'C', 'Ę': 'E', 'Ł': 'L', 'Ń': 'N', 'Ó': 'O',
    'Ś': 'S', 'Ź': 'Z', 'Ż': 'Z'
  };

  function transliteratePolish(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g, function (ch) {
      return PL_MAP[ch] || ch;
    });
  }

  /* ------------------------------------------------------------------ */
  /* PIN warsztatu: dokładnie 6 cyfr.                                    */
  /* ------------------------------------------------------------------ */
  function isValidPin(pin) {
    return typeof pin === 'string' && /^[0-9]{6}$/.test(pin.trim());
  }

  function validatePin(pin) {
    var value = typeof pin === 'string' ? pin.trim() : '';
    if (!value) return { ok: false, error: 'Podaj PIN warsztatu.', value: value };
    if (!/^[0-9]{6}$/.test(value)) {
      return { ok: false, error: 'PIN warsztatu musi mieć dokładnie 6 cyfr.', value: value };
    }
    return { ok: true, error: null, value: value };
  }

  /* Kod przekazania pojazdu: 10 znaków alfanumerycznych. */
  function isValidTransferCode(code) {
    return typeof code === 'string' && /^[A-Za-z0-9]{10}$/.test(code.trim());
  }

  function validateTransferCode(code) {
    var value = typeof code === 'string' ? code.trim() : '';
    if (!value) return { ok: false, error: 'Podaj kod przekazania pojazdu.', value: value };
    if (!isValidTransferCode(value)) {
      return { ok: false, error: 'Kod przekazania ma 10 znaków (litery i cyfry).', value: value };
    }
    return { ok: true, error: null, value: value };
  }

  /* ------------------------------------------------------------------ */
  /* Daty                                                                */
  /* ------------------------------------------------------------------ */
  function toDateOnlyString(date) {
    var y = date.getFullYear();
    var m = String(date.getMonth() + 1).padStart(2, '0');
    var d = String(date.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function todayString(now) {
    return toDateOnlyString(now instanceof Date ? now : new Date());
  }

  /* Czy napis jest poprawną datą YYYY-MM-DD (i istnieje w kalendarzu). */
  function isValidDateString(value) {
    if (typeof value !== 'string') return false;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    if (!m) return false;
    var y = Number(m[1]);
    var mo = Number(m[2]);
    var d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
    var dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
  }

  function isFutureDate(value, now) {
    if (!isValidDateString(value)) return false;
    return value.trim() > todayString(now);
  }

  /* Formatowanie daty do polskiego zapisu DD.MM.RRRR; pusty/błędny -> „—”. */
  function formatDate(value) {
    if (!value) return '—';
    var s = String(value).slice(0, 10);
    if (!isValidDateString(s)) return '—';
    var parts = s.split('-');
    return parts[2] + '.' + parts[1] + '.' + parts[0];
  }

  function formatDateTime(value) {
    if (!value) return '—';
    var dt = new Date(value);
    if (isNaN(dt.getTime())) return '—';
    var hh = String(dt.getHours()).padStart(2, '0');
    var mm = String(dt.getMinutes()).padStart(2, '0');
    return formatDate(toDateOnlyString(dt)) + ', ' + hh + ':' + mm;
  }

  /* Przebieg: „12 345 km” (spacja jako separator tysięcy); brak -> „—”. */
  function formatMileage(value) {
    if (value === null || value === undefined || value === '') return '—';
    var n = Number(value);
    if (!isFinite(n)) return '—';
    var rounded = Math.round(n);
    var sign = rounded < 0 ? '-' : '';
    var digits = String(Math.abs(rounded));
    var grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return sign + grouped + ' km';
  }

  /*
   * Stan terminu PT/OC/AC względem dziś.
   * Zwraca { state: 'none'|'ok'|'soon'|'overdue', daysLeft: number|null, label }.
   */
  function deadlineState(dateValue, now) {
    if (!dateValue || !isValidDateString(String(dateValue).slice(0, 10))) {
      return { state: 'none', daysLeft: null, label: 'Brak daty' };
    }
    var target = String(dateValue).slice(0, 10);
    var today = todayString(now);
    var msPerDay = 24 * 60 * 60 * 1000;
    var daysLeft = Math.round(
      (Date.parse(target + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / msPerDay
    );
    if (daysLeft < 0) {
      return {
        state: 'overdue',
        daysLeft: daysLeft,
        label: 'Po terminie (' + formatDate(target) + ')'
      };
    }
    if (daysLeft === 0) {
      return { state: 'soon', daysLeft: 0, label: 'Termin dziś (' + formatDate(target) + ')' };
    }
    if (daysLeft <= LIMITS.deadlineSoonDays) {
      return {
        state: 'soon',
        daysLeft: daysLeft,
        label: 'Zbliża się termin: ' + formatDate(target) + ' (za ' + daysLeft + ' dni)'
      };
    }
    return { state: 'ok', daysLeft: daysLeft, label: 'Ważne do ' + formatDate(target) };
  }

  /*
   * Okno przypomnienia mailem PT/OC/AC względem dziś:
   * '2m' = [termin-2 mies., termin-1 mies.),
   * '1m' = [termin-1 mies., termin-7 dni),
   * '7d' = [termin-7 dni, termin), null poza oknami / po terminie.
   * Ta sama reguła działa w bazie (migracja 0015); tutaj służy
   * opisowi ustawienia i testom.
   */
  function addMonthsClamped(dateStr, months) {
    var parts = dateStr.split('-').map(Number);
    var y = parts[0], m = parts[1] - 1 + months, d = parts[2];
    var first = new Date(Date.UTC(y, m, 1));
    var lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    var dt = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, lastDay)));
    return dt.toISOString().slice(0, 10);
  }

  function deadlineReminderLead(dateValue, now) {
    if (!dateValue || !isValidDateString(String(dateValue).slice(0, 10))) return null;
    var target = String(dateValue).slice(0, 10);
    var today = todayString(now);
    if (today >= target) return null;
    var weekBefore = new Date(Date.parse(target + 'T00:00:00Z') - 7 * 864e5)
      .toISOString().slice(0, 10);
    if (today >= weekBefore) return '7d';
    if (today >= addMonthsClamped(target, -1)) return '1m';
    if (today >= addMonthsClamped(target, -2)) return '2m';
    return null;
  }

  function deadlineRemindersEnabled(profile) {
    return !profile || profile.deadline_reminders_enabled !== false;
  }

  /* ------------------------------------------------------------------ */
  /* Etykiety                                                            */
  /* ------------------------------------------------------------------ */
  function statusLabel(status) {
    return STATUS_LABELS[status] || 'Nieznany status';
  }

  function authorLabel(authorType, workshopName) {
    var name = typeof workshopName === 'string' ? workshopName.trim() : '';
    if (authorType === 'workshop') return name || AUTHOR_LABELS.workshop;
    if (authorType === 'workshop_unverified') {
      return name ? name + ' (niezweryfikowany)' : AUTHOR_LABELS.workshop_unverified;
    }
    if (authorType === 'owner') return AUTHOR_LABELS.owner;
    return name || 'Nieznany autor';
  }

  function typeLabel(type) {
    if (LEGACY_TYPE_LABELS[type]) return LEGACY_TYPE_LABELS[type];
    for (var i = 0; i < SERVICE_TYPES.length; i++) {
      var category = SERVICE_TYPES[i];
      if (category.value === type) return category.label;
      var options = category.options || [];
      for (var j = 0; j < options.length; j++) {
        if (category.value + '-' + options[j].value === type) {
          return category.label + ' — ' + options[j].label.toLowerCase();
        }
      }
    }
    return type ? String(type) : 'Wpis serwisowy';
  }

  function isKnownType(type) {
    if (LEGACY_TYPE_LABELS[type]) return true;
    return SERVICE_TYPES.some(function (category) {
      if (category.value === type) return true;
      return (category.options || []).some(function (option) {
        return category.value + '-' + option.value === type;
      });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Walidacja formularza wpisu serwisowego.                             */
  /* Wejście: {type, title, note, mileage, date} (date = data usługi).   */
  /* Opcje: {now: Date} — do testów „data nie z przyszłości”.            */
  /* Zwraca {ok, errors: {pole: komunikat}, values: znormalizowane}.     */
  /* ------------------------------------------------------------------ */
  function validateEntry(input, options) {
    var data = input || {};
    var opts = options || {};
    var errors = {};

    var category = typeof data.type === 'string' ? data.type.trim() : '';
    var subtype = typeof data.subtype === 'string' ? data.subtype.trim() : '';
    var subtype2 = typeof data.subtype2 === 'string' ? data.subtype2.trim() : '';
    if (subtype && subtype2) subtype = subtype + '-' + subtype2;
    var options = serviceTypeOptions(category);
    var type = category;
    if (!category) {
      errors.type = 'Wybierz rodzaj usługi.';
    } else if (!SERVICE_TYPES.some(function (t) { return t.value === category; })) {
      errors.type = 'Wybierz rodzaj usługi z listy.';
    } else if (options.length) {
      if (!subtype) {
        errors.subtype = category === 'hamulce'
          ? 'Wybierz przód albo tył oraz klocki, tarcze albo klocki i tarcze.'
          : category === 'naped'
            ? 'Wybierz łańcuch, zębatki albo komplet.'
            : category === 'opony'
              ? 'Wybierz przód, tył albo komplet.'
              : 'Wybierz przód, tył albo przód i tył.';
      } else if (!options.some(function (o) { return o.value === subtype; })) {
        errors.subtype = 'Wybierz dodatkową opcję z listy.';
      } else {
        type = category + '-' + subtype;
      }
    }

    var title = typeof data.title === 'string' ? data.title.trim() : '';
    if ((category === 'mechaniczne' || category === 'inne') && !title) {
      errors.title = 'Podaj tytuł wpisu.';
    } else if (title.length > LIMITS.titleMax) {
      errors.title = 'Tytuł może mieć najwyżej ' + LIMITS.titleMax + ' znaków.';
    }

    var note = typeof data.note === 'string' ? data.note.trim() : '';
    if (note.length > LIMITS.noteMax) {
      errors.note = 'Notatka może mieć najwyżej ' + LIMITS.noteMax + ' znaków.';
    }

    var mileage = null;
    var rawMileage = data.mileage;
    if (rawMileage !== null && rawMileage !== undefined && String(rawMileage).trim() !== '') {
      var parsed = Number(String(rawMileage).replace(/\s+/g, ''));
      if (!isFinite(parsed) || Math.floor(parsed) !== parsed) {
        errors.mileage = 'Przebieg musi być liczbą całkowitą.';
      } else if (parsed < LIMITS.mileageMin || parsed > LIMITS.mileageMax) {
        errors.mileage = 'Przebieg musi być od ' + LIMITS.mileageMin + ' do ' +
          formatMileage(LIMITS.mileageMax).replace(' km', '') + ' km.';
      } else {
        mileage = parsed;
      }
    }

    var date = typeof data.date === 'string' ? data.date.trim() : '';
    if (date) {
      if (!isValidDateString(date)) {
        errors.date = 'Podaj poprawną datę usługi.';
      } else if (isFutureDate(date, opts.now)) {
        errors.date = 'Data usługi nie może być z przyszłości.';
      } else if (date < '1950-01-01') {
        errors.date = 'Data usługi jest zbyt odległa w przeszłość.';
      }
    }

    return {
      ok: Object.keys(errors).length === 0,
      errors: errors,
      values: {
        type: type,
        category: category,
        subtype: subtype || null,
        title: title || null,
        note: note || null,
        mileage: mileage,
        date: date || null
      }
    };
  }

  /* Walidacja formularza pojazdu. */
  function validateVehicle(input) {
    var data = input || {};
    var errors = {};

    var name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name) errors.name = 'Podaj nazwę pojazdu.';
    else if (name.length > LIMITS.vehicleNameMax) {
      errors.name = 'Nazwa może mieć najwyżej ' + LIMITS.vehicleNameMax + ' znaków.';
    }

    var model = typeof data.model === 'string' ? data.model.trim() : '';
    if (model.length > LIMITS.vehicleModelMax) {
      errors.model = 'Model może mieć najwyżej ' + LIMITS.vehicleModelMax + ' znaków.';
    }

    var vehicleType = 'motorcycle';
    if (data.vehicle_type !== undefined && data.vehicle_type !== null &&
        data.vehicle_type !== '') {
      if (data.vehicle_type === 'motorcycle' || data.vehicle_type === 'car') {
        vehicleType = data.vehicle_type;
      } else {
        errors.vehicle_type = 'Wybierz typ pojazdu: motocykl albo samochód.';
      }
    }

    var vin = typeof data.vin === 'string' ? data.vin.trim().toUpperCase() : '';
    if (vin && (vin.length > LIMITS.vinMax || !/^[A-Z0-9]+$/.test(vin))) {
      errors.vin = 'VIN może mieć najwyżej ' + LIMITS.vinMax + ' znaków (litery i cyfry).';
    }

    var mileage = 0;
    var rawMileage = data.current_mileage !== undefined ? data.current_mileage : data.mileage;
    if (rawMileage !== null && rawMileage !== undefined && String(rawMileage).trim() !== '') {
      var parsed = Number(String(rawMileage).replace(/\s+/g, ''));
      if (!isFinite(parsed) || Math.floor(parsed) !== parsed) {
        errors.mileage = 'Przebieg musi być liczbą całkowitą.';
      } else if (parsed < LIMITS.mileageMin || parsed > LIMITS.mileageMax) {
        errors.mileage = 'Przebieg jest poza dopuszczalnym zakresem.';
      } else {
        mileage = parsed;
      }
    }

    return {
      ok: Object.keys(errors).length === 0,
      errors: errors,
      values: {
        name: name,
        model: model || null,
        vin: vin || null,
        current_mileage: mileage,
        vehicle_type: vehicleType
      }
    };
  }

  /* Godziny otwarcia warsztatu wybierane z listy co 30 minut.
     Zapisujemy je nadal jako czytelny tekst w istniejącym polu hours,
     np. „pon-pt 9:00-17:00, sob 9:00-13:00, niedz zamknięte”,
     więc nie potrzeba migracji bazy. Parser rozpoznaje też dawny
     ręczny zapis w rodzaju „pn–pt 8–17, sob. 9–13”. Tekst, którego
     nie da się jednoznacznie przenieść na listy (np. „po umówieniu”
     albo minuty inne niż :00/:30), zwraca null — formularz pokazuje
     go wtedy bez zmian i nie nadpisuje przy zapisie innego pola. */
  var WORKSHOP_HOUR_GROUPS = [
    { key: 'weekdays', label: 'pon-pt' },
    { key: 'saturday', label: 'sob' },
    { key: 'sunday', label: 'niedz' }
  ];

  function workshopHourOptions() {
    var options = [];
    for (var minutes = 0; minutes <= 24 * 60; minutes += 30) {
      var hour = Math.floor(minutes / 60);
      var minute = minutes % 60;
      options.push(hour + ':' + (minute ? '30' : '00'));
    }
    return options;
  }

  function workshopTimeToMinutes(value) {
    var m = /^(\d{1,2}):(00|30)$/.exec(typeof value === 'string' ? value.trim() : '');
    if (!m) return null;
    var hour = Number(m[1]);
    var minute = Number(m[2]);
    if (hour > 24 || (hour === 24 && minute !== 0)) return null;
    return hour * 60 + minute;
  }

  function normalizeWorkshopTime(value) {
    var minutes = workshopTimeToMinutes(value);
    if (minutes === null) return null;
    return Math.floor(minutes / 60) + ':' + (minutes % 60 ? '30' : '00');
  }

  function parseWorkshopHours(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    var normalized = value.toLowerCase()
      .replace(/[–—]/g, '-')
      .replace(/\s+/g, ' ')
      .trim();
    var segments = normalized.split(/\s*[,;]\s*/).filter(Boolean);
    if (!segments.length || segments.length > WORKSHOP_HOUR_GROUPS.length) return null;

    var result = { weekdays: null, saturday: null, sunday: null };
    var labelPatterns = [
      { key: 'weekdays', re: /^(?:pon|pn|poniedzia(?:ł|l)ek)\s*-\s*(?:pt|pi(?:ą|a)tek)\b\.?\s*/ },
      { key: 'saturday', re: /^(?:sob|sobota)\b\.?\s*/ },
      { key: 'sunday', re: /^(?:niedz|niedziela|nd)\b\.?\s*/ }
    ];

    for (var i = 0; i < segments.length; i++) {
      var segment = segments[i].trim();
      var matched = null;
      for (var j = 0; j < labelPatterns.length; j++) {
        var labelMatch = labelPatterns[j].re.exec(segment);
        if (labelMatch) {
          matched = { key: labelPatterns[j].key, rest: segment.slice(labelMatch[0].length).trim() };
          break;
        }
      }
      if (!matched || result[matched.key]) return null;

      if (/^(?:zamkni(?:ę|e)te|nieczynne)$/.test(matched.rest)) {
        result[matched.key] = { closed: true, from: 'closed', to: 'closed' };
        continue;
      }

      var range = /^(\d{1,2})(?:[:.](\d{2}))?\s*-\s*(\d{1,2})(?:[:.](\d{2}))?$/.exec(matched.rest);
      if (!range) return null;
      var from = normalizeWorkshopTime(range[1] + ':' + (range[2] || '00'));
      var to = normalizeWorkshopTime(range[3] + ':' + (range[4] || '00'));
      if (!from || !to || workshopTimeToMinutes(from) >= workshopTimeToMinutes(to)) return null;
      result[matched.key] = { closed: false, from: from, to: to };
    }
    return result;
  }

  function validateWorkshopHoursSelection(selection) {
    var data = selection || {};
    var parts = [];
    var anyChosen = false;

    for (var i = 0; i < WORKSHOP_HOUR_GROUPS.length; i++) {
      var group = WORKSHOP_HOUR_GROUPS[i];
      var item = data[group.key] || {};
      var from = typeof item.from === 'string' ? item.from.trim() : '';
      var to = typeof item.to === 'string' ? item.to.trim() : '';

      if (!from && !to) continue;
      anyChosen = true;
      if (from === 'closed' && to === 'closed') {
        parts.push(group.label + ' zamknięte');
        continue;
      }
      if (!from || !to || from === 'closed' || to === 'closed') {
        return {
          ok: false,
          error: 'Dla „' + group.label + '” wybierz godzinę otwarcia i zamknięcia albo „Zamknięte”.',
          value: null
        };
      }
      var normalizedFrom = normalizeWorkshopTime(from);
      var normalizedTo = normalizeWorkshopTime(to);
      if (!normalizedFrom || !normalizedTo) {
        return { ok: false, error: 'Wybierz godziny z listy co 30 minut.', value: null };
      }
      if (workshopTimeToMinutes(normalizedFrom) >= workshopTimeToMinutes(normalizedTo)) {
        return {
          ok: false,
          error: 'Dla „' + group.label + '” godzina zamknięcia musi być późniejsza niż otwarcia.',
          value: null
        };
      }
      parts.push(group.label + ' ' + normalizedFrom + '-' + normalizedTo);
    }

    if (!anyChosen) return { ok: true, error: null, value: null };
    if (parts.length !== WORKSHOP_HOUR_GROUPS.length) {
      return {
        ok: false,
        error: 'Wybierz godziny dla pon-pt, soboty i niedzieli albo zaznacz „Zamknięte”.',
        value: null
      };
    }
    return { ok: true, error: null, value: parts.join(', ') };
  }

  /* Walidacja utworzenia warsztatu (nazwa + PIN). */
  function validateWorkshop(input) {
    var data = input || {};
    var errors = {};
    var name = typeof data.name === 'string' ? data.name.trim() : '';
    if (name.length < LIMITS.workshopNameMin) {
      errors.name = 'Nazwa warsztatu musi mieć co najmniej ' + LIMITS.workshopNameMin + ' znaki.';
    } else if (name.length > LIMITS.workshopNameMax) {
      errors.name = 'Nazwa warsztatu może mieć najwyżej ' + LIMITS.workshopNameMax + ' znaków.';
    }
    var pin = validatePin(typeof data.pin === 'string' ? data.pin : '');
    if (!pin.ok) errors.pin = pin.error;
    return {
      ok: Object.keys(errors).length === 0,
      errors: errors,
      values: { name: name, pin: pin.value }
    };
  }

  /* Walidacja zgłoszenia bez konta (nazwa warsztatu + wpis). */
  function validateWorkshopName(name) {
    var value = typeof name === 'string' ? name.trim() : '';
    if (value.length < LIMITS.workshopNameMin) {
      return { ok: false, error: 'Podaj nazwę warsztatu.', value: value };
    }
    if (value.length > LIMITS.workshopNameMax) {
      return {
        ok: false,
        error: 'Nazwa warsztatu może mieć najwyżej ' + LIMITS.workshopNameMax + ' znaków.',
        value: value
      };
    }
    return { ok: true, error: null, value: value };
  }

  /* Kalendarz warsztatu (etap 2 konta mechanika). Wizyta ma być
     zajebiście prosta: klient z bazy albo samo imię, data, godzina
     z listy co 30 minut, usługa z kategorii, notatka i status
     zmieniany jednym tapnięciem. Osobna tabela workshop_appointments,
     obecna aplikacja bez zmian. */
  var APPOINTMENT_STATUSES = [
    { value: 'scheduled', label: 'Umówiona' },
    { value: 'confirmed', label: 'Potwierdzona' },
    { value: 'done', label: 'Wykonana' },
    { value: 'cancelled', label: 'Odwołana' }
  ];

  function appointmentStatusLabel(status) {
    for (var i = 0; i < APPOINTMENT_STATUSES.length; i++) {
      if (APPOINTMENT_STATUSES[i].value === status) return APPOINTMENT_STATUSES[i].label;
    }
    return 'Umówiona';
  }

  function isAppointmentStatus(status) {
    return APPOINTMENT_STATUSES.some(function (s) { return s.value === status; });
  }

  /* Godziny wizyt z listy co 30 minut, 6:00-20:00 — warsztatowy dzień,
     bez ręcznego wpisywania. */
  function appointmentTimeOptions() {
    var options = [];
    for (var minutes = 6 * 60; minutes <= 20 * 60; minutes += 30) {
      var hour = Math.floor(minutes / 60);
      options.push(hour + ':' + (minutes % 60 ? '30' : '00'));
    }
    return options;
  }

  function normalizeAppointmentTime(value) {
    var m = /^(\d{1,2}):(00|30)(?::00)?$/.exec(
      typeof value === 'string' ? value.trim() : '');
    if (!m) return null;
    var hour = Number(m[1]);
    if (hour < 0 || hour > 23) return null;
    return hour + ':' + m[2];
  }

  function validateAppointment(input) {
    var data = input || {};
    var errors = {};
    var clientName = typeof data.clientName === 'string' ? data.clientName.trim() : '';
    var clientEmail = typeof data.clientEmail === 'string' ? data.clientEmail.trim() : '';
    var date = typeof data.date === 'string' ? data.date.trim() : '';
    var time = normalizeAppointmentTime(data.time);
    var serviceType = typeof data.serviceType === 'string' ? data.serviceType.trim() : '';
    var note = typeof data.note === 'string' ? data.note.trim() : '';

    if (!clientName) errors.clientName = 'Podaj imię klienta albo wybierz go z bazy.';
    else if (clientName.length > 120) {
      errors.clientName = 'Imię klienta może mieć najwyżej 120 znaków.';
    }
    if (clientEmail && !isValidEmail(clientEmail)) {
      errors.clientEmail = 'Sprawdź adres e-mail albo zostaw puste.';
    } else if (clientEmail.length > 200) {
      errors.clientEmail = 'E-mail może mieć najwyżej 200 znaków.';
    }
    if (!isValidDateString(date)) errors.date = 'Wybierz datę wizyty.';
    if (!time) errors.time = 'Wybierz godzinę z listy.';
    if (!serviceType) errors.serviceType = 'Wybierz usługę z listy.';
    else if (!SERVICE_TYPES.some(function (t) { return t.value === serviceType; })) {
      errors.serviceType = 'Wybierz usługę z listy.';
    }
    if (note.length > LIMITS.noteMax) {
      errors.note = 'Notatka może mieć najwyżej ' + LIMITS.noteMax + ' znaków.';
    }
    return {
      ok: Object.keys(errors).length === 0,
      errors: errors,
      values: {
        clientName: clientName,
        clientEmail: clientEmail || null,
        date: date,
        time: time,
        serviceType: serviceType,
        note: note || null
      }
    };
  }

  /* Usługa warsztatu: pojazd wjechał na warsztat. Zadania, notatki
     wewnętrzne, zdjęcia przed/po i faktura/rachunek. Kwota opcjonalna,
     bez faktury też działa („na fuchę”), bez KSeF na tym etapie. */
  var WORKSHOP_SERVICE_STATUSES = [
    { value: 'accepted', label: 'Przyjęta' },
    { value: 'in_progress', label: 'W trakcie' },
    { value: 'ready', label: 'Gotowa' },
    { value: 'picked_up', label: 'Odebrana' }
  ];

  function workshopServiceStatusLabel(status) {
    for (var i = 0; i < WORKSHOP_SERVICE_STATUSES.length; i++) {
      if (WORKSHOP_SERVICE_STATUSES[i].value === status) {
        return WORKSHOP_SERVICE_STATUSES[i].label;
      }
    }
    return 'Przyjęta';
  }

  function isWorkshopServiceStatus(status) {
    return WORKSHOP_SERVICE_STATUSES.some(function (s) { return s.value === status; });
  }

  function validateWorkshopService(input) {
    var data = input || {};
    var errors = {};
    var codeRaw = typeof data.vehicleCode === 'string' ? data.vehicleCode.trim() : '';
    var code = codeRaw ? normalizeVehicleCode(codeRaw) : null;
    if (codeRaw && !code) errors.vehicleCode = 'Kod pojazdu ma format MSS-XXXXX albo zostaw puste.';
    var date = typeof data.receivedDate === 'string' ? data.receivedDate.trim() : '';
    if (!isValidDateString(date)) errors.receivedDate = 'Wybierz datę przyjęcia.';
    else if (isFutureDate(date)) errors.receivedDate = 'Data przyjęcia nie może być z przyszłości.';
    var mileage = null;
    if (data.mileage !== null && data.mileage !== undefined &&
        String(data.mileage).trim() !== '') {
      var parsed = Number(String(data.mileage).replace(/\s+/g, ''));
      if (!isFinite(parsed) || Math.floor(parsed) !== parsed ||
          parsed < 0 || parsed > LIMITS.mileageMax) {
        errors.mileage = 'Przebieg musi być liczbą całkowitą od 0 do 2 000 000 km.';
      } else mileage = parsed;
    }
    return {
      ok: Object.keys(errors).length === 0,
      errors: errors,
      values: { vehicleCode: code, receivedDate: date, mileage: mileage }
    };
  }

  /* Otwarte usługi warsztatu: niezakończona usługa ma być widoczna
     od razu po wejściu w Zakładkę dla Warsztatów, żeby mechanik
     wracał do tej samej usługi, a nie tworzył kolejnej pustej. */
  function openWorkshopServices(services) {
    return (services || []).filter(function (service) {
      return service && !service.closed_at;
    }).slice().sort(function (a, b) {
      var aKey = String(a.created_at || a.received_date || '');
      var bKey = String(b.created_at || b.received_date || '');
      return bKey.localeCompare(aKey);
    });
  }

  /* Plan zamknięcia usługi. Bez kodu MSS usługa zamyka się lokalnie
     przy kliencie warsztatu (nie każdy klient chce aplikację).
     Z kodem MSS zrobione zadania trafiają do historii pojazdu. */
  function serviceClosePlan(input) {
    var data = input || {};
    if (data.closedAt) {
      return { ok: false, mode: 'blocked', code: null,
        error: 'Usługa jest już zamknięta.' };
    }
    var codeRaw = typeof data.vehicleCode === 'string'
      ? data.vehicleCode.trim() : '';
    if (!codeRaw) return { ok: true, mode: 'local', code: null, error: null };
    var code = normalizeVehicleCode(codeRaw);
    if (!code) {
      return { ok: false, mode: 'blocked', code: null,
        error: 'Kod pojazdu ma format MSS-XXXXX albo zostaw puste, ' +
          'żeby zamknąć usługę bez wpisu do historii.' };
    }
    var done = (data.tasks || []).filter(function (t) { return t && t.done; });
    if (!done.length) {
      return { ok: false, mode: 'blocked', code: code,
        error: 'Odhacz co najmniej jedno zrobione zadanie, żeby wpis ' +
          'miał opis, albo usuń kod MSS i zamknij usługę tylko ' +
          'przy kliencie warsztatu.' };
    }
    return { ok: true, mode: 'history', code: code, error: null };
  }

  function validateServiceTask(input) {
    var data = input || {};
    var category = typeof data.category === 'string' ? data.category.trim() : '';
    var title = typeof data.title === 'string' ? data.title.trim() : '';
    var errors = {};
    if (!SERVICE_TYPES.some(function (t) { return t.value === category; })) {
      errors.category = 'Wybierz kategorię zadania z listy.';
    }
    if (!title) title = typeLabel(category);
    if (title.length > 160) errors.title = 'Zadanie może mieć najwyżej 160 znaków.';
    return { ok: Object.keys(errors).length === 0, errors: errors,
             values: { category: category, title: title } };
  }

  /* Osobna notatka mechanika: kafel w Notatkach, zdjęcia tylko do
     tej notatki. Tytuł opcjonalny, treść obowiązkowa. */
  function validateServiceNote(input) {
    var data = input || {};
    var title = typeof data.title === 'string' ? data.title.trim() : '';
    var body = typeof data.body === 'string' ? data.body.trim() : '';
    var errors = {};
    if (title.length > 120) errors.title = 'Tytuł notatki może mieć najwyżej 120 znaków.';
    if (!body) errors.body = 'Wpisz treść notatki.';
    else if (body.length > 4000) errors.body = 'Notatka może mieć najwyżej 4000 znaków.';
    return {
      ok: Object.keys(errors).length === 0,
      errors: errors,
      values: { title: title || null, body: body }
    };
  }

  function serviceTileSummary(tasks, notes, photos, documents) {
    var taskList = tasks || [];
    var done = taskList.filter(function (t) { return t && t.done; }).length;
    return {
      tasks: taskList.length ? done + '/' + taskList.length + ' zrobione' : 'Brak zadań',
      notes: (notes || []).length ? String((notes || []).length) + ' notatek' : 'Brak notatek',
      photos: (photos || []).length ? String((photos || []).length) + ' zdjęć' : 'Galeria przed i po',
      documents: (documents || []).length ? String((documents || []).length) + ' dokumentów' : 'Zdjęcie albo plik'
    };
  }

  /* Pozycje własnego dokumentu: jedna linia = „nazwa | kwota”.
     Kwota opcjonalna (sama nazwa też przechodzi), przecinek dozwolony. */
  function parseInvoiceItems(text) {
    var items = [];
    var errors = [];
    String(text || '').split(/\r?\n/).forEach(function (line, index) {
      var trimmed = line.trim();
      if (!trimmed) return;
      var parts = trimmed.split('|');
      var name = (parts[0] || '').trim();
      var amountRaw = parts.length > 1 ? parts.slice(1).join('|').trim() : '';
      if (!amountRaw) {
        /* Mechanik wpisuje naturalnie „Olej 200” albo „Robocizna 300 zł”,
           bez kreski. Kwota na końcu linii też jest kwotą pozycji. */
        var trailing = name.match(/^(.*\S)(?:\s+[-–—:]\s*|\s+)(\d+(?:[\s\u00a0]\d{3})*(?:[,.]\d{1,2})?)\s*(?:zł|zl|PLN)?$/i);
        if (trailing && /[A-Za-zĄąĆćĘęŁłŃńÓóŚśŹźŻż]/.test(trailing[1])) {
          name = trailing[1].trim();
          amountRaw = trailing[2];
        }
      }
      if (!name) { errors.push('Linia ' + (index + 1) + ': podaj nazwę pozycji.'); return; }
      var amount = null;
      if (amountRaw) {
        amount = Number(amountRaw.replace(/\s+/g, '').replace(',', '.')
          .replace(/zł$/i, ''));
        if (!isFinite(amount) || amount < 0) {
          errors.push('Linia ' + (index + 1) + ': kwota ma być liczbą, np. 250 albo 250,50.');
          return;
        }
        amount = Math.round(amount * 100) / 100;
      }
      items.push({ name: name.slice(0, 160), amount: amount });
    });
    if (items.length > 50) errors.push('Najwyżej 50 pozycji.');
    var total = items.some(function (i) { return i.amount !== null; })
      ? Math.round(items.reduce(function (sum, i) {
          return sum + (i.amount || 0);
        }, 0) * 100) / 100
      : null;
    return { ok: errors.length === 0, errors: errors, items: items, total: total };
  }

  function formatMoney(value) {
    if (value === null || value === undefined || value === '') return '—';
    var n = Number(value);
    if (!isFinite(n)) return '—';
    return n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' zł';
  }

  /* Estetyczny dokument usługi do pobrania/druku. Logo MSS jest
     centralnie na samej górze, typografia duża i czytelna, tabela
     pozycji i suma policzona z pozycji. Ten sam układ dla rachunku
     usługi; historia pojazdu w PDF ma logo w generatorze PDF. */
  function buildServiceReceiptHtml(data) {
    var d = data || {};
    var items = d.items || [];
    var total = d.total === undefined ? null : d.total;
    if (total === null && items.some(function (i) {
      return i && i.amount !== null && i.amount !== undefined;
    })) {
      total = Math.round(items.reduce(function (sum, i) {
        return sum + (Number(i.amount) || 0);
      }, 0) * 100) / 100;
    }
    var rows = items.length ? items.map(function (item, index) {
      return '<tr><td class="lp">' + (index + 1) + '</td><td>' +
        escapeHtml(item.name || '') + '</td><td class="amount">' +
        (item.amount === null || item.amount === undefined
          ? '—' : escapeHtml(formatMoney(item.amount))) + '</td></tr>';
    }).join('') : '<tr><td class="lp">1</td><td>Usługa warsztatowa</td>' +
      '<td class="amount">—</td></tr>';
    var meta = [
      ['Warsztat', d.workshopName || 'Warsztat'],
      ['Klient', d.clientName || '—'],
      ['Pojazd', [d.vehicleName, d.vehicleCode].filter(Boolean).join(' · ') || '—'],
      ['Data przyjęcia', d.receivedDate ? formatDate(d.receivedDate) : '—'],
      ['Przebieg', d.mileage === null || d.mileage === undefined
        ? null : formatMileage(d.mileage)]
    ].filter(function (row) { return row[1]; }).map(function (row) {
      return '<div class="meta-row"><span>' + escapeHtml(row[0]) +
        '</span><strong>' + escapeHtml(row[1]) + '</strong></div>';
    }).join('');
    return '<!DOCTYPE html><html lang="pl"><head><meta charset="UTF-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<title>Rachunek usługi — Moto Service Story</title><style>' +
      '@page{size:A4;margin:18mm}*{box-sizing:border-box}' +
      'body{margin:0;background:#111;color:#171717;font-family:Arial,Helvetica,sans-serif}' +
      '.sheet{max-width:820px;margin:24px auto;background:#fff;padding:42px 48px 36px;' +
      'border-radius:18px;box-shadow:0 18px 60px rgba(0,0,0,.35)}' +
      '.logo{display:block;width:150px;height:150px;object-fit:contain;margin:0 auto 8px}' +
      '.brand{text-align:center;font-size:15px;letter-spacing:.22em;text-transform:uppercase;color:#8a6d2f;font-weight:700}' +
      'h1{text-align:center;font-size:34px;line-height:1.15;margin:18px 0 6px;color:#111}' +
      '.number{text-align:center;font-size:17px;color:#555;margin:0 0 28px}' +
      '.meta{display:grid;grid-template-columns:1fr 1fr;gap:10px 28px;padding:20px 22px;' +
      'background:#faf7ef;border:1px solid #e7dcc0;border-radius:14px;margin-bottom:28px}' +
      '.meta-row{display:flex;justify-content:space-between;gap:18px;font-size:16px;line-height:1.35}' +
      '.meta-row span{color:#666}.meta-row strong{text-align:right;color:#171717}' +
      'table{width:100%;border-collapse:collapse;font-size:18px;line-height:1.35}' +
      'th{text-align:left;background:#171717;color:#f3d98b;padding:13px 14px;font-size:15px;letter-spacing:.04em}' +
      'th.amount,td.amount{text-align:right;white-space:nowrap}' +
      'td{padding:13px 14px;border-bottom:1px solid #e5e0d3;vertical-align:top}' +
      'td.lp{width:48px;color:#777}tr:nth-child(even) td{background:#fcfaf4}' +
      '.total{display:flex;justify-content:space-between;align-items:center;gap:24px;' +
      'margin-top:24px;padding:20px 22px;background:#171717;color:#fff;border-radius:14px}' +
      '.total span{font-size:19px;letter-spacing:.08em;text-transform:uppercase;color:#f3d98b;font-weight:700}' +
      '.total strong{font-size:30px;white-space:nowrap}' +
      '.footer{margin-top:30px;padding-top:18px;border-top:1px solid #e5e0d3;' +
      'text-align:center;color:#666;font-size:14px;line-height:1.5}' +
      '.print{display:block;margin:22px auto 0;padding:13px 24px;border:0;border-radius:999px;' +
      'background:#171717;color:#f3d98b;font-size:16px;font-weight:700;cursor:pointer}' +
      '@media(max-width:640px){.sheet{margin:0;border-radius:0;padding:28px 20px}' +
      '.logo{width:118px;height:118px}h1{font-size:28px}.meta{grid-template-columns:1fr}' +
      'table{font-size:16px}.total strong{font-size:24px}}' +
      '@media print{body{background:#fff}.sheet{max-width:none;margin:0;padding:0;box-shadow:none;border-radius:0}' +
      '.print{display:none}}' +
      '</style></head><body><main class="sheet">' +
      '<img class="logo" src="' + escapeHtml(d.logoUrl || 'assets/icons/icon-192.png') +
      '" alt="Logo Moto Service Story">' +
      '<div class="brand">Moto Service Story</div>' +
      '<h1>Rachunek usługi</h1>' +
      '<p class="number">' + (d.invoiceNumber
        ? 'Numer: ' + escapeHtml(d.invoiceNumber)
        : 'Dokument usługi warsztatowej') + '</p>' +
      '<section class="meta">' + meta + '</section>' +
      '<table><thead><tr><th>Lp.</th><th>Pozycja</th>' +
      '<th class="amount">Kwota</th></tr></thead><tbody>' + rows +
      '</tbody></table>' +
      '<section class="total"><span>Razem</span><strong>' +
      (total === null ? 'bez kwoty' : escapeHtml(formatMoney(total))) +
      '</strong></section>' +
      '<button class="print" onclick="window.print()">Drukuj / zapisz PDF</button>' +
      '<footer class="footer">Dokument wystawiony w Moto Service Story.<br>' +
      'Historia serwisowa motocykla pod kodem QR. To prosty dokument usługi, nie dokument KSeF.</footer>' +
      '</main></body></html>';
  }

  /* Opis wpisu przy zamknięciu usługi: tylko zrobione zadania.
     Notatki wewnętrzne nigdy tu nie trafiają. */
  function buildServiceCloseNote(tasks, sharePhotos) {
    var done = (tasks || []).filter(function (t) { return t && t.done; });
    var lines = done.map(function (t) {
      return '• ' + t.title + ' (' + typeLabel(t.category) + ')';
    });
    if (sharePhotos) lines.push('Zdjęcia przed/po udostępnione przez warsztat.');
    return lines.join('\n').slice(0, LIMITS.noteMax) || null;
  }

  var SERVICE_FILE_MAX_BYTES = 5 * 1024 * 1024;
  function validateServiceFile(file, kind) {
    if (!file) return { ok: false, error: 'Wybierz plik.' };
    var allowed = kind === 'photo'
      ? ['image/jpeg', 'image/png', 'image/webp']
      : ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
    if (allowed.indexOf(file.type) === -1) {
      return { ok: false, error: kind === 'photo'
        ? 'Zdjęcie musi być JPG, PNG albo WebP.'
        : 'Faktura/rachunek musi być PDF, JPG, PNG albo WebP.' };
    }
    if (!file.size || file.size > SERVICE_FILE_MAX_BYTES) {
      return { ok: false, error: 'Plik może mieć najwyżej 5 MB.' };
    }
    return { ok: true, error: null };
  }

  /* Zdjęcie z aparatu telefonu bywa większe niż limit 5 MB i ma
     kilka tysięcy pikseli. Przed wgraniem zmniejszamy je w przeglądarce
     do maks. 1920 px dłuższego boku (proporcje bez zmian), więc limit
     bucketa zostaje, a mechanik nie musi nic robić ręcznie. */
  var SERVICE_PHOTO_MAX_EDGE = 1920;
  function photoResizePlan(width, height, maxEdge) {
    var w = Math.floor(Number(width) || 0);
    var h = Math.floor(Number(height) || 0);
    var max = Math.floor(Number(maxEdge) || SERVICE_PHOTO_MAX_EDGE);
    if (w <= 0 || h <= 0 || max <= 0) return null;
    var longest = Math.max(w, h);
    if (longest <= max) return { width: w, height: h, resized: false };
    var scale = max / longest;
    return {
      width: Math.max(1, Math.round(w * scale)),
      height: Math.max(1, Math.round(h * scale)),
      resized: true
    };
  }

  /* Naklejka dla klienta drukowana przez mechanika: ten sam układ co
     u właściciela, QR prowadzi do publicznej historii po kodzie. */
  function stickerPrintData(vehicleName, vehicleCode) {
    var code = normalizeVehicleCode(vehicleCode || '');
    if (!code) {
      return { ok: false, error: 'Wpisz kod pojazdu klienta, np. MSS-7K2P9. Bez kodu nie ma naklejki.' };
    }
    return {
      ok: true,
      name: String(vehicleName || 'Pojazd').trim().slice(0, 34) || 'Pojazd',
      code: code,
      path: 'public.html?code=' + encodeURIComponent(code)
    };
  }

  /* Start usługi od razu z Zakładki dla Warsztatów: stary klient po
     kodzie MSS/QR albo nowy klient i usługa w jednym flow. */
  function findWorkshopClientsByCode(clients, vehicleCode) {
    var code = normalizeVehicleCode(vehicleCode || '');
    if (!code) return { code: null, matches: [] };
    return {
      code: code,
      matches: (clients || []).filter(function (client) {
        return client && normalizeVehicleCode(client.vehicle_code || '') === code;
      })
    };
  }

  function normalizeClientSearchText(value) {
    return String(value || '').toLowerCase().replace(/ł/g, 'l')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  /* Lista klientów, którą mechanik sam tworzy: szukanie po nazwisku,
     telefonie, motocyklu i kodzie MSS, bez polskich znaków też działa. */
  function searchWorkshopClients(clients, query) {
    var q = normalizeClientSearchText(query).trim();
    var list = (clients || []).filter(Boolean);
    if (!q) return list.slice();
    var qDigits = q.replace(/\D/g, '');
    var qCode = q.replace(/[^a-z0-9]/g, '');
    return list.filter(function (client) {
      var haystack = normalizeClientSearchText(
        [client.name, client.phone, client.vehicle_name, client.vehicle_code]
          .filter(Boolean).join(' '));
      if (haystack.indexOf(q) !== -1) return true;
      if (qDigits.length >= 3 &&
          String(client.phone || '').replace(/\D/g, '').indexOf(qDigits) !== -1) return true;
      return qCode.length >= 3 &&
        normalizeClientSearchText(client.vehicle_code || '').replace(/[^a-z0-9]/g, '')
          .indexOf(qCode) !== -1;
    });
  }

  function validateNewClientService(input) {
    var data = input || {};
    var errors = {};
    var name = typeof data.name === 'string' ? data.name.trim() : '';
    var phone = typeof data.phone === 'string' ? data.phone.trim() : '';
    var vehicleName = typeof data.vehicleName === 'string' ? data.vehicleName.trim() : '';
    if (!name) errors.name = 'Podaj imię i nazwisko klienta.';
    else if (name.length > 120) errors.name = 'Imię i nazwisko może mieć najwyżej 120 znaków.';
    if (phone.length > 30) errors.phone = 'Telefon może mieć najwyżej 30 znaków.';
    if (vehicleName.length > 120) errors.vehicleName = 'Motocykl / pojazd może mieć najwyżej 120 znaków.';
    var service = validateWorkshopService(data);
    Object.keys(service.errors).forEach(function (key) { errors[key] = service.errors[key]; });
    return {
      ok: Object.keys(errors).length === 0,
      errors: errors,
      values: {
        name: name,
        phone: phone || null,
        vehicleName: vehicleName || null,
        vehicleCode: service.values.vehicleCode,
        receivedDate: service.values.receivedDate,
        mileage: service.values.mileage
      }
    };
  }

  function validateDisputeReason(reason) {
    var value = typeof reason === 'string' ? reason.trim() : '';
    if (!value) return { ok: false, error: 'Podaj powód oznaczenia wpisu jako sporny.', value: value };
    if (value.length < 3) return { ok: false, error: 'Powód musi mieć co najmniej 3 znaki.', value: value };
    if (value.length > LIMITS.disputeReasonMax) {
      return {
        ok: false,
        error: 'Powód może mieć najwyżej ' + LIMITS.disputeReasonMax + ' znaków.',
        value: value
      };
    }
    return { ok: true, error: null, value: value };
  }

  function isValidEmail(email) {
    return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  }

  /* Nawigator ekranów: jeden ekran = jedno zadanie.
     Pilnuje, że aktywny jest dokładnie jeden ekran z dozwolonej listy,
     i pamięta stos powrotów (przycisk „Wróć”). Czysta logika, bez DOM —
     strony tylko pokazują/ukrywają sekcje według current(). */
  /* NIP firmy warsztatu: 10 cyfr, suma kontrolna (wagi 6,5,7,2,3,4,5,6,7,
     reszta z dzielenia przez 11 równa ostatniej cyfrze; reszta 10 = NIP
     nieprawidłowy). Bez płatnych baz — sam format i suma kontrolna.
     NIP jest niepubliczny: w historii widać tylko nazwę warsztatu. */
  function validateTaxId(value) {
    var digits = String(value == null ? '' : value).replace(/[\s-]/g, '');
    if (!digits) return { ok: false, error: 'Podaj NIP firmy (10 cyfr).' };
    if (!/^\d{10}$/.test(digits)) {
      return { ok: false, error: 'NIP musi mieć 10 cyfr.' };
    }
    var weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
    var sum = 0;
    for (var i = 0; i < 9; i++) sum += weights[i] * Number(digits[i]);
    var check = sum % 11;
    if (check === 10 || check !== Number(digits[9])) {
      return { ok: false, error: 'Ten NIP ma błędną sumę kontrolną. Sprawdź cyfry.' };
    }
    return { ok: true, value: digits };
  }

  function formatTaxId(value) {
    var digits = String(value == null ? '' : value).replace(/\D/g, '');
    if (digits.length !== 10) return digits;
    return digits.slice(0, 3) + '-' + digits.slice(3, 6) + '-' +
      digits.slice(6, 8) + '-' + digits.slice(8);
  }

  /* NIP przy zapisie warsztatu: wymagany dla każdego konta poza
     administratorem aplikacji (pełny dostęp właściciela do testów).
     Administrator może zostawić pole puste; wpisany NIP nadal musi
     mieć poprawny format i sumę kontrolną. Egzekwuje to też baza
     (trigger) i Edge Function create-workshop — tu jest tylko ekran. */
  function validateWorkshopTaxId(value, isAppAdmin) {
    var raw = String(value == null ? '' : value).trim();
    if (!raw && isAppAdmin) return { ok: true, value: null };
    return validateTaxId(raw);
  }

  /* Zakładka dla Warsztatów (plan Warsztat 199,99 zł/rok):
     wnętrze (klienci, kalendarz, usługi) otwiera się przy aktywnym
     planie oraz administratorowi aplikacji (pełny dostęp bez
     płatności). Warsztat bez planu widzi ekran zakupu ('pay'),
     konto bez warsztatu opis i założenie warsztatu ('locked').
     Danych broni RLS w bazie (has_workshop_plan), a statusy
     potwierdzają funkcje bazy — to jest tylko stan ekranu. */
  function workshopTabState(workshop, loaded, isAppAdmin, hasWorkshopPlan) {
    if (!loaded) return 'loading';
    if (isAppAdmin) return 'inside';
    if (!workshop) return 'locked';
    return hasWorkshopPlan ? 'inside' : 'pay';
  }

  /* Czy plan Warsztat jest aktywny na dany dzień (data końca
     włącznie, jak has_workshop_plan() w bazie). */
  function workshopPlanActive(profile, today) {
    var expires = profile && profile.workshop_plan_expires_at;
    if (!expires) return false;
    var day = today || new Date().toISOString().slice(0, 10);
    return String(expires).slice(0, 10) >= day;
  }

  function createNavigator(screens, initial) {
    var valid = {};
    (screens || []).forEach(function (name) { valid[name] = true; });
    var start = valid[initial] ? initial : (screens || [])[0];
    var stack = start ? [start] : [];

    function current() {
      return stack.length ? stack[stack.length - 1] : null;
    }
    function go(screen) {
      if (!valid[screen]) return false;
      if (current() !== screen) stack.push(screen);
      return true;
    }
    function back() {
      if (stack.length > 1) stack.pop();
      return current();
    }
    function reset(screen) {
      if (!valid[screen]) return false;
      stack = [screen];
      return true;
    }
    return {
      current: current,
      go: go,
      back: back,
      reset: reset,
      canBack: function () { return stack.length > 1; },
      depth: function () { return stack.length; }
    };
  }

  /* ------------------------------------------------------------------ */
  /* Plan Free / Premium (sprzedaż B2C)                                  */
  /* Free: 1 pojazd, max 10 wpisów na pojazd, QR+naklejka, akceptacja.   */
  /* Premium 24,99 zł/rok: pojazdy bez limitu, wpisy bez limitu,        */
  /* PT/OC/AC z ostrzeżeniami, PDF historii, przekazanie pojazdu.        */
  /* Założyciele: 49,99 zł na zawsze. Limity tylko na dodawanie nowych   */
  /* pojazdów/wpisów — istniejące zawsze zostają widoczne.               */
  /* ------------------------------------------------------------------ */
  var PRICING = {
    premiumYearPln: 24.99,
    lifetimePln: 49.99,
    stickersPln: 14.99,
    stickersCount: 2,
    freeVehicleLimit: 1,
    premiumVehicleLimit: Infinity, // Premium: pojazdy bez limitu (2026-12-29)
    freeEntryLimit: 10
  };

  /* profile: {plan, subscription_expires_at} albo null. */
  function isPremium(profile, now) {
    if (!profile || profile.plan !== 'premium') return false;
    if (!profile.subscription_expires_at) return true; // lifetime
    return String(profile.subscription_expires_at).slice(0, 10) >= todayString(now);
  }

  function vehicleLimit(profile, now) {
    return isPremium(profile, now)
      ? PRICING.premiumVehicleLimit
      : PRICING.freeVehicleLimit;
  }

  function canAddVehicle(profile, vehicleCount, now) {
    return Number(vehicleCount || 0) < vehicleLimit(profile, now);
  }

  /* Funkcje Premium: 'pdf', 'transfer' i 'deadlines' (PT/OC/AC).
     Reszta (wpisy do limitu, QR, naklejka, akceptacja) jest darmowa. */
  function premiumFeatureAllowed(feature, profile, now) {
    if (feature !== 'pdf' && feature !== 'transfer' && feature !== 'deadlines') return true;
    return isPremium(profile, now);
  }

  /* Wpisy liczone do limitu Free: wszystkie poza odrzuconymi. */
  function countEntries(reports) {
    return (reports || []).filter(function (r) {
      return r && r.status !== 'rejected';
    }).length;
  }

  function canAddEntry(profile, entryCount, now) {
    if (isPremium(profile, now)) return true;
    return Number(entryCount || 0) < PRICING.freeEntryLimit;
  }

  function entryCountLabel(profile, entryCount, now) {
    var n = Number(entryCount || 0);
    return isPremium(profile, now)
      ? 'Wpisy: ' + n + ' (Premium, bez limitu)'
      : 'Wpisy: ' + n + '/' + PRICING.freeEntryLimit + ' (Free)';
  }

  /* Kod testera: MSS-TESTER-XXXXXX (bez mylących 0/O/1/I).
     Zwraca znormalizowany kod albo null. */
  function normalizePromoCode(value) {
    if (typeof value !== 'string') return null;
    var code = value.trim().toUpperCase();
    return /^MSS-TESTER-[A-HJ-NP-Z2-9]{6}$/.test(code) ? code : null;
  }

  /* Krótki kod pojazdu MSS-XXXXX (5 znaków, alfabet bez mylących
     0/O/1/I/L). Akceptuje zapis z prefiksem i myślnikiem albo samych
     5 znaków, małe/wielkie litery. Zwraca znormalizowany kod albo null. */
  function normalizeVehicleCode(value) {
    if (typeof value !== 'string') return null;
    var compact = value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    var body = compact.indexOf('MSS') === 0 ? compact.slice(3) : compact;
    return /^[A-HJKMNP-Z2-9]{5}$/.test(body) ? 'MSS-' + body : null;
  }

  /* Wyciąga kod pojazdu z tekstu odczytanego przez OCR (kamera).
     Szuka wyłącznie wzorca MSS-XXXXX / MSSXXXXX w śmieciach wokół,
     dopuszcza spacje/myślniki między znakami i małe litery. Znaki
     mylące (0/O, 1/I/L) odrzuca — tak jak normalizeVehicleCode.
     Zwraca znormalizowany kod albo null. */
  function extractVehicleCodeFromText(text) {
    if (typeof text !== 'string') return null;
    var upper = text.toUpperCase();
    var re = /M[\s\-_.:]*S[\s\-_.:]*S[\s\-_.:]*([A-HJKMNP-Z2-9](?:[\s\-_.:]*[A-HJKMNP-Z2-9]){4})(?![A-Z0-9])/g;
    var m;
    while ((m = re.exec(upper)) !== null) {
      var body = m[1].replace(/[^A-Z0-9]/g, '');
      var code = normalizeVehicleCode('MSS-' + body);
      if (code) return code;
    }
    return null;
  }

  function planLabel(profile, now) {
    if (!isPremium(profile, now)) return 'Plan darmowy (Free)';
    if (!profile.subscription_expires_at) return 'Premium na zawsze';
    return 'Premium do ' + formatDate(profile.subscription_expires_at);
  }

  return {
    LIMITS: LIMITS,
    PRICING: PRICING,
    isPremium: isPremium,
    vehicleLimit: vehicleLimit,
    canAddVehicle: canAddVehicle,
    countEntries: countEntries,
    canAddEntry: canAddEntry,
    entryCountLabel: entryCountLabel,
    premiumFeatureAllowed: premiumFeatureAllowed,
    normalizePromoCode: normalizePromoCode,
    normalizeVehicleCode: normalizeVehicleCode,
    extractVehicleCodeFromText: extractVehicleCodeFromText,
    planLabel: planLabel,
    SERVICE_TYPES: SERVICE_TYPES,
    VEHICLE_TYPES: VEHICLE_TYPES,
    normalizeVehicleType: normalizeVehicleType,
    vehicleTypeLabel: vehicleTypeLabel,
    STATUS_LABELS: STATUS_LABELS,
    AUTHOR_LABELS: AUTHOR_LABELS,
    escapeHtml: escapeHtml,
    transliteratePolish: transliteratePolish,
    transliterate: transliteratePolish,
    isValidPin: isValidPin,
    validatePin: validatePin,
    isValidTransferCode: isValidTransferCode,
    validateTransferCode: validateTransferCode,
    isValidDateString: isValidDateString,
    isFutureDate: isFutureDate,
    todayString: todayString,
    formatDate: formatDate,
    formatDateTime: formatDateTime,
    formatMileage: formatMileage,
    deadlineState: deadlineState,
    deadlineReminderLead: deadlineReminderLead,
    deadlineRemindersEnabled: deadlineRemindersEnabled,
    statusLabel: statusLabel,
    authorLabel: authorLabel,
    typeLabel: typeLabel,
    serviceTypeOptions: serviceTypeOptions,
    serviceTypeOptionGroups: serviceTypeOptionGroups,
    isKnownType: isKnownType,
    validateEntry: validateEntry,
    validateEntryForm: validateEntry,
    validateVehicle: validateVehicle,
    validateWorkshop: validateWorkshop,
    validateWorkshopName: validateWorkshopName,
    WORKSHOP_HOUR_GROUPS: WORKSHOP_HOUR_GROUPS,
    workshopHourOptions: workshopHourOptions,
    parseWorkshopHours: parseWorkshopHours,
    validateWorkshopHoursSelection: validateWorkshopHoursSelection,
    APPOINTMENT_STATUSES: APPOINTMENT_STATUSES,
    appointmentStatusLabel: appointmentStatusLabel,
    isAppointmentStatus: isAppointmentStatus,
    appointmentTimeOptions: appointmentTimeOptions,
    normalizeAppointmentTime: normalizeAppointmentTime,
    validateAppointment: validateAppointment,
    WORKSHOP_SERVICE_STATUSES: WORKSHOP_SERVICE_STATUSES,
    workshopServiceStatusLabel: workshopServiceStatusLabel,
    isWorkshopServiceStatus: isWorkshopServiceStatus,
    validateWorkshopService: validateWorkshopService,
    openWorkshopServices: openWorkshopServices,
    serviceClosePlan: serviceClosePlan,
    validateServiceTask: validateServiceTask,
    validateServiceNote: validateServiceNote,
    serviceTileSummary: serviceTileSummary,
    parseInvoiceItems: parseInvoiceItems,
    formatMoney: formatMoney,
    buildServiceReceiptHtml: buildServiceReceiptHtml,
    buildServiceCloseNote: buildServiceCloseNote,
    validateServiceFile: validateServiceFile,
    photoResizePlan: photoResizePlan,
    SERVICE_PHOTO_MAX_EDGE: SERVICE_PHOTO_MAX_EDGE,
    stickerPrintData: stickerPrintData,
    findWorkshopClientsByCode: findWorkshopClientsByCode,
    searchWorkshopClients: searchWorkshopClients,
    validateNewClientService: validateNewClientService,
    SERVICE_FILE_MAX_BYTES: SERVICE_FILE_MAX_BYTES,
    validateDisputeReason: validateDisputeReason,
    isValidEmail: isValidEmail,
    validateTaxId: validateTaxId,
    validateWorkshopTaxId: validateWorkshopTaxId,
    formatTaxId: formatTaxId,
    workshopTabState: workshopTabState,
    workshopPlanActive: workshopPlanActive,
    createNavigator: createNavigator
  };
});
