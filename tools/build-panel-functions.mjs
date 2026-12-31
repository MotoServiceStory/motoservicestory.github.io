/*
 * Buduje jednoplikowe wersje Edge Functions pilota do wklejenia
 * w edytorze panelu Supabase (Edge Functions -> Deploy a new function
 * -> Via Editor). Każda funkcja w repo importuje ../_shared/helpers.ts;
 * wersja panelowa ma helpery wbudowane w ten sam plik, więc wykonawca
 * w przeglądarce wkleja dokładnie jeden plik na funkcję, bez tworzenia
 * folderu _shared w panelu.
 *
 * Użycie: node tools/build-panel-functions.mjs
 * Wynik: supabase/functions-panel/<nazwa>.ts (generowane, nie edytować
 * ręcznie — źródłem prawdy jest supabase/functions/).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(repo, 'supabase', 'functions-panel');

const FUNCTIONS = [
  'add-workshop-entry',
  'submit-entry',
  'review-entry',
  'create-workshop',
  'vehicle-transfer',
  'generate-vehicle-pdf-v2',
  'create_checkout',
  'rapid-processor',
  'redeem-promo',
  'create-sticker-checkout',
  'public-history-by-code',
  'install-stats',
  'deadline-reminders',
];

// Helpery bez importu createClient (dodajemy go raz na górze pliku)
// i bez słowa export (ten sam zakres co funkcja).
const helpersRaw = readFileSync(
  join(repo, 'supabase', 'functions', '_shared', 'helpers.ts'), 'utf8');
const helpers = helpersRaw
  .replace(/^import \{ createClient \} from "[^"]+";\n/m, '')
  .replace(/^export /gm, '');

if (helpers.includes('export ') || helpers.includes('../_shared')) {
  throw new Error('Helpery po przetworzeniu nadal zawierają export/import _shared');
}

mkdirSync(outDir, { recursive: true });

for (const name of FUNCTIONS) {
  const src = readFileSync(
    join(repo, 'supabase', 'functions', name, 'index.ts'), 'utf8');
  // Usuń import z ../_shared/helpers.ts (wieloliniowy).
  const body = src.replace(
    /import \{[^}]*\} from "\.\.\/_shared\/helpers\.ts";\n/, '');
  if (body.includes('../_shared')) {
    throw new Error(name + ': nadal zawiera import _shared');
  }
  const header =
    '// ' + name + ' — wersja jednoplikowa do wklejenia w panelu Supabase.\n' +
    '// GENEROWANE przez tools/build-panel-functions.mjs z supabase/functions/' +
    name + '/index.ts\n' +
    '// + supabase/functions/_shared/helpers.ts. Nie edytować ręcznie.\n' +
    '// verify_jwt=false (ustawić w panelu przy deployu).\n\n' +
    'import { createClient } from "https://esm.sh/@supabase/supabase-js@2";\n\n' +
    '// ---- _shared/helpers.ts (wbudowane) ----\n';
  const out = header + helpers + '\n// ---- ' + name + '/index.ts ----\n' + body;
  writeFileSync(join(outDir, name + '.ts'), out);
  console.log(name + '.ts', out.length, 'znaków');
}
