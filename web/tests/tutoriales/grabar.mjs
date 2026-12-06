// Records a module's tutorials with the real admin in the studio (local Supabase + demo data) and,
// with `--subir`, publishes them to PRODUCTION: bucket `tutorials` + table tutorial_videos (0439).
//
//   node tests/tutoriales/estudio.mjs preparar        → local Supabase + demo data (once per session)
//   (next dev against the studio: see README in this folder)
//   node tests/tutoriales/grabar.mjs inbox                  → records every chapter of the module
//   node tests/tutoriales/grabar.mjs inbox --solo tomar     → only one
//   node tests/tutoriales/grabar.mjs inbox --subir          → records and publishes (replaces the module's chapters)
//   node tests/tutoriales/grabar.mjs inbox --solo-subir     → publishes the recordings already in out/ (after reviewing them)
//   --headed to watch it record.
//
// Output in tests/tutoriales/out/<module>/: <chapter>.mp4, .jpg (poster) and -hoja.jpg (contact sheet to review).
// Publishing uses SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ACCESS_TOKEN from Kenex/.env.local.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { grabarCapitulo, convertir, hojaDeContacto } from './grabacion.mjs';
import { clip, textosDelGuion } from './voz.mjs';
import { sembrar } from './estudio/demo.mjs';
import { psql } from './estudio/local.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '../../..');
const args = process.argv.slice(2);
const modulo = args.find((x) => !x.startsWith('--') && args[args.indexOf(x) - 1] !== '--solo');
if (!modulo) { console.error('Uso: node tests/tutoriales/grabar.mjs <modulo> [--solo <capitulo>] [--subir] [--headed]'); process.exit(1); }
const solo = args.includes('--solo') ? args[args.indexOf('--solo') + 1] : null;
const soloSubir = args.includes('--solo-subir');
const subir = args.includes('--subir') || soloSubir;
const headed = args.includes('--headed');
const sinVoz = args.includes('--sin-voz');

const G = await import('./guiones/' + modulo + '.mjs');
// Narration clips first (cached), so recording never stalls waiting for the TTS service.
if (!sinVoz && !args.includes('--solo-subir')) {
  const textos = textosDelGuion(fs.readFileSync(path.join(AQUI, 'guiones', modulo + '.mjs'), 'utf8'));
  for (const t of textos) clip(t);
  console.log(`voz: ${textos.length} textos listos`);
}
const OUT = path.join(AQUI, 'out', modulo);
fs.mkdirSync(OUT, { recursive: true });

const hechos = [];
let fallos = 0;
if (soloSubir) {
  for (const cap of G.capitulos) {
    if (solo && cap.id !== solo) continue;
    const mp4 = path.join(OUT, cap.id + '.mp4'), poster = path.join(OUT, cap.id + '.jpg');
    if (!fs.existsSync(mp4) || !fs.existsSync(poster)) { console.error('  ✗ falta la grabación de', cap.id); fallos++; continue; }
    const duracion = parseFloat(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4]).toString());
    hechos.push({ ...cap, mp4, poster, duracion });
  }
}
const conCatalogo = soloSubir || Number(psql('select count(*) from public.catalog_products').trim()) > 0;
for (const cap of soloSubir ? [] : G.capitulos) {
  if (solo && cap.id !== solo) continue;
  console.log(`\n▶ ${cap.id} — ${cap.titulo}`);
  await sembrar({ catalogo: !conCatalogo && !hechos.length });   // every chapter starts from the same demo state
  if (cap.preparar) psql(cap.preparar);
  const tmp = path.join(OUT, '_webm', cap.id);
  fs.rmSync(tmp, { recursive: true, force: true });
  const r = await grabarCapitulo({ ruta: cap.ruta, guion: cap.guion, dir: tmp, headed, narrar: !sinVoz });
  if (r.fallo) {
    const lineas = String(r.fallo.message || r.fallo).split(/\r?\n/).filter((l) => l.trim()).slice(0, 4);
    console.error('  ✗ el guion falló:', lineas.join(' | '), '→', path.join(tmp, 'fallo.png'));
    fallos++; continue;
  }
  if (r.externas.length) { console.error('  ✗ salió de la máquina — no se publica:', r.externas); fallos++; continue; }
  if (r.errores.length) console.warn('  ! errores de consola:', r.errores.slice(0, 5));
  const mp4 = path.join(OUT, cap.id + '.mp4'), poster = path.join(OUT, cap.id + '.jpg');
  const info = convertir({ webm: r.webm, inicio: r.inicio, mp4, poster, clips: r.clips });
  hojaDeContacto(mp4, path.join(OUT, cap.id + '-hoja.jpg'), Math.max(2, Math.ceil(info.duracion / 16)));
  console.log(`  ✓ ${info.duracion.toFixed(1)} s · ${(info.bytes / 1048576).toFixed(1)} MB → ${path.relative(RAIZ, mp4)}`);
  hechos.push({ ...cap, mp4, poster, duracion: info.duracion });
}

if (subir && hechos.length && !fallos) {
  const env = Object.fromEntries(fs.readFileSync(path.join(RAIZ, '.env.local'), 'utf8').split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]));
  const ref = 'pfmorgdfdalskqetysax', key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key || !env.SUPABASE_ACCESS_TOKEN) throw new Error('Faltan SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ACCESS_TOKEN en Kenex/.env.local');
  const sql = async (q) => {
    const r = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + env.SUPABASE_ACCESS_TOKEN, 'Content-Type': 'application/json', 'User-Agent': 'kenex-scripts' },
      body: JSON.stringify({ query: q }),
    });
    const t = await r.text(); if (!r.ok) throw new Error(t); return JSON.parse(t);
  };
  const subirArchivo = async (ruta, archivo, tipo) => {
    const r = await fetch(`https://${ref}.supabase.co/storage/v1/object/tutorials/${ruta}`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, apikey: key, 'Content-Type': tipo, 'x-upsert': 'true', 'cache-control': '3600' },
      body: fs.readFileSync(archivo),
    });
    if (!r.ok) throw new Error(`subir ${ruta}: ${r.status} ${await r.text()}`);
  };
  const lit = (s) => (s == null ? 'null' : "'" + String(s).replace(/'/g, "''") + "'");
  for (const [i, c] of G.capitulos.entries()) {
    const h = hechos.find((x) => x.id === c.id);
    if (!h) continue;
    const base = `${modulo}/${c.id}`;
    await subirArchivo(base + '.mp4', h.mp4, 'video/mp4');
    await subirArchivo(base + '.jpg', h.poster, 'image/jpeg');
    // One row per (module, file): re-recording replaces the video and updates title/position/duration.
    await sql(`insert into public.tutorial_videos (module, position, title, description, file_path, poster_path, duration_s)
      values (${lit(modulo)}, ${i + 1}, ${lit(c.titulo)}, ${lit(c.descripcion)}, ${lit(base + '.mp4')}, ${lit(base + '.jpg')}, ${Math.round(h.duracion)})
      on conflict (module, file_path) do update set position = excluded.position, title = excluded.title, description = excluded.description,
        poster_path = excluded.poster_path, duration_s = excluded.duration_s, updated_at = now();`);
    console.log('  ↑ publicado', base);
  }
  // Chapters removed from the script disappear from the popup (the files stay in the bucket).
  if (!solo) {
  const vigentes = G.capitulos.map((c) => lit(`${modulo}/${c.id}.mp4`)).join(',');
  await sql(`delete from public.tutorial_videos where module = ${lit(modulo)} and file_path not in (${vigentes});`);
  }
}
if (subir && fallos) console.error('\nNo se publicó nada: hubo capítulos con fallas.');
console.log(fallos ? `\n✗ ${fallos} capítulo(s) con fallas` : `\n✓ ${hechos.length} capítulo(s) grabados`);
process.exit(fallos ? 1 : 0);
