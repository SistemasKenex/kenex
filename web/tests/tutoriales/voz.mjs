// Narration for the tutorials: every subtitle (and the title card) is read aloud by a neural voice,
// generated once per text and cached in out/_voz/<hash>.mp3. The recorder waits for each clip to end
// before showing the next subtitle, so voice, subtitle and screen stay in sync.
//
// Voice: es-VE-PaolaNeural through `edge-tts` (pip install edge-tts). Only the tutorial script text is
// sent to the TTS service (no customer data: the scripts only mention demo people).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const CACHE = path.join(AQUI, 'out', '_voz');
export const VOZ = { voice: 'es-VE-PaolaNeural', rate: '+6%' };

// How the TTS should SAY what the subtitle WRITES.
const DECIR = [
  [/\bIA\b/g, 'i a'], [/\bUTM\b/g, 'u te eme'], [/\bSKU\b/g, 'código'], [/\bOdoo\b/g, 'Odú'],
  [/\bround robin\b/gi, 'raund robin'], [/\bMarkdown\b/g, 'márkdaun'], [/\bCubitt Pro\b/g, 'Cúbit Pro'],
  [/\bCubitt\b/g, 'Cúbit'], [/\bKenex\b/g, 'Kénex'], [/«|»/g, ''], [/…/g, '.'], [/\bVE\b/g, 'Venezuela'],
];
export const paraDecir = (t) => DECIR.reduce((s, [re, r]) => s.replace(re, r), String(t)).replace(/\s+/g, ' ').trim();

/** Returns {file, dur} for a text, generating it if it is not cached. */
export function clip(texto) {
  const t = paraDecir(texto);
  const h = crypto.createHash('sha1').update(`${VOZ.voice}|${VOZ.rate}|${t}`).digest('hex').slice(0, 16);
  const file = path.join(CACHE, h + '.mp3');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(CACHE, { recursive: true });
    for (let i = 0; ; i++) {
      try {
        execFileSync('python', ['-m', 'edge_tts', '--voice', VOZ.voice, `--rate=${VOZ.rate}`, '--text', t, '--write-media', file], { stdio: 'pipe' });
        break;
      } catch (e) {
        if (i >= 2) throw new Error('TTS falló: ' + String(e.stderr || e.message).slice(0, 300));
      }
    }
  }
  const dur = parseFloat(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString());
  return { file, dur };
}

/** Every a.sub('…') / a.portada(K, '…', '…') text in a script file, to generate the clips before recording. */
export function textosDelGuion(src) {
  const out = [];
  const str = `'((?:[^'\\\\]|\\\\.)*)'`;
  for (const m of src.matchAll(new RegExp(`a\\.sub\\(${str}`, 'g'))) if (m[1]) out.push(m[1].replace(/\\'/g, "'"));
  for (const m of src.matchAll(new RegExp(`a\\.portada\\(K, ${str}, ${str}`, 'g'))) out.push(`${m[1]}. ${m[2]}`.replace(/\\'/g, "'"));
  return out;
}

/** Mixes the clips (at their offsets, seconds from the start of the mp4) into the video. */
export function mezclar(mp4, clips) {
  if (!clips.length) return;
  const tmp = mp4.replace(/\.mp4$/, '.voz.mp4');
  const args = ['-loglevel', 'error', '-y', '-i', mp4];
  clips.forEach((c) => args.push('-i', c.file));
  const parts = clips.map((c, i) => `[${i + 1}:a]adelay=${Math.max(0, Math.round(c.t * 1000))}:all=1[a${i}]`);
  const filter = `${parts.join(';')};${clips.map((_, i) => `[a${i}]`).join('')}amix=inputs=${clips.length}:normalize=0:dropout_transition=0,volume=1.6,apad[aout]`;
  args.push('-filter_complex', filter, '-map', '0:v', '-map', '[aout]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '96k', '-ar', '44100', '-shortest', '-movflags', '+faststart', tmp);
  execFileSync('ffmpeg', args);
  fs.renameSync(tmp, mp4);
}
