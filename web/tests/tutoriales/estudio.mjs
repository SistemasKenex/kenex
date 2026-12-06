// Prepares the tutorial studio: a LOCAL Supabase (Docker, ports 556xx) with every migration, cut off
// from production (estudio/aislar.sql), plus demo data (estudio/demo.mjs).
//
//   node tests/tutoriales/estudio.mjs preparar   → start (or restart) the local copy and load demo data
//   node tests/tutoriales/estudio.mjs parar      → stop it (data kept in the Docker volume)
//
// The public store catalog (products + variants) is copied READ-ONLY from production into out/ so the
// Catálogo screen looks real; customers and chats are always invented.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { psql } from './estudio/local.mjs';
import { sembrar } from './estudio/demo.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '../../..');
const SB = path.join(AQUI, 'sb');
const cmd = process.argv[2];
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const supabase = (...a) => spawnSync(npx, ['-y', 'supabase', ...a, '--workdir', '.'], { cwd: SB, stdio: 'inherit', shell: process.platform === 'win32' });

if (cmd === 'parar') { supabase('stop'); process.exit(0); }
if (cmd !== 'preparar') { console.error('Uso: node tests/tutoriales/estudio.mjs preparar|parar'); process.exit(1); }

// 1) migrations → local copy (gitignored) and start
const dst = path.join(SB, 'supabase', 'migrations');
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(path.join(RAIZ, 'supabase', 'migrations'), dst, { recursive: true });
const r = supabase('start', '-x', 'studio,imgproxy,edge-runtime,logflare,vector,supavisor,postgres-meta,mailpit');
if (r.status !== 0) process.exit(r.status ?? 1);
// New migrations since the last start (a restored volume does not re-apply them)
supabase('migration', 'up', '--local');

// 2) cut off production
psql(fs.readFileSync(path.join(AQUI, 'estudio', 'aislar.sql'), 'utf8'));

// 3) public catalog, read-only, once
const out = path.join(AQUI, 'out');
fs.mkdirSync(out, { recursive: true });
if (!fs.existsSync(path.join(out, 'catalogo.json'))) {
  const q = (sql) => JSON.parse(execFileSync('python', ['-I', path.join(RAIZ, 'scripts', 'supa_sql.py'), '-'], { input: sql, maxBuffer: 256 * 1024 * 1024 }).toString())[0].rows;
  fs.writeFileSync(path.join(out, 'catalogo.json'), JSON.stringify(q(`select json_agg(x) as rows from (
    select cp.country, cp.brand, cp.product_gid, cp.handle, cp.title, cp.product_type, cp.vendor, cp.tags, cp.status, cp.url,
           cp.description_text, cp.specs, cp.family_code, cp.image_url, cp.search_text
    from catalog_products cp where cp.country = 'VE' and upper(coalesce(cp.status,'ACTIVE')) = 'ACTIVE') x;`)));
  fs.writeFileSync(path.join(out, 'variantes.json'), JSON.stringify(q(`select json_agg(x) as rows from (
    select cp.product_gid, v.variant_gid, v.legacy_id, v.sku, v.title, v.options, v.color_es, v.price_usd, v.compare_at_usd, v.available, v.low_stock, v.image_url
    from catalog_variants v join catalog_products cp on cp.id = v.product_id where cp.country = 'VE') x;`)));
}

// 4) demo data
await sembrar({ catalogo: true });
console.log(`
Estudio listo. Ahora, en otra terminal (desde web/), el admin contra la copia local:
  NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:55621 NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon de estudio/local.mjs> npx next dev -p 3107
y luego: node tests/tutoriales/grabar.mjs <modulo>`);
