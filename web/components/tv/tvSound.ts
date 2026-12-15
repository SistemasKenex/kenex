'use client';
// Broadcast chimes for /tv/almacen using Web Audio API (no external audio assets required).
// Two unmistakably distinct patterns so warehouse staff can tell Producto vs Envío/Agencia by ear.

export type TvAlertKind = 'cambio_producto' | 'cambio_envio' | 'cancelacion';

let sharedCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx) sharedCtx = new Ctor();
  return sharedCtx;
}

/** Call inside any user gesture (e.g. Fullscreen or Sound button click) to unlock Smart TV audio. */
export async function unlockTvAudio(): Promise<boolean> {
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended') await ctx.resume();
    return ctx.state === 'running';
  } catch {
    return false;
  }
}

export function isTvAudioUnlocked(): boolean {
  return sharedCtx?.state === 'running';
}

function playTone(
  ctx: AudioContext,
  opts: { freq: number; start: number; dur: number; type: OscillatorType; gain: number },
) {
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = opts.type;
  osc.frequency.setValueAtTime(opts.freq, opts.start);

  amp.gain.setValueAtTime(0.0001, opts.start);
  amp.gain.exponentialRampToValueAtTime(opts.gain, opts.start + 0.015);
  amp.gain.exponentialRampToValueAtTime(0.0001, opts.start + opts.dur);

  osc.connect(amp);
  amp.connect(ctx.destination);
  osc.start(opts.start);
  osc.stop(opts.start + opts.dur + 0.02);
}

/**
 * Plays a distinct alert chime for the given category:
 * - cambio_producto: crisp double ascending bell (E5 -> B5, E5 -> C6)
 * - cambio_envio: warm 4-note courier/dispatch chime (G4 -> C5 -> A4 -> D5)
 * - cancelacion: urgent descending stop-alert klaxon (A5 -> E5, A5 -> D5)
 */
export async function playTvAlertSound(kind: TvAlertKind): Promise<boolean> {
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended') await ctx.resume();
    if (ctx.state !== 'running') return false;
    const t0 = ctx.currentTime + 0.02;

    if (kind === 'cancelacion') {
      // Urgent descending two-pulse STOP alert — unmistakably distinct from product & shipping chimes
      const notes = [
        { freq: 880.0, at: 0.0, dur: 0.16 }, // A5
        { freq: 622.25, at: 0.17, dur: 0.2 }, // Eb5 (dissonant urgent drop)
        { freq: 880.0, at: 0.44, dur: 0.16 }, // A5
        { freq: 587.33, at: 0.61, dur: 0.34 }, // D5
      ];
      for (const n of notes) {
        playTone(ctx, { freq: n.freq, start: t0 + n.at, dur: n.dur, type: 'sawtooth', gain: 0.16 });
        playTone(ctx, { freq: n.freq, start: t0 + n.at, dur: n.dur, type: 'triangle', gain: 0.24 });
      }
    } else if (kind === 'cambio_producto') {
      // High, energetic double bell — unmistakable for product swap / addition
      const notes = [
        { freq: 659.25, at: 0.0, dur: 0.16 }, // E5
        { freq: 987.77, at: 0.14, dur: 0.24 }, // B5
        { freq: 659.25, at: 0.44, dur: 0.16 }, // E5
        { freq: 1046.5, at: 0.58, dur: 0.34 }, // C6
      ];
      for (const n of notes) {
        playTone(ctx, { freq: n.freq, start: t0 + n.at, dur: n.dur, type: 'triangle', gain: 0.32 });
        playTone(ctx, { freq: n.freq * 2, start: t0 + n.at, dur: n.dur * 0.65, type: 'sine', gain: 0.08 });
      }
    } else {
      // Lower, warm 3-step courier chime — unmistakably different for shipping/agency/address changes
      const notes = [
        { freq: 392.0, at: 0.0, dur: 0.2 }, // G4
        { freq: 523.25, at: 0.2, dur: 0.2 }, // C5
        { freq: 440.0, at: 0.42, dur: 0.18 }, // A4
        { freq: 587.33, at: 0.6, dur: 0.42 }, // D5
      ];
      for (const n of notes) {
        playTone(ctx, { freq: n.freq, start: t0 + n.at, dur: n.dur, type: 'sine', gain: 0.36 });
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** Tiny confirmation blip when operator clicks Sound ON. */
export async function playTvUnlockBlip(): Promise<boolean> {
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended') await ctx.resume();
    if (ctx.state !== 'running') return false;
    playTone(ctx, { freq: 783.99, start: ctx.currentTime + 0.01, dur: 0.11, type: 'sine', gain: 0.18 });
    return true;
  } catch {
    return false;
  }
}
