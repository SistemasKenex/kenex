// Checks the "Ver tutorial" popup in PRODUCTION (read-only): logs in with the dev admin
// (KENEX_ADMIN_EMAIL/PASSWORD from Kenex/.env.local), opens each module's popup and checks the video loads.
//   node tests/tutoriales/verificar-prod.mjs <outDir>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const env = Object.fromEntries(fs.readFileSync(path.resolve(AQUI, '../../../.env.local'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]));
const out = process.argv[2] || '.';
const BASE = 'https://kenex.vercel.app';
const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-VE' })).newPage();
await p.goto(BASE + '/login');
await p.waitForLoadState('networkidle');
await p.fill('#lg-email', env.KENEX_ADMIN_EMAIL);
await p.fill('#lg-pw', env.KENEX_ADMIN_PASSWORD);
await p.keyboard.press('Enter');
await p.waitForURL(/inbox/, { timeout: 60000 });
for (const r of ['inbox', 'etapas', 'conocimiento', 'agente', 'catalogo', 'chat-links', 'equipo', 'usuarios']) {
  await p.goto(BASE + '/' + r);
  const btn = p.locator('.tutbtn');
  await btn.waitFor({ timeout: 20000 });
  await btn.click();
  const v = p.locator('.tut video');
  await v.waitFor();
  await p.waitForFunction(() => { const x = document.querySelector('.tut video'); return x && x.readyState >= 2; }, null, { timeout: 30000 });
  const info = await p.evaluate(() => { const x = document.querySelector('.tut video'); return { dur: Math.round(x.duration), w: x.videoWidth, caps: document.querySelectorAll('.tut-list li').length }; });
  console.log(r, JSON.stringify(info));
  if (r === 'inbox') { await p.waitForTimeout(4000); await p.screenshot({ path: out + '/prod-inbox-tutorial.png' }); }
  await p.keyboard.press('Escape');
}
await b.close();
