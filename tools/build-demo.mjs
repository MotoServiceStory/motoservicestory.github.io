/*
 * Buduje jednoplikowe demo Moto Service Story z prawdziwego kodu pilota.
 * Użycie: node tools/build-demo.mjs [ścieżka-wyjściowa]
 * Domyślnie: ../../files/demo-moto-service-story.html względem repo
 * (repo leży w hidden_files/repo, demo w files/ celu).
 *
 * Demo = index.html + public.html w iframe'ach z przełącznikiem
 * Właściciel / Widok po QR. CSS i JS wbudowane w plik, tryb demo
 * wymuszony, konfiguracja Supabase podmieniona na fikcyjną — zero sieci,
 * zero prawdziwych kluczy i tokenów.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(repo, '..', '..', 'files', 'demo-moto-service-story.html');

const css = readFileSync(join(repo, 'assets', 'app.css'), 'utf8');
const logic = readFileSync(join(repo, 'assets', 'logic.js'), 'utf8');
const qr = readFileSync(join(repo, 'assets', 'qrcode.js'), 'utf8');
const scanner = readFileSync(join(repo, 'assets', 'code-scanner.js'), 'utf8');
// Logo MSS w nagłówku (i ikona instalacji) jako data URI — demo jest
// jednoplikowe, względna ścieżka do ikony by się w iframe nie wczytała.
const logoDataUri = 'data:image/png;base64,' +
  readFileSync(join(repo, 'assets', 'icons', 'icon-192.png')).toString('base64');

function inlineScript(code) {
  return '<script>\n' + code.replace(/<\/script/gi, '<\\/script') + '\n</script>';
}

function buildPage(file) {
  let html = readFileSync(join(repo, file), 'utf8');
  // Funkcje-zamienniki, nie stringi: kod bibliotek zawiera wzorce $&, $'
  // itd., które w stringu zamiennika wstawiłyby fragmenty oryginału.
  html = html.replace(/<link rel="stylesheet" href="assets\/app\.css(\?v=\d+)?">/,
    () => '<style>\n' + css + '\n</style>');
  html = html.replace(/<script src="assets\/logic\.js(\?v=\d+)?"><\/script>/, () => inlineScript(logic));
  html = html.replace(/<script src="assets\/qrcode\.js(\?v=\d+)?"><\/script>/, () => inlineScript(qr));
  html = html.replace(/<script src="assets\/code-scanner\.js(\?v=\d+)?"><\/script>/, () => inlineScript(scanner));
  // Fikcyjna konfiguracja: w demo nie ma prawdziwego adresu ani klucza.
  html = html.replace(/var SUPABASE_URL = '[^']*';/, "var SUPABASE_URL = 'https://demo.invalid';");
  html = html.replace(/var SUPABASE_KEY = '[^']*';/, "var SUPABASE_KEY = 'demo-key';");
  // Tryb demo wymuszony na stałe.
  html = html.replace("var DEMO = params.get('demo') === '1';",
    'var DEMO = true; /* demo bundle: tryb demo wymuszony */');
  // Linki do regulaminu/polityki nie prowadzą donikąd w jednym pliku.
  html = html.split('assets/icons/icon-192.png').join(logoDataUri);
  html = html.replace(/href="(regulamin|polityka-prywatnosci)\.html"/g, 'href="#"');
  // SDK Supabase nigdy się nie ładuje w demo; adres też podmieniamy.
  html = html.replace('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', 'about:blank');
  html = html.replace('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js', 'about:blank');
  return html;
}

let owner = buildPage('index.html');
// Prawdziwy link QR prowadzi do widoku po QR; w demo adres przykładowy,
// sam widok publiczny jest w zakładce „Widok po QR” na górze demo.
owner = owner.replace(
  /function publicUrlFor\(vehicle\) \{[\s\S]*?\n\}/,
  "function publicUrlFor(vehicle) {\n" +
  "  return 'https://demo.motoservicestory.example/historia?token=' +\n" +
  "    encodeURIComponent(vehicle.public_token || '');\n" +
  '}');
const pub = buildPage('public.html');

for (const [name, page] of [['owner', owner], ['public', pub]]) {
  if (/thmcpoehpycqfbgpdjyf|eyJhbGciOi/.test(page)) {
    throw new Error(`Demo ${name} zawiera prawdziwą konfigurację Supabase — przerywam.`);
  }
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

const demo = `<!DOCTYPE html>
<html lang="pl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Moto Service Story — demo</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; height: 100%; }
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
         display: flex; flex-direction: column; background: #f4f6f8; }
  .demo-switch { display: flex; gap: 6px; padding: 6px 10px; background: #14213d;
                 position: sticky; top: 0; z-index: 10; }
  .demo-switch button { flex: 1; min-height: 36px; padding: 6px 6px; font-size: 14px; font-weight: 600;
    border: 2px solid #fca311; border-radius: 8px; background: transparent;
    color: #fff; cursor: pointer; }
  .demo-switch button.active { background: #fca311; color: #14213d; }
  .demo-note { padding: 3px 10px; font-size: 11.5px; color: #333; background: #fff3d6;
               border-bottom: 1px solid #e5d9b8; text-align: center; white-space: nowrap;
               overflow: hidden; text-overflow: ellipsis; }
  iframe { flex: 1; width: 100%; border: 0; display: none; background: #fff; }
  iframe.active { display: block; }
</style>
</head>
<body>
<nav class="demo-switch" aria-label="Wybór widoku demo">
  <button id="tabOwner" class="active" type="button">Właściciel</button>
  <button id="tabPublic" type="button">Widok po QR</button>
</nav>
<div class="demo-note">Demo — dane przykładowe, nic nie jest zapisywane.</div>
<iframe id="frameOwner" title="Widok właściciela (demo)"></iframe>
<iframe id="framePublic" title="Widok po zeskanowaniu QR (demo)"></iframe>
<script>
'use strict';
function decodePage(b64) {
  var bin = atob(b64);
  var bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}
var pages = {
  owner: decodePage('${b64(owner)}'),
  public: decodePage('${b64(pub)}')
};
var frames = { owner: document.getElementById('frameOwner'),
               public: document.getElementById('framePublic') };
var tabs = { owner: document.getElementById('tabOwner'),
             public: document.getElementById('tabPublic') };
var loaded = {};
function showView(name) {
  Object.keys(frames).forEach(function (key) {
    frames[key].classList.toggle('active', key === name);
    tabs[key].classList.toggle('active', key === name);
  });
  if (!loaded[name]) {
    frames[name].srcdoc = pages[name];
    loaded[name] = true;
  }
}
tabs.owner.addEventListener('click', function () { showView('owner'); });
tabs.public.addEventListener('click', function () { showView('public'); });
showView('owner');
</script>
</body>
</html>
`;

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, demo);
console.log(`Demo zapisane: ${out} (${demo.length} B)`);
