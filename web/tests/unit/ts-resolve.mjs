// Lets `node --test` load the app's TypeScript modules: extensionless relative imports and `@/` resolve to .ts files.
import { register } from 'node:module';
register(
  'data:text/javascript,' +
    encodeURIComponent(`
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = ${JSON.stringify(new URL('../../', import.meta.url).href)};
export async function resolve(spec, ctx, next) {
  let s = spec.startsWith('@/') ? new URL(spec.slice(2), root).href : spec;
  if ((s.startsWith('.') || s.startsWith('file:')) && !/\\.[cm]?[jt]sx?$/.test(s)) {
    const base = new URL(s, ctx.parentURL);
    for (const ext of ['.ts', '.tsx', '/index.ts']) {
      const u = new URL(base.href + ext);
      if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
    }
  }
  return next(s, ctx);
}`),
);
