// Recording tools for one tutorial chapter: the REAL admin (next dev on :3107) against the studio's
// LOCAL Supabase with demo data (estudio/demo.mjs). Nothing here talks to production.
//
// What a Playwright video lacks and a tutorial needs is drawn INSIDE the page:
//   · a visible cursor that glides to every click (Playwright does not record the pointer) + a pulse;
//   · a subtitle strip at the bottom, OUTSIDE the app (the app is shortened by FRANJA px), so the
//     text never covers what is being explained;
//   · a title card at the start.
// Edge Functions do not run locally: the few the admin calls are answered here (fakeFunctions).
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';
import { LOCAL, psql } from './estudio/local.mjs';
import { DEMO_PASSWORD } from './estudio/demo.mjs';
import { clip, mezclar } from './voz.mjs';

export const BASE = 'http://localhost:3107';
export const ANCHO = 1440, ALTO_APP = 900, FRANJA = 86, ALTO = ALTO_APP + FRANJA;

const UI = `
(() => {
  if (window.__tutUI) return; window.__tutUI = true;
  const css = document.createElement('style');
  css.textContent = \`
    .app { height: calc(100vh - ${FRANJA}px) !important; }
    .scrim { bottom: ${FRANJA}px !important; }
    nextjs-portal, [data-nextjs-toast], #__next-build-watcher { display: none !important; }
    #tut-franja { position: fixed; left: 0; right: 0; bottom: 0; height: ${FRANJA}px; z-index: 2147483646;
      background: #14183d; color: #fff; display: flex; align-items: center; justify-content: center; padding: 0 70px;
      font: 600 21px/1.38 'DM Sans', Inter, system-ui, sans-serif; text-align: center; box-sizing: border-box; transition: opacity .25s; }
    #tut-franja small { display: block; font-weight: 600; font-size: 13px; color: #a5b4ff; letter-spacing: .08em; text-transform: uppercase; margin-bottom: 3px; }
    #tut-cursor { position: fixed; z-index: 2147483647; width: 22px; height: 22px; margin: -3px 0 0 -3px; pointer-events: none; }
    #tut-cursor svg { filter: drop-shadow(0 1px 2px rgba(0,0,0,.45)); }
    .tut-pulso { position: fixed; z-index: 2147483645; width: 44px; height: 44px; margin: -22px 0 0 -22px; border-radius: 50%;
      border: 3px solid #5b6cff; pointer-events: none; animation: tutPulso .55s ease-out forwards; }
    @keyframes tutPulso { from { transform: scale(.3); opacity: 1; } to { transform: scale(1.4); opacity: 0; } }
    #tut-portada { position: fixed; inset: 0; z-index: 2147483647; display: flex; flex-direction: column; align-items: center;
      justify-content: center; text-align: center; color: #fff; background: linear-gradient(135deg, #14183d 0%, #3442c7 100%);
      font-family: 'DM Sans', Inter, system-ui, sans-serif; transition: opacity .5s; }
    #tut-portada .k { color: #a5b4ff; font-weight: 700; letter-spacing: .2em; font-size: 16px; margin-bottom: 18px; }
    #tut-portada .t { font-weight: 800; font-size: 54px; margin: 0 80px; letter-spacing: -.01em; }
    #tut-portada .d { font-size: 22px; opacity: .85; margin: 18px 140px 0; line-height: 1.45; }
    #tut-resaltar { position: fixed; z-index: 2147483644; border: 3px solid #5b6cff; border-radius: 12px; pointer-events: none;
      box-shadow: 0 0 0 4000px rgba(20,24,61,.22); transition: all .25s; }
  \`;
  const franja = document.createElement('div'); franja.id = 'tut-franja'; franja.style.opacity = '0';
  const cur = document.createElement('div'); cur.id = 'tut-cursor';
  cur.innerHTML = '<svg width="22" height="26" viewBox="0 0 22 26"><path d="M2 2 L2 21 L7 16 L11 24 L14 22.5 L10 14.8 L17 14.8 Z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  cur.style.left = '720px'; cur.style.top = '420px';
  const montar = () => { document.head.appendChild(css); document.body.appendChild(franja); document.body.appendChild(cur); };
  if (document.body) montar(); else document.addEventListener('DOMContentLoaded', montar);
  addEventListener('mousemove', e => { cur.style.left = e.clientX + 'px'; cur.style.top = e.clientY + 'px'; }, true);
  addEventListener('mousedown', e => { const p = document.createElement('div'); p.className = 'tut-pulso';
    p.style.left = e.clientX + 'px'; p.style.top = e.clientY + 'px'; document.body.appendChild(p); setTimeout(() => p.remove(), 600); }, true);
  window.__tut = {
    sub(txt, etiqueta) { franja.innerHTML = (etiqueta ? '<div><small>' + etiqueta + '</small>' : '<div>') + txt + '</div>'; franja.style.opacity = txt ? '1' : '0'; },
    portada(k, t, d) { let p = document.getElementById('tut-portada'); if (!p) { p = document.createElement('div'); p.id = 'tut-portada'; document.body.appendChild(p); }
      p.style.opacity = '1'; p.innerHTML = '<div class="k">' + k + '</div><div class="t">' + t + '</div>' + (d ? '<div class="d">' + d + '</div>' : ''); },
    quitarPortada() { const p = document.getElementById('tut-portada'); if (p) { p.style.opacity = '0'; setTimeout(() => p.remove(), 600); } },
    resaltar(r) { let h = document.getElementById('tut-resaltar'); if (!r) { if (h) h.remove(); return; }
      if (!h) { h = document.createElement('div'); h.id = 'tut-resaltar'; document.body.appendChild(h); }
      Object.assign(h.style, { left: (r.x - 6) + 'px', top: (r.y - 6) + 'px', width: (r.width + 12) + 'px', height: (r.height + 12) + 'px' }); },
  };
})();`;

// ── Visible actions ──────────────────────────────────────────────────────────────────────────────
export function acciones(page, voz = null) {
  let pos = { x: 720, y: 420 };
  // Narration: a new subtitle waits until the previous clip finished; clips are logged with their
  // offset from marcarInicio() and mixed into the mp4 afterwards (voz.mjs).
  let finVoz = 0;
  const hablar = async (texto) => {
    if (!voz || !texto) return 0;
    const espera = finVoz - Date.now();
    if (espera > 0) await page.waitForTimeout(espera);
    const c = clip(texto);
    voz.clips.push({ file: c.file, abs: Date.now() + 150 });
    finVoz = Date.now() + 150 + c.dur * 1000 + 350;
    return c.dur * 1000;
  };
  const esperarVoz = async () => { const e = finVoz - Date.now(); if (e > 0) await page.waitForTimeout(e); };
  const pausa = (ms) => page.waitForTimeout(ms);
  const moverA = async (x, y) => {
    const pasos = Math.max(8, Math.min(32, Math.round(Math.hypot(x - pos.x, y - pos.y) / 22)));
    await page.mouse.move(x, y, { steps: pasos });
    pos = { x, y };
  };
  const caja = async (loc) => {
    const l = loc.first();
    await l.waitFor({ state: 'visible', timeout: 15000 });
    await l.scrollIntoViewIfNeeded().catch(() => {});
    return l.boundingBox();
  };
  const a = {
    page, pausa, moverA,
    sub: async (txt, ms = 0, etiqueta) => {
      if (txt) { const e = finVoz - Date.now(); if (e > 0) await pausa(e); } else await esperarVoz();
      await page.evaluate(([t, e]) => window.__tut.sub(t, e), [txt, etiqueta || null]);
      await hablar(txt);
      if (ms) await pausa(ms);
    },
    portada: async (k, t, d, ms = 3000) => {
      await page.evaluate(([k, t, d]) => window.__tut.portada(k, t, d), [k, t, d || '']);
      await pausa(400);
      const dur = await hablar(`${t}. ${d || ''}`);
      await pausa(Math.max(ms - 400, dur + 300));
    },
    esperarVoz,
    quitarPortada: async () => { await page.evaluate(() => window.__tut.quitarPortada()); await pausa(700); },
    resaltar: async (loc, ms = 1600) => { const b = await caja(loc); await page.evaluate(r => window.__tut.resaltar(r), b); await pausa(ms); await page.evaluate(() => window.__tut.resaltar(null)); },
    señalar: async (loc, ms = 900) => { const b = await caja(loc); await moverA(b.x + Math.min(b.width / 2, 60), b.y + b.height / 2); await pausa(ms); },
    clic: async (loc, ms = 700) => {
      const b = await caja(loc);
      await moverA(b.x + Math.min(b.width / 2, 60), b.y + b.height / 2);
      await pausa(250);
      await loc.first().click({ timeout: 4000 }).catch(() => loc.first().click({ force: true }));
      await pausa(ms);
    },
    escribir: async (loc, texto, ms = 400) => {
      const b = await caja(loc);
      await moverA(b.x + Math.min(b.width / 2, 80), b.y + b.height / 2);
      await loc.first().click();
      await loc.first().fill('');
      await loc.first().pressSequentially(String(texto), { delay: 38 });
      await pausa(ms);
    },
    elegir: async (loc, valor, ms = 600) => {
      const b = await caja(loc);
      await moverA(b.x + Math.min(b.width / 2, 80), b.y + b.height / 2);
      await pausa(250);
      await loc.first().selectOption(valor);
      await pausa(ms);
    },
    // Drag with the visible cursor (Etapas board).
    arrastrar: async (desde, hasta, ms = 900) => {
      const b1 = await caja(desde), b2 = await caja(hasta);
      await moverA(b1.x + b1.width / 2, b1.y + Math.min(30, b1.height / 2));
      await page.mouse.down();
      await pausa(200);
      await moverA(b2.x + b2.width / 2, b2.y + Math.min(80, b2.height / 2));
      await pausa(250);
      await page.mouse.up();
      await pausa(ms);
    },
  };
  return a;
}

// ── Fake Edge Functions (they do not run in the local studio) ──────────────────────────────────
function jwtSub(req) {
  try { return JSON.parse(Buffer.from(req.headers()['authorization'].split(' ')[1].split('.')[1], 'base64url').toString()).sub; } catch { return null; }
}
const lit = (v) => (v == null ? 'null' : "'" + String(v).replace(/'/g, "''") + "'");
export const PEDIDOS_DEMO = {
  default: [],
  'Gabriela Rivas': [{ source: 'shopify', ref: '#CV1842', status: 'Pagado · en preparación', total: 64, currency: 'USD', items: ['1 × Cubitt Teens'], date: null }],
  'Patricia Lugo': [{ source: 'odoo', ref: 'CL5512', status: 'Despachado', total: 58, currency: 'USD', items: ['1 × Reloj casual correa de resina AE-1200WH-1AV'], invoice_status: 'Facturado', dispatch: { agency: 'MRW', tracking: 'MRW-0000000', status: 'En tránsito' } }],
  'Jesús Herrera': [{ source: 'odoo', ref: 'CL5390', status: 'Entregado', total: 36, currency: 'USD', items: ['3 × Calculadora portatil HL-4A'], invoice_status: 'Facturado' }],
  'Pedro Castillo': [{ source: 'shopify', ref: '#CV1203', status: 'Entregado', total: 79, currency: 'USD', items: ['1 × VIVA Pro'] }],
};
async function fakeFunctions(route) {
  const req = route.request();
  const name = new URL(req.url()).pathname.split('/').pop();
  let body = {};
  try { body = req.postDataJSON() || {}; } catch { /* empty */ }
  const ok = (j) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(j) });
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
  if (name === 'send-message') {
    const uid = jwtSub(req);
    const t = String(body.text || '');
    psql(`insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, body, delivery_status, client_msg_id)
            select id, country, 'out', 'user', ${lit(uid)}, 'text', ${lit(t)}, 'delivered', ${lit(body.client_msg_id)} from public.conversations where id = ${lit(body.conversation_id)};
          update public.conversations set human_replied_at = now(), handled_by = 'human', ai_paused = true,
            assignee_user_id = coalesce(assignee_user_id, ${lit(uid)}) where id = ${lit(body.conversation_id)};`);
    return ok({ ok: true });
  }
  if (name === 'commerce-lookup') {
    const who = psql(`select ct.name from public.contacts ct where ct.id = ${lit(body.contact_id)}`).trim();
    await new Promise((r) => setTimeout(r, 600));
    return ok({ orders: PEDIDOS_DEMO[who] ?? PEDIDOS_DEMO.default });
  }
  if (name === 'catalog-sync') { await new Promise((r) => setTimeout(r, 1200)); psql(`update public.commerce_connections set last_sync_at = now() where id = ${lit(body.connection_id)}`); return ok({ ok: true }); }
  if (name === 'admin-users') {
    if (body.action === 'list_invitations') return ok({ invitations: [], link_ttl: '1 hora' });
    return ok({ email_status: 'sent', email_message: null, invite_url: BASE + '/login/bienvenida#demo', link_ttl: '1 hora' });
  }
  return ok({ ok: true });
}

/** Opens the studio logged in as Daniela (admin) and recording. */
export async function abrirEstudio({ ruta, dir, headed = false, email = 'daniela.rojas@demo.kenex' }) {
  const browser = await chromium.launch({ headless: !headed });
  const ctx = await browser.newContext({
    viewport: { width: ANCHO, height: ALTO }, deviceScaleFactor: 1, locale: 'es-VE', timezoneId: 'America/Caracas',
    ...(dir ? { recordVideo: { dir, size: { width: ANCHO, height: ALTO } } } : {}),
  });
  const externas = new Set(), errores = [];
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE }).catch(() => {});
  ctx.on('request', (r) => {
    const u = new URL(r.url());
    // Allowed: the local app, the local Supabase and Shopify's public CDN (product photos).
    if (!['127.0.0.1', 'localhost'].includes(u.hostname) && u.hostname !== 'cdn.shopify.com') externas.add(u.origin);
  });
  await ctx.route(/\/functions\/v1\//, fakeFunctions);
  await ctx.route(/\.supabase\.co\//, (r) => { externas.add('BLOQUEADO ' + new URL(r.request().url()).origin); r.abort(); });
  await ctx.addInitScript({ content: UI });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errores.push('pageerror: ' + String(e.message || e).slice(0, 240)));
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' && !/instant navigation|favicon|Download the React DevTools|net::ERR/i.test(t)) errores.push('console: ' + t.slice(0, 240));
  });
  page.on('dialog', (d) => d.accept().catch(() => {}));
  await page.goto(BASE + '/login');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  await page.fill('#lg-email', email);
  await page.fill('#lg-pw', DEMO_PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/(inbox|etapas|conocimiento|agente|catalogo|chat-links|equipo|usuarios)/, { timeout: 60000 });
  if (ruta && !page.url().endsWith(ruta)) await page.goto(BASE + ruta);
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(2500);
  return {
    page, ctx, browser, errores, externas,
    cerrar: async () => { await ctx.close().catch(() => {}); await browser.close().catch(() => {}); },
  };
}

/** Records one chapter: opens the studio, runs the script, returns the webm and where it starts. */
export async function grabarCapitulo({ ruta, guion, dir, headed = false, narrar = true }) {
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  const e = await abrirEstudio({ ruta, dir, headed });
  const page = e.page;
  const voz = narrar ? { clips: [] } : null;
  const a = acciones(page, voz);
  let inicio = null, inicioAbs = 0, fallo = null;
  try {
    await guion(page, a, { marcarInicio: () => { inicioAbs = Date.now(); inicio = (inicioAbs - t0) / 1000; } });
    await a.esperarVoz();
    await page.waitForTimeout(500);
  } catch (err) {
    fallo = err;
    await page.screenshot({ path: dir + '/fallo.png' }).catch(() => {});
  }
  const errores = [...e.errores], externas = [...e.externas];
  const video = page.video();
  await e.cerrar();
  const webm = video ? await video.path() : null;
  const clips = (voz?.clips ?? []).map((c) => ({ file: c.file, t: (c.abs - inicioAbs) / 1000 + 0.1 }));
  return { webm, inicio: inicio ?? 0, errores, externas, fallo, clips };
}

// webm → H.264 mp4 (from the title card) + poster.
export function convertir({ webm, inicio, mp4, poster, clips = [] }) {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', webm, '-ss', String(Math.max(0, inicio - 0.1)),
    '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '25', '-movflags', '+faststart', '-an', mp4]);
  mezclar(mp4, clips);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-ss', '1.0', '-i', mp4, '-frames:v', '1', '-q:v', '3', poster]);
  const dur = parseFloat(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4]).toString());
  return { duracion: dur, bytes: fs.statSync(mp4).size };
}

// Contact sheet (one frame every N seconds) to review a recording without watching it.
export function hojaDeContacto(mp4, jpg, cada = 4) {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', mp4, '-vf', `fps=1/${cada},scale=520:-1,tile=4x4`, '-frames:v', '1', '-q:v', '4', jpg]);
}

export { LOCAL, psql };
