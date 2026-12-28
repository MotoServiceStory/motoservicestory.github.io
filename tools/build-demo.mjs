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

function inlineScript(code) {
  return '<script>\n' + code.replace(/<\/script/gi, '<\\/script') + '\n</script>';
}

function buildPage(file) {
  let html = readFileSync(join(repo, file), 'utf8');
  // Funkcje-zamienniki, nie stringi: kod bibliotek zawiera wzorce $&, $'
  // itd., które w stringu zamiennika wstawiłyby fragmenty oryginału.
  // W demo notka o trybie demo jest raz, nad przełącznikiem widoków;
  // wewnętrzny baner strony ukrywamy, żeby się nie dublował.
  html = html.replace('<link rel="stylesheet" href="assets/app.css">',
    () => '<style>\n' + css + '\n.demo-banner { display: none; }\n</style>');
  html = html.replace('<script src="assets/logic.js"></script>', () => inlineScript(logic));
  html = html.replace('<script src="assets/qrcode.js"></script>', () => inlineScript(qr));
  // Fikcyjna konfiguracja: w demo nie ma prawdziwego adresu ani klucza.
  html = html.replace(/var SUPABASE_URL = '[^']*';/, "var SUPABASE_URL = 'https://demo.invalid';");
  html = html.replace(/var SUPABASE_KEY = '[^']*';/, "var SUPABASE_KEY = 'demo-key';");
  // Tryb demo wymuszony na stałe.
  html = html.replace("var DEMO = params.get('demo') === '1';",
    'var DEMO = true; /* demo bundle: tryb demo wymuszony */');
  // Linki do regulaminu/polityki nie prowadzą donikąd w jednym pliku.
  html = html.replace(/href="(regulamin|polityka-prywatnosci)\.html"/g, 'href="#"');
  // SDK Supabase nigdy się nie ładuje w demo; adres też podmieniamy.
  html = html.replace('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', 'about:blank');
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
         display: flex; flex-direction: column; background: #fdfdfc; }
  .demo-switch { display: flex; gap: 24px; justify-content: center; padding: 10px 16px 0;
                 position: sticky; top: 0; z-index: 10; background: #fdfdfc; }
  .demo-switch button { min-height: 36px; padding: 6px 2px; font-size: 14px; font-weight: 400;
    border: none; border-bottom: 2px solid transparent; background: transparent;
    color: #7a7f84; cursor: pointer; }
  .demo-switch button.active { color: #1c1e20; font-weight: 500; border-bottom-color: #2e6b8a; }
  .demo-note { padding: 4px 16px 8px; font-size: 12px; color: #7a7f84;
               border-bottom: 1px solid #e7e7e2; text-align: center; white-space: nowrap;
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
