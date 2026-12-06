// The studio's LOCAL Supabase (tests/tutoriales/sb, ports 556xx). The keys below are the public
// demo keys every `supabase start` prints: they only open this local copy, never production.
import { spawnSync } from 'node:child_process';

export const LOCAL = {
  url: 'http://127.0.0.1:55621',
  anon: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0',
  service: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU',
  db: 'supabase_db_kenex-tutoriales',
};

/** Runs SQL in the local studio database (stdin, UTF-8). Throws with psql's error. */
export function psql(sql, { quiet = true } = {}) {
  const r = spawnSync('docker', ['exec', '-i', LOCAL.db, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At', ...(quiet ? ['-q'] : [])],
    { input: Buffer.from(sql, 'utf8'), maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('psql: ' + (r.stderr?.toString() || r.error?.message || 'error').slice(0, 2000));
  return r.stdout.toString();
}
