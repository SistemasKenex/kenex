// Probe for the «Asesor» filter (inbox + etapas) in the studio.
import { chromium } from 'playwright';
const out = process.argv[2] || '.';
const BASE = 'http://localhost:3107';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-VE', timezoneId: 'America/Caracas' });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e.message).slice(0, 200)));
p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
await p.goto(BASE + '/login'); await p.waitForLoadState('networkidle'); await p.waitForTimeout(2000);
await p.fill('#lg-email', 'daniela.rojas@demo.kenex'); await p.fill('#lg-pw', 'Demo-Kenex-2026!'); await p.keyboard.press('Enter');
await p.waitForURL(/inbox/, { timeout: 30000 });
await p.waitForTimeout(4000);
const sel = p.locator('select[aria-label="Asesor"]');
console.log('inbox opciones:', await sel.locator('option').allTextContents());
const tabs = async () => (await p.locator('.qtabs button').allTextContents()).join(' | ');
console.log('inbox todos:', await p.locator('.list-meta .tnum').textContent(), '·', await tabs());
const opts = await sel.locator('option').all();
for (const o of opts.slice(1)) {
  const v = await o.getAttribute('value'); const t = await o.textContent();
  await sel.selectOption(v); await p.waitForTimeout(1500);
  console.log(' ', t, '→', await p.locator('.list-meta .tnum').textContent(), '·', await tabs());
}
await sel.selectOption({ index: 2 }); await p.waitForTimeout(1200);
await p.screenshot({ path: out + '/inbox-asesor.png' });
await p.goto(BASE + '/etapas'); await p.waitForTimeout(3500);
const es = p.locator('select[aria-label="Asesor"]');
console.log('etapas opciones:', await es.locator('option').allTextContents());
const tarjetas = async () => (await p.locator('article.kcard').count()) + ' tarjetas · ' + (await p.locator('.between .faint.tnum').first().textContent());
console.log('etapas todos:', await tarjetas());
for (const v of ['mine', 'unassigned', 'ai']) { await es.selectOption(v); await p.waitForTimeout(1800); console.log(' ', v, '→', await tarjetas()); }
const eo = await es.locator('optgroup option').all();
for (const o of eo) { await es.selectOption(await o.getAttribute('value')); await p.waitForTimeout(1800); console.log(' ', await o.textContent(), '→', await tarjetas()); }
await es.selectOption({ index: 5 }); await p.waitForTimeout(1500);
await p.screenshot({ path: out + '/etapas-asesor.png' });
console.log('errores:', errs.slice(0, 10));
await b.close();
