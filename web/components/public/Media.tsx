'use client';
// Voice notes and images in the public web chat: recorder (MediaRecorder), image preparation (JPEG ≤ 1600 px),
// attach menu, preview sheet and the audio/image bubbles.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';

export const MAX_RECORD_S = 180;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_SIDE = 1600;

/** payload of a media message (poll): media_url, mime, duration_s, transcript. */
export function mediaOf(payload: unknown): { url: string | null; mime: string | null; duration: number | null; transcript: string | null } {
  const p = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
  return {
    url: typeof p.media_url === 'string' ? p.media_url : null,
    mime: typeof p.mime === 'string' ? p.mime : null,
    duration: typeof p.duration_s === 'number' ? p.duration_s : null,
    transcript: typeof p.transcript === 'string' && p.transcript.trim() ? p.transcript : null,
  };
}
export const fmtDur = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Best container the browser can record: Chrome/Android webm-opus, Safari/iOS mp4. */
export function pickAudioMime(): string | null {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return null;
  for (const m of ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/aac']) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return '';
}

// ---------------- Recorder ----------------
export interface Recording {
  blob: Blob;
  mime: string;
  duration: number;
}
export interface RecorderCtl {
  state: 'idle' | 'starting' | 'recording';
  seconds: number;
  levels: number[];
  error: string | null;
  start: () => void;
  stop: (send: boolean) => void;
  clearError: () => void;
}

export function useVoiceRecorder(onDone: (r: Recording) => void): RecorderCtl {
  const [state, setState] = useState<RecorderCtl['state']>('idle');
  const [seconds, setSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<{ mr: MediaRecorder; stream: MediaStream; ctx: AudioContext | null; chunks: Blob[]; t0: number; send: boolean; raf: number; tick: number } | null>(null);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });

  const cleanup = () => {
    const r = rec.current;
    if (!r) return;
    cancelAnimationFrame(r.raf);
    clearInterval(r.tick);
    r.stream.getTracks().forEach((t) => t.stop());
    r.ctx?.close().catch(() => undefined);
    rec.current = null;
  };
  const stop = useCallback((send: boolean) => {
    const r = rec.current;
    if (!r) return;
    r.send = send;
    if (r.mr.state !== 'inactive') r.mr.stop();
    else cleanup();
  }, []);

  const start = useCallback(async () => {
    if (rec.current) return;
    setError(null);
    const mime = pickAudioMime();
    if (mime === null || !navigator.mediaDevices?.getUserMedia) {
      setError('Tu navegador no permite grabar audio aquí. Escribe tu mensaje o prueba con Chrome o Safari actualizados.');
      return;
    }
    setState('starting');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      setState('idle');
      const n = (e as DOMException)?.name;
      setError(
        n === 'NotAllowedError' || n === 'SecurityError'
          ? 'Para mandar notas de voz, permite el micrófono: toca el candado junto a la dirección y activa «Micrófono».'
          : n === 'NotFoundError'
            ? 'No encontramos un micrófono en este dispositivo.'
            : 'No pudimos usar el micrófono. Intenta de nuevo.',
      );
      return;
    }
    const mr = mime ? new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 32000 }) : new MediaRecorder(stream);
    let ctx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    try {
      ctx = new AudioContext();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(analyser);
    } catch {
      /* waveform is decorative */
    }
    const r = { mr, stream, ctx, chunks: [] as Blob[], t0: Date.now(), send: false, raf: 0, tick: 0 };
    rec.current = r;
    mr.ondataavailable = (e) => e.data.size && r.chunks.push(e.data);
    mr.onstop = () => {
      const duration = Math.min(MAX_RECORD_S, (Date.now() - r.t0) / 1000);
      const type = mr.mimeType || mime || 'audio/webm';
      const blob = new Blob(r.chunks, { type });
      const send = r.send;
      cleanup();
      setState('idle');
      setSeconds(0);
      setLevels([]);
      if (send && blob.size > 0 && duration >= 0.6) done.current({ blob, mime: type.split(';')[0], duration: Math.round(duration * 10) / 10 });
      else if (send) setError('La nota de voz quedó muy corta.');
    };
    mr.start(250);
    setState('recording');
    setSeconds(0);
    const buf = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
    let lastPush = 0;
    const loop = (t: number) => {
      if (analyser && buf && t - lastPush > 90) {
        lastPush = t;
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
        setLevels((l) => [...l.slice(-35), Math.min(1, peak / 64)]);
      }
      r.raf = requestAnimationFrame(loop);
    };
    r.raf = requestAnimationFrame(loop);
    r.tick = window.setInterval(() => {
      const s = (Date.now() - r.t0) / 1000;
      setSeconds(s);
      if (s >= MAX_RECORD_S) stop(true); // 3 min cap: send what we have
    }, 200);
  }, [stop]);

  useEffect(() => () => cleanup(), []);
  return { state, seconds, levels, error, start, stop, clearError: () => setError(null) };
}

export function RecordingBar({ ctl }: { ctl: RecorderCtl }) {
  return (
    <div className="pub-rec" role="group" aria-label="Grabando nota de voz">
      <button type="button" className="rc-x" onClick={() => ctl.stop(false)} aria-label="Cancelar nota de voz">
        <Icon name="trash" />
      </button>
      <span className="rc-dot" aria-hidden="true" />
      <span className="rc-t" aria-live="off">
        {fmtDur(ctl.seconds)}
      </span>
      <span className="rc-wave" aria-hidden="true">
        {Array.from({ length: 36 }, (_, i) => ctl.levels[ctl.levels.length - 36 + i] ?? 0).map((v, i) => (
          <i key={i} style={{ height: `${Math.max(8, v * 100)}%` }} />
        ))}
      </span>
      <span className="rc-max">máx. 3:00</span>
      <button type="button" className="rc-send" onClick={() => ctl.stop(true)} aria-label="Enviar nota de voz">
        <Icon name="send" />
      </button>
    </div>
  );
}

// ---------------- Images ----------------
/** Decodes any browser-readable image (HEIC on Safari included), scales to ≤ 1600 px and re-encodes as JPEG ≤ 8 MB. */
export async function prepareImage(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/') && !/\.(heic|heif|jpe?g|png|webp|gif)$/i.test(file.name)) throw new Error('Ese archivo no es una imagen.');
  if (file.size > 40 * 1024 * 1024) throw new Error('La imagen es demasiado pesada (máx. 40 MB antes de comprimir).');
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    try {
      await img.decode();
    } catch {
      throw new Error('No pudimos leer esa imagen. Prueba con otra o toma una foto.');
    }
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No pudimos procesar la imagen.');
    ctx.fillStyle = '#fff'; // transparent PNGs → white background in JPEG
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    for (const q of [0.85, 0.72, 0.6]) {
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', q));
      if (blob && blob.size <= MAX_IMAGE_BYTES) return blob;
    }
    throw new Error('La imagen sigue pesando más de 8 MB después de comprimirla.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function AttachMenu({ onPick, disabled }: { onPick: (f: File) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const cam = useRef<HTMLInputElement>(null);
  const gal = useRef<HTMLInputElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', h);
    document.addEventListener('keydown', k);
    return () => {
      document.removeEventListener('mousedown', h);
      document.removeEventListener('keydown', k);
    };
  }, [open]);
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    setOpen(false);
    if (f) onPick(f);
  };
  return (
    <div className="pub-attach" ref={ref}>
      <button type="button" className="pa-btn" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label="Adjuntar imagen" disabled={disabled}>
        <Icon name="clip" />
      </button>
      {open ? (
        <div className="pa-menu" role="menu">
          <button type="button" role="menuitem" onClick={() => cam.current?.click()}>
            <Icon name="image" size="sm" />
            Tomar foto
          </button>
          <button type="button" role="menuitem" onClick={() => gal.current?.click()}>
            <Icon name="grid" size="sm" />
            Elegir de la galería
          </button>
        </div>
      ) : null}
      <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={pick} data-testid="pub-camera" />
      <input ref={gal} type="file" accept="image/*" hidden onChange={pick} data-testid="pub-gallery" />
    </div>
  );
}

export function ImagePreviewSheet({ url, busy, onSend, onCancel }: { url: string; busy: boolean; onSend: (caption: string) => void; onCancel: () => void }) {
  const [cap, setCap] = useState('');
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onCancel();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onCancel]);
  return (
    <div className="pub-sheet-wrap" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <form
        className="pub-sheet pub-imgprev"
        role="dialog"
        aria-modal="true"
        aria-label="Enviar imagen"
        onSubmit={(e) => {
          e.preventDefault();
          onSend(cap.trim());
        }}
      >
        <div className="grab" aria-hidden="true" />
        <div className="hd">
          <h2>Enviar imagen</h2>
          <button type="button" className="x" onClick={onCancel} aria-label="Cancelar">
            <Icon name="x" />
          </button>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element -- local blob preview */}
        <img src={url} alt="Vista previa de la imagen" />
        <input className="cap" value={cap} onChange={(e) => setCap(e.target.value)} placeholder="Agrega un comentario (opcional)" aria-label="Comentario de la imagen" maxLength={1000} autoFocus />
        <div className="ft">
          <button type="submit" className="pay" disabled={busy}>
            <Icon name="send" size="sm" />
            Enviar
          </button>
          <button type="button" className="more" onClick={onCancel}>
            Cancelar
          </button>
        </div>
      </form>
    </div>
  );
}

// ---------------- Bubbles ----------------
export function AudioBubble({ url, duration, transcript, mine }: { url: string | null; duration: number | null; transcript: string | null; mine: boolean }) {
  const a = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [dur, setDur] = useState<number | null>(duration);
  const total = dur && Number.isFinite(dur) ? dur : duration ?? 0;
  return (
    <div className={`pub-audio ${mine ? 'mine' : ''}`}>
      <div className="row1">
        <button
          type="button"
          className="pl"
          disabled={!url}
          aria-label={playing ? 'Pausar nota de voz' : 'Reproducir nota de voz'}
          onClick={() => {
            const el = a.current;
            if (!el) return;
            if (el.paused) el.play().catch(() => undefined);
            else el.pause();
          }}
        >
          <Icon name={playing ? 'pause' : 'play'} />
        </button>
        <span
          className="bar"
          role="progressbar"
          aria-label="Avance"
          aria-valuemin={0}
          aria-valuemax={Math.round(total)}
          aria-valuenow={Math.round(pos)}
          onClick={(e) => {
            const el = a.current;
            if (!el || !total) return;
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            el.currentTime = ((e.clientX - r.left) / r.width) * total;
          }}
        >
          <i style={{ width: `${total ? Math.min(100, (pos / total) * 100) : 0}%` }} />
        </span>
        <span className="tm">{fmtDur(playing || pos ? pos : total)}</span>
        {url ? (
          <audio
            ref={a}
            src={url}
            preload="metadata"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => {
              setPlaying(false);
              setPos(0);
            }}
            onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
            onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setDur(e.currentTarget.duration)}
          />
        ) : null}
      </div>
      {transcript ? (
        <details className="tr">
          <summary>Ver transcripción</summary>
          <p>{transcript}</p>
        </details>
      ) : null}
    </div>
  );
}

export function ImageBubble({ url, alt, onOpen }: { url: string | null; alt: string; onOpen: () => void }) {
  if (!url)
    return (
      <div className="pub-imgb ph">
        <Icon name="image" size="lg" />
      </div>
    );
  return (
    <button type="button" className="pub-imgb" onClick={onOpen} aria-label="Ver imagen ampliada">
      {/* eslint-disable-next-line @next/next/no-img-element -- signed / local URL */}
      <img src={url} alt={alt} loading="lazy" />
    </button>
  );
}

export function Lightbox({ url, alt, onClose }: { url: string; alt: string; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="pub-lightbox" role="dialog" aria-modal="true" aria-label="Imagen ampliada" onClick={onClose}>
      {/* eslint-disable-next-line @next/next/no-img-element -- signed / local URL */}
      <img src={url} alt={alt} />
      <button type="button" className="x" onClick={onClose} aria-label="Cerrar imagen" autoFocus>
        <Icon name="x" />
      </button>
    </div>
  );
}
