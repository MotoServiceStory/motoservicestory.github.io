/*
 * Weryfikacja migracji 0000_baseline + 0001_security_redesign na lokalnym
 * silniku Postgres (PGlite = Postgres skompilowany do WASM, w pamięci).
 * Zero sieci do Supabase, zero sekretów: schemat auth i role Supabase
 * (anon/authenticated/service_role) odtwarza minimalny stub poniżej.
 *
 * Uruchomienie (pglite instalujemy poza repo, np. w /tmp):
 *   mkdir -p /tmp/mss-pglite && cd /tmp/mss-pglite && npm init -y \
 *     && npm install @electric-sql/pglite
 *   node tests/migration-check.mjs
 * Skrypt szuka @electric-sql/pglite kolejno: jako zwykły import (gdyby był
 * w node_modules repo), w $PGLITE_MODULE, w /tmp/mss-pglite/node_modules.
 * Kod wyjścia 0 = wszystkie sprawdzenia przeszły.
 */
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

async function loadPGlite() {
  /* pgcrypto jest w PGlite rozszerzeniem contrib i trzeba je doładować,
     inaczej CREATE EXTENSION pgcrypto z migracji kończy się błędem. */
  try {
    const main = await import('@electric-sql/pglite');
    const contrib = await import('@electric-sql/pglite/contrib/pgcrypto');
    return { PGlite: main.PGlite, pgcrypto: contrib.pgcrypto };
  } catch { /* szukamy dalej */ }
  const candidates = [
    process.env.PGLITE_MODULE,
    '/tmp/mss-pglite/node_modules/@electric-sql/pglite/dist/index.js',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      const main = await import(pathToFileURL(candidate).href);
      const contribPath = path.join(path.dirname(candidate), 'contrib/pgcrypto.js');
      const contrib = await import(pathToFileURL(contribPath).href);
      return { PGlite: main.PGlite, pgcrypto: contrib.pgcrypto };
    }
  }
  throw new Error(
    'Nie znaleziono @electric-sql/pglite. Zainstaluj w /tmp/mss-pglite ' +
    '(npm install @electric-sql/pglite) albo ustaw PGLITE_MODULE.');
}

const repoRoot = process.env.MSS_REPO
  ? path.resolve(process.env.MSS_REPO)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineSql = await readFile(
  path.join(repoRoot, 'supabase/migrations/0000_baseline.sql'), 'utf8');
const migrationSql = await readFile(
  path.join(repoRoot, 'supabase/migrations/0001_security_redesign.sql'), 'utf8');

const { PGlite, pgcrypto } = await loadPGlite();
const db = new PGlite({ extensions: { pgcrypto } });

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`OK   ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
  }
}
async function scalar(sql, params) {
  const res = await db.query(sql, params);
  return res.rows[0] ? Object.values(res.rows[0])[0] : null;
}

/* --- Stub środowiska Supabase: role + schemat auth (tylko do testu) --- */
await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('test.uid', true), '')::uuid
  $$;
  create function auth.role() returns text language sql stable as $$
    select nullif(current_setting('test.role', true), '')
  $$;
`);

const version = await scalar('select version()');
console.log('Silnik:', version);

/* --- Baseline (stan z panelu 2026-12-28) --- */
await db.exec(baselineSql);
check('0000_baseline wykonany', true);

/* --- Dane testowe jak na produkcji: pojazd + wpis przypisany + osierocony --- */
const OWNER = '11111111-1111-1111-1111-111111111111';
const VEHICLE = '22222222-2222-2222-2222-222222222222';
const ORPHAN_VEHICLE = '99999999-9999-9999-9999-999999999999';
const TOKEN = 'test-token-0123456789abcdef';
await db.query('insert into auth.users (id) values ($1)', [OWNER]);
await db.query(
  `insert into public.vehicles (id, user_id, name, model, vin, public_token, current_mileage)
   values ($1, $2, 'Mój motocykl', 'Yamaha MT-07', 'VIN123', $3, 24500)`,
  [VEHICLE, OWNER, TOKEN]);
await db.query(
  `insert into public.service_reports (vehicle_id, type, title, mileage, date)
   values ($1, 'olej', 'Wymiana oleju', 24000, '2026-11-28')`, [VEHICLE]);
await db.query(
  `insert into public.service_reports (vehicle_id, type, title, mileage, date)
   values ($1, 'opony', 'Osierocony wpis', 10000, '2026-01-10')`, [ORPHAN_VEHICLE]);

/* --- Migracja pilota --- */
let migrationError = null;
try {
  await db.exec(migrationSql);
} catch (e) {
  migrationError = e;
}
check('0001 przechodzi mimo osieroconego wpisu', !migrationError,
  migrationError ? String(migrationError.message || migrationError) : '');
if (migrationError) {
  console.log(`\nWynik: ${passed} OK, ${failed} FAIL (migracja przerwana)`);
  process.exit(1);
}

check('osierocony wpis nie został skasowany',
  (await scalar('select count(*)::int from public.service_reports where vehicle_id = $1',
    [ORPHAN_VEHICLE])) === 1);
check('istniejące wpisy dostały approved/owner',
  (await scalar(`select count(*)::int from public.service_reports
                 where status = 'approved' and author_type = 'owner'`)) === 2);
check('FK service_reports->vehicles istnieje jako NOT VALID',
  (await scalar(`select convalidated from pg_constraint
                 where conname = 'service_reports_vehicle_fk'`)) === false);
check('kolumny PT/OC/AC dodane do vehicles',
  (await scalar(`select count(*)::int from information_schema.columns
                 where table_schema = 'public' and table_name = 'vehicles'
                   and column_name in ('inspection_date','insurance_oc_date','insurance_ac_date')`)) === 3);
check('tabele workshops/workshop_pins/vehicle_transfers istnieją',
  (await scalar(`select count(*)::int from information_schema.tables
                 where table_schema = 'public'
                   and table_name in ('workshops','workshop_pins','vehicle_transfers')`)) === 3);

/* Nowy osierocony wpis ma być odrzucony przez FK mimo NOT VALID. */
let orphanInsertRejected = false;
try {
  await db.query(
    `insert into public.service_reports (vehicle_id, type, title)
     values ($1, 'olej', 'Nowy osierocony')`, [ORPHAN_VEHICLE]);
} catch { orphanInsertRejected = true; }
check('nowy wpis dla nieistniejącego pojazdu odrzucany przez FK', orphanInsertRejected);

/* --- Wpisy we wszystkich statusach + publiczny podgląd --- */
for (const [status, title] of [
  ['pending', 'Zgłoszenie pending'],
  ['rejected', 'Wpis odrzucony'],
  ['disputed', 'Wpis sporny'],
]) {
  await db.query(
    `insert into public.service_reports
       (vehicle_id, type, title, mileage, date, status, author_type, workshop_name)
     values ($1, 'klocki', $2, 24100, '2026-12-01', $3, 'workshop', 'Warsztat Testowy')`,
    [VEHICLE, title, status]);
}

const history = await scalar('select public.get_public_history($1)', [TOKEN]);
check('get_public_history zwraca pojazd dla dobrego tokenu',
  !!history && history.vehicle && history.vehicle.name === 'Mój motocykl');
const titles = (history?.reports || []).map((r) => r.title).sort();
check('get_public_history zwraca tylko approved+disputed',
  JSON.stringify(titles) === JSON.stringify(['Wpis sporny', 'Wymiana oleju']),
  'zwrócone: ' + JSON.stringify(titles));
check('get_public_history nie ujawnia VIN ani PT/OC/AC',
  !!history && !('vin' in history.vehicle)
    && !('inspection_date' in history.vehicle)
    && !('insurance_oc_date' in history.vehicle));
check('get_public_history mapuje date na service_date',
  (history?.reports || []).every((r) => 'service_date' in r));
check('get_public_history zwraca NULL dla złego tokenu',
  (await scalar('select public.get_public_history($1)', ['zly-token-0123456789'])) === null);
check('get_public_history zwraca NULL dla pustego/krótkiego tokenu',
  (await scalar('select public.get_public_history($1)', [''])) === null
    && (await scalar('select public.get_public_history($1)', [null])) === null);

/* --- Polityki RLS --- */
const policies = (await db.query(
  `select tablename, policyname, cmd, roles::text as roles
     from pg_policies where schemaname = 'public' order by tablename, policyname`)).rows;
console.log('\nPolityki po migracji (' + policies.length + '):');
for (const p of policies) console.log(`  ${p.tablename}: ${p.policyname} [${p.cmd}] ${p.roles}`);

const names = new Set(policies.map((p) => p.policyname));
check('publiczne polityki service_reports zdjęte',
  !names.has('Allow public read') && !names.has('Allow public insert')
    && !names.has('Allow authenticated update')
    && !names.has('service_reports_delete_own'));
for (const expected of [
  'service_reports_select_owner', 'service_reports_insert_owner',
  'profiles_update_own', 'vehicles_update_own',
  'service_items_update_own', 'workshops_select_own', 'workshops_update_own',
]) {
  check(`polityka ${expected} istnieje`, names.has(expected));
}
check('brak polityk UPDATE/DELETE na service_reports',
  !policies.some((p) => p.tablename === 'service_reports'
    && (p.cmd === 'UPDATE' || p.cmd === 'DELETE')));
check('workshop_pins i vehicle_transfers bez polityk (tylko service_role)',
  !policies.some((p) => p.tablename === 'workshop_pins' || p.tablename === 'vehicle_transfers'));
check('żadna polityka nie dopuszcza roli public/anon',
  !policies.some((p) => /\bpublic\b|\banon\b/.test(p.roles)),
  JSON.stringify(policies.filter((p) => /\bpublic\b|\banon\b/.test(p.roles))));

/* Granty: anon nie ma grantów tabelowych, ma EXECUTE na get_public_history. */
check('anon bez grantów tabelowych w schemacie public',
  (await scalar(`select count(*)::int from information_schema.role_table_grants
                 where table_schema = 'public' and grantee = 'anon'`)) === 0);
check('anon ma EXECUTE na get_public_history',
  (await scalar(`select has_function_privilege('anon',
                   'public.get_public_history(text)', 'execute')`)) === true);
check('authenticated bez grantów na workshop_pins',
  (await scalar(`select count(*)::int from information_schema.role_table_grants
                 where table_schema = 'public' and grantee = 'authenticated'
                   and table_name = 'workshop_pins'`)) === 0);

/* --- Limit 10 pending (trigger) --- */
await db.query(
  `insert into public.service_reports (vehicle_id, type, title, status, author_type, workshop_name)
   select $1, 'olej', 'Pending ' || g, 'pending', 'workshop_unverified', 'Warsztat X'
     from generate_series(1, 9) g`, [VEHICLE]);
let pendingLimitHit = false;
try {
  await db.query(
    `insert into public.service_reports (vehicle_id, type, title, status, author_type, workshop_name)
     values ($1, 'olej', 'Jedenasty pending', 'pending', 'workshop_unverified', 'Warsztat X')`,
    [VEHICLE]);
} catch (e) {
  pendingLimitHit = String(e.message || e).includes('PENDING_LIMIT');
}
check('trigger blokuje 11. wpis pending dla pojazdu', pendingLimitHit);

/* --- Idempotentność: drugie wykonanie 0001 --- */
let secondRunError = null;
try {
  await db.exec(migrationSql);
} catch (e) {
  secondRunError = e;
}
check('drugie wykonanie 0001 też przechodzi (idempotentność)',
  !secondRunError,
  secondRunError ? String(secondRunError.message || secondRunError) : '');

console.log(`\nWynik: ${passed} OK, ${failed} FAIL`);
await db.close();
process.exit(failed === 0 ? 0 : 1);
