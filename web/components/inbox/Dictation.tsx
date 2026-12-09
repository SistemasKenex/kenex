'use client';
// Dictado por voz en el compositor (Gabriel, 7-dic): el asesor habla y el texto aparece en vivo en el mensaje; al
// cliente solo se le envía el texto (el audio no se guarda ni se manda). El micrófono va por WebSocket directo a
// AssemblyAI Real-time STT (español) con un token temporal de la Edge Function `stt-token`; la clave no llega al
// navegador. La sesión se cobra mientras está abierta: se cierra con «Terminate» al parar, al cambiar de chat y a los
// 4 min 50 s (el token la corta a los 5 min).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { useToast } from '../ui';
import { supabase } from '@/lib/supabase/client';
import { errMsg } from '@/lib/format';

const MAX_MS = 290_000;

// AudioWorklet: mono Float32 at the context rate → 16 kHz PCM s16le chunks of 100 ms (simple decimation with averaging).
const WORKLET = `
class Pcm16k extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.acc = 0; this.sum = 0; this.n = 0; this.buf = new Int16Array(1600); this.len = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.n++; this.acc += 1;
      if (this.acc >= this.ratio) {
        this.acc -= this.ratio;
        const v = Math.max(-1, Math.min(1, this.sum / this.n));
        this.sum = 0; this.n = 0;
        this.buf[this.len++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        if (this.len === this.buf.length) { this.port.postMessage(this.buf.buffer, [this.buf.buffer]); this.buf = new Int16Array(1600); this.len = 0; }
      }
    }
    return true;
  }
}
registerProcessor('pcm16k', Pcm16k);
`;

interface TokenResp {
  token: string;
  url: string;
  params: Record<string, string>;
  error?: string;
}

interface Live {
  ws: WebSocket;
  ctx: AudioContext;
  stream: MediaStream;
  node: AudioWorkletNode;
  timer: number;
}

export function DictationButton({
  text,
  setText,
  disabled,
  onActiveChange,
}: {
  text: string;
  setText: (t: string) => void;
  disabled?: boolean;
  onActiveChange?: (active: boolean) => void;
}) {
  const toast = useToast();
  const [state, setState] = useState<'idle' | 'starting' | 'live' | 'stopping'>('idle');
  const [secs, setSecs] = useState(0);
  const live = useRef<Live | null>(null);
  const textRef = useRef(text);
  useEffect(() => {
    textRef.current = text;
  }, [text]);

  const setActive = useCallback(
    (st: 'idle' | 'starting' | 'live' | 'stopping') => {
      setState(st);
      onActiveChange?.(st !== 'idle');
    },
    [onActiveChange],
  );

  // releases the microphone and audio graph; the socket is closed by whoever sent Terminate
  const releaseAudio = (l: Live) => {
    window.clearInterval(l.timer);
    try {
      l.node.port.onmessage = null;
      l.node.disconnect();
    } catch {
      /* already gone */
    }
    l.stream.getTracks().forEach((t) => t.stop());
    void l.ctx.close().catch(() => undefined);
  };

  const stop = useCallback(() => {
    const l = live.current;
    if (!l) return;
    live.current = null;
    setActive('stopping');
    releaseAudio(l);
    const { ws } = l;
    if (ws.readyState === WebSocket.OPEN) {
      // keep reading until «Termination»: the server first flushes the last formatted turn
      ws.send(JSON.stringify({ type: 'Terminate' }));
      const kill = window.setTimeout(() => ws.close(), 4000);
      ws.addEventListener('close', () => {
        window.clearTimeout(kill);
        setActive('idle');
      });
    } else {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      setActive('idle');
    }
  }, [setActive]);

  // leaving the chat (unmount) ends the paid session right away
  useEffect(
    () => () => {
      const l = live.current;
      if (!l) return;
      live.current = null;
      releaseAudio(l);
      if (l.ws.readyState === WebSocket.OPEN) l.ws.send(JSON.stringify({ type: 'Terminate' }));
      window.setTimeout(() => l.ws.close(), 1500);
    },
    [],
  );

  const start = async () => {
    if (state !== 'idle') return;
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') {
      toast('Este navegador no permite dictar. Usa Chrome, Edge o Safari actualizados.', 'err');
      return;
    }
    setActive('starting');
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const { data, error } = await supabase().functions.invoke('stt-token', { body: {} });
      const tk = data as TokenResp | null;
      if (error || !tk?.token) throw new Error(tk?.error || 'No se pudo iniciar el dictado. Intenta de nuevo.');

      ctx = new AudioContext();
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const src = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'pcm16k');
      src.connect(node);

      const ws = new WebSocket(`${tk.url}?${new URLSearchParams({ ...tk.params, token: tk.token })}`);
      ws.binaryType = 'arraybuffer';
      const base = textRef.current.replace(/\s+$/, '');
      const prefix = base ? base + ' ' : '';
      const turns = new Map<number, string>();
      const render = () => {
        const said = [...turns.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t.trim()).filter(Boolean).join(' ');
        setText(prefix + said);
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        let m: { type?: string; turn_order?: number; transcript?: string; error?: string };
        try {
          m = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (m.type === 'Turn' && typeof m.turn_order === 'number') {
          // each Turn supersedes the previous one of the same turn_order (render the latest, do not append)
          turns.set(m.turn_order, m.transcript ?? '');
          render();
        } else if (m.type === 'Termination') {
          ws.close();
        } else if (m.type === 'Error') {
          toast(`Dictado: ${m.error ?? 'error del servicio'}`, 'err');
        }
      };
      ws.onclose = (ev) => {
        if (live.current?.ws === ws) {
          // closed by the server while still recording
          const l = live.current;
          live.current = null;
          releaseAudio(l);
          setActive('idle');
          if (ev.code !== 1000 && ev.code !== 1005) toast(`El dictado se cortó${ev.reason ? `: ${ev.reason}` : ''}.`, 'err');
        }
      };
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error('No se pudo conectar con el servicio de dictado.'));
      });
      node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(e.data);
      };
      const t0 = Date.now();
      setSecs(0);
      const timer = window.setInterval(() => {
        const s = Math.floor((Date.now() - t0) / 1000);
        setSecs(s);
        if (Date.now() - t0 > MAX_MS) {
          toast('El dictado se detuvo a los 5 minutos: revisa el texto y sigue si hace falta.');
          stop();
        }
      }, 500);
      live.current = { ws, ctx, stream, node, timer };
      setActive('live');
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close().catch(() => undefined);
      setActive('idle');
      const msg = e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError')
        ? 'Permite el uso del micrófono en el navegador para dictar.'
        : e instanceof DOMException && e.name === 'NotFoundError'
          ? 'No se encontró un micrófono.'
          : errMsg(e);
      toast(msg, 'err');
    }
  };

  const on = state === 'live' || state === 'starting';
  return (
    <>
      <button
        type="button"
        className={`iconbtn dict ${on ? 'on' : ''}`}
        onClick={() => (on ? stop() : start())}
        disabled={disabled || state === 'stopping' || state === 'starting'}
        aria-pressed={on}
        aria-label={on ? 'Detener dictado' : 'Dictar por voz'}
        title={on ? 'Detener dictado' : 'Dictar por voz: habla y el texto aparece en el mensaje (al cliente solo le llega el texto)'}
        data-testid="dictation"
      >
        <Icon name={on ? 'pause' : 'mic'} size="sm" />
      </button>
      {state !== 'idle' ? (
        <span className="dict-st" role="status" aria-live="polite">
          <i className={state === 'live' ? 'rec' : ''} />
          {state === 'starting' ? 'Conectando…' : state === 'stopping' ? 'Terminando…' : `Escuchando ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`}
        </span>
      ) : null}
    </>
  );
}
