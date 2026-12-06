// Quick look at the studio: logs in as the demo admin and screenshots every module.
//   node tests/tutoriales/sondeo.mjs <outDir>
import { chromium } from 'playwright';
const out = process.argv[2] || '.';
const BASE = 'http://localhost:3107';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-VE', timezoneId: 'America/Caracas' });
const externas = new Set();
ctx.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', 'localhost'].includes(u.hostname)) externas.add(u.origin); });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e.message).slice(0, 200)));
p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
await p.goto(BASE + '/login');
await p.waitForLoadState('networkidle');
await p.waitForTimeout(2500);
await p.fill('#lg-email', 'daniela.rojas@demo.kenex');
await p.fill('#lg-pw', 'Demo-Kenex-2026!');
await p.keyboard.press('Enter');
await p.waitForURL(/inbox/, { timeout: 30000 }).catch(async (e) => { await p.screenshot({ path: out + '/login-fail.png' }); console.log(errs); throw e; });
for (const r of ['inbox', 'etapas', 'conocimiento', 'agente', 'catalogo', 'chat-links', 'equipo', 'usuarios']) {
  await p.goto(BASE + '/' + r);
  await p.waitForTimeout(r === 'inbox' ? 6000 : 3500);
  await p.screenshot({ path: `${out}/${r}.png` });
}
console.log('externas:', [...externas]);
console.log('errores:', errs.slice(0, 15));
await b.close();
