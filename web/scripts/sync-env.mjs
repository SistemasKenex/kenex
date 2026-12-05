#!/usr/bin/env node
// Generates web/.env.local from the repo-root .env.local.
// Copies ONLY the public Supabase URL and anon key (never the service role or any other secret).
// Accepts either NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY or SUPABASE_URL / SUPABASE_ANON_KEY in the root file.
// Usage: node scripts/sync-env.mjs [--mock]   (--mock adds NEXT_PUBLIC_WEBCHAT_MOCK=1 for local development)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(here, '..');
const rootEnv = resolve(webDir, '..', '.env.local');
const outEnv = resolve(webDir, '.env.local');

if (!existsSync(rootEnv)) {
  console.error('No se encontró el .env.local raíz:', rootEnv);
  process.exit(1);
}

const parsed = {};
for (const raw of readFileSync(rootEnv, 'utf8').split(/\r?\n/)) {
  const line = raw.trim();
  if (!line || line.startsWith('#')) continue;
  const eq = line.indexOf('=');
  if (eq < 0) continue;
  const key = line.slice(0, eq).trim();
  let value = line.slice(eq + 1).trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
  parsed[key] = value;
}

const url = parsed.NEXT_PUBLIC_SUPABASE_URL || parsed.SUPABASE_URL || '';
const anon = parsed.NEXT_PUBLIC_SUPABASE_ANON_KEY || parsed.SUPABASE_ANON_KEY || '';

// Defensive check: the anon key must not be a service_role JWT.
function jwtRole(token) {
  try {
    const payload = token.split('.')[1];
    return JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')).role;
  } catch {
    return undefined;
  }
}
if (anon && (jwtRole(anon) === 'service_role' || anon.startsWith('sb_secret_'))) {
  console.error('La clave indicada como anon es una service role / secret key. No se copia al front.');
  process.exit(1);
}

const lines = [
  '# Generado por scripts/sync-env.mjs desde el .env.local raíz. No editar a mano.',
  '# Solo variables públicas: nunca la service role key.',
  `NEXT_PUBLIC_SUPABASE_URL=${url}`,
  `NEXT_PUBLIC_SUPABASE_ANON_KEY=${anon}`,
];
if (process.argv.includes('--mock')) lines.push('NEXT_PUBLIC_WEBCHAT_MOCK=1');

writeFileSync(outEnv, lines.join('\n') + '\n', 'utf8');
console.log(`web/.env.local escrito · URL ${url ? 'presente' : 'FALTA'} · anon key ${anon ? 'presente' : 'FALTA'}${process.argv.includes('--mock') ? ' · mock del chat web activado' : ''}`);
