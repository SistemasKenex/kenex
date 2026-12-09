'use client';

// Asistente de análisis para administradores (0465; Gabriel, 7-dic): botón flotante abajo a la derecha que abre un
// panel al 40 % del ancho (pantalla completa en el teléfono). Opus 5.5 sobre Managed Agents, con la base, Odoo y
// Cashea en vivo, en solo lectura. Cada admin ve solo sus conversaciones (la función lo valida).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { Markdown } from '@/lib/markdown';
import { useSession } from '@/lib/session';
import {
  archivo as bajarArchivo,
  enviarTurno,
  ETIQUETA_HERRAMIENTA,
  historial,
  interrumpir,
  prepararImagen,
  sesiones as listarSesiones,
  tamanoLegible,
  type ArchivoAsistente,
  type EventoAsistente,
  type ImagenAsistente,
  type SesionAsistente,
} from '@/lib/asistente';

interface Turno {
  rol: 'usuario' | 'asistente';
  texto: string;
  archivos: ArchivoAsistente[];
  imagenes?: string[];
  enCurso?: boolean;
  error?: boolean;
}

const SUGERENCIAS = [
  '¿Qué conversaciones tengo que ver ya y quién no ha respondido?',
  '¿Qué piden más los clientes que esperan asesor? Clasifícalos.',
  'Lista para logística: pedidos atrasados con su estado en Odoo y Cashea',
  '¿Cuánto gastó Nova hoy y por qué pasó conversaciones a asesor?',
];

const claveSesion = (userId: string) => `kenex.asistente.sesion.${userId}`;
const leerLS = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const guardarLS = (k: string, v: string | null) => {
  try {
    if (v) localStorage.setItem(k, v);
    else localStorage.removeItem(k);
  } catch {
    /* navegación privada */
  }
};

export function Asistente() {
  const s = useSession();
  // 0518: admins (configuración) and the Almacén role; the server decides with asistente_puede()
  const almacen = s.status === 'ready' && s.can('almacen', 'edit') && !s.can('conversaciones', 'view');
  if (s.status !== 'ready' || !(s.can('configuracion', 'edit') || almacen) || !s.userId) return null;
  return <Widget userId={s.userId} />;
}

function Widget({ userId }: { userId: string }) {
  const [abierto, setAbierto] = useState(false);
  const [texto, setTexto] = useState('');
  const [turnos, setTurnos] = useState<Turno[]>([]);
  const [ocupado, setOcupado] = useState(false);
  const [herramienta, setHerramienta] = useState<string | null>(null);
  const [pasos, setPasos] = useState(0);
  const [cargando, setCargando] = useState(false);
  const [lista, setLista] = useState<SesionAsistente[] | null>(null);
  const [verLista, setVerLista] = useState(false);
  const sesionRef = useRef<string | null>(null);
  const [sesion, setSesion] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const ocupadoRef = useRef(false);
  const cargadaRef = useRef<string | null>(null);
  const finRef = useRef<HTMLDivElement>(null);
  const entradaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [imgs, setImgs] = useState<ImagenAsistente[]>([]);
  const [arrastrando, setArrastrando] = useState(false);
  const [avisoImg, setAvisoImg] = useState('');

  // Ctrl+V of a screenshot, the clip button and drag & drop all land here (máx. 4 por mensaje)
  const agregarImagenes = async (files: Blob[]) => {
    const solo = files.filter((f) => f.type.startsWith('image/'));
    if (!solo.length) return;
    setAvisoImg('');
    const libres = 4 - imgs.length;
    if (libres <= 0) return setAvisoImg('Máximo 4 imágenes por mensaje.');
    const out: ImagenAsistente[] = [];
    for (const f of solo.slice(0, libres)) {
      try {
        out.push(await prepararImagen(f));
      } catch (e) {
        setAvisoImg(e instanceof Error ? e.message : 'No se pudo leer la imagen.');
      }
    }
    if (solo.length > libres) setAvisoImg('Máximo 4 imágenes por mensaje.');
    setImgs((x) => [...x, ...out].slice(0, 4));
    entradaRef.current?.focus();
  };

  useEffect(() => {
    const id = leerLS(claveSesion(userId));
    sesionRef.current = id;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restore the stored session id
    setSesion(id);
    return () => abortRef.current?.abort();
  }, [userId]);

  const cambiarSesion = useCallback(
    (id: string | null) => {
      sesionRef.current = id;
      setSesion(id);
      guardarLS(claveSesion(userId), id);
    },
    [userId],
  );

  const cargar = useCallback(
    async (id: string) => {
      if (cargadaRef.current === id) return;
      cargadaRef.current = id;
      setCargando(true);
      try {
        const h = await historial(id);
        if (sesionRef.current !== id) return;
        const t: Turno[] = h.turnos.map((x) => ({ rol: x.rol, texto: x.texto, archivos: [] }));
        const ultimo = [...t].reverse().find((x) => x.rol === 'asistente');
        if (ultimo) ultimo.archivos = h.archivos;
        setTurnos(t);
      } catch {
        cambiarSesion(null);
        setTurnos([]);
      } finally {
        setCargando(false);
      }
    },
    [cambiarSesion],
  );

  useEffect(() => {
    if (!abierto) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load the stored conversation when opening
    if (sesion && turnos.length === 0) void cargar(sesion);
    setTimeout(() => entradaRef.current?.focus(), 120);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abierto]);

  useEffect(() => {
    finRef.current?.scrollIntoView({ block: 'end' });
  }, [turnos, herramienta]);

  useEffect(() => {
    if (!abierto) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !texto) setAbierto(false);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [abierto, texto]);

  const enviar = async (t = texto) => {
    const limpio = t.trim();
    const adjuntas = imgs;
    if ((!limpio && !adjuntas.length) || ocupadoRef.current) return;
    ocupadoRef.current = true;
    setOcupado(true);
    setHerramienta(null);
    setPasos(0);
    setTexto('');
    setImgs([]);
    setAvisoImg('');
    setVerLista(false);
    setTurnos((x) => [
      ...x,
      { rol: 'usuario', texto: limpio, archivos: [], imagenes: adjuntas.map((i) => i.vista) },
      { rol: 'asistente', texto: '', archivos: [], enCurso: true },
    ]);
    const orden: string[] = [];
    const textos = new Map<string, string>();
    const archivos: ArchivoAsistente[] = [];
    let error = false;
    let sigue = false;
    let cerrado = false; // llegó «fin» o «error»: el turno terminó de verdad
    const actualizar = (extra?: Partial<Turno>) => {
      const unido = orden.map((id) => textos.get(id) ?? '').filter(Boolean).join('\n\n');
      setTurnos((x) => {
        const c = [...x];
        c[c.length - 1] = { ...c[c.length - 1], texto: unido, archivos: [...archivos], error, ...extra };
        return c;
      });
    };
    const onEvento = (e: EventoAsistente) => {
      switch (e.t) {
        case 'sesion':
          cargadaRef.current = e.id;
          cambiarSesion(e.id);
          break;
        case 'delta':
          if (!textos.has(e.id)) {
            orden.push(e.id);
            textos.set(e.id, '');
          }
          textos.set(e.id, (textos.get(e.id) ?? '') + e.texto);
          actualizar();
          break;
        case 'mensaje':
          if (!textos.has(e.id)) orden.push(e.id);
          textos.set(e.id, e.texto);
          actualizar();
          break;
        case 'herramienta':
          setHerramienta(e.nombre);
          setPasos((n) => n + 1);
          break;
        case 'sigue':
          sigue = true;
          break;
        case 'fin':
          cerrado = true;
          break;
        case 'archivo':
          if (archivos.some((a) => a.id === e.id)) break;
          archivos.push({ id: e.id, nombre: e.nombre, tipo: e.tipo, tamano: e.tamano });
          actualizar();
          break;
        case 'error':
          cerrado = true;
          error = true;
          if (!textos.has('error')) orden.push('error');
          textos.set('error', e.mensaje);
          actualizar();
          break;
      }
    };
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let abortado = false;
    try {
      await enviarTurno({ texto: limpio, sesion: sesionRef.current, imagenes: adjuntas, onEvento, signal: ctrl.signal });
      // Turnos largos: la función corta cada ~2 min y avisa «sigue». Si la conexión se cayó sin «fin» (corte de la
      // plataforma, red), también se vuelve: el agente sigue trabajando en Anthropic.
      for (let tramo = 0; (sigue || !cerrado) && sesionRef.current && tramo < 20; tramo++) {
        if (!sigue) await new Promise((r) => setTimeout(r, 1500));
        sigue = false;
        await enviarTurno({ texto: '', sesion: sesionRef.current, seguir: true, onEvento, signal: ctrl.signal });
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') abortado = true;
      else {
        error = true;
        orden.push('error');
        textos.set('error', err instanceof Error ? err.message : 'No se pudo consultar al asistente.');
      }
    } finally {
      abortRef.current = null;
      ocupadoRef.current = false;
      setOcupado(false);
      setHerramienta(null);
    }
    let final = orden.map((id) => textos.get(id) ?? '').filter(Boolean).join('\n\n');
    if (!final && !abortado && sesionRef.current) {
      // Último recurso: lo que la conversación tenga guardado para este mensaje
      try {
        const h = await historial(sesionRef.current);
        const i = h.turnos.findLastIndex((x) => x.rol === 'usuario');
        const r = i >= 0 && h.turnos[i].texto.includes(limpio) ? h.turnos[i + 1] : undefined;
        if (r?.rol === 'asistente') final = r.texto;
      } catch {
        /* sin historial: queda el aviso */
      }
    }
    actualizar({
      enCurso: false,
      texto: final || (abortado ? 'Detenido.' : 'El asistente sigue sin responder. Abre esta conversación desde la lista en un minuto para ver el resultado.'),
    });
  };

  const detener = () => {
    if (sesionRef.current) void interrumpir(sesionRef.current);
    abortRef.current?.abort();
  };

  const nueva = () => {
    if (ocupadoRef.current) detener();
    cargadaRef.current = null;
    cambiarSesion(null);
    setTurnos([]);
    setVerLista(false);
  };

  const abrirLista = async () => {
    if (verLista) return setVerLista(false);
    setVerLista(true);
    setLista(null);
    setLista(await listarSesiones().catch(() => []));
  };

  const elegir = (id: string) => {
    if (ocupadoRef.current) detener();
    cargadaRef.current = null;
    cambiarSesion(id);
    setTurnos([]);
    setVerLista(false);
    void cargar(id);
  };

  return (
    <>
      {!abierto ? (
        <button type="button" className="asis-fab" onClick={() => setAbierto(true)} aria-label="Abrir el asistente" title="Asistente de análisis" data-testid="asistente-fab">
          <Icon name="spark" />
          {ocupado ? <span className="asis-dot" /> : null}
        </button>
      ) : null}
      {abierto ? (
        <>
          <div className="asis-scrim" onClick={() => setAbierto(false)} aria-hidden="true" />
          <section
            className={`asis-panel ${arrastrando ? 'drop' : ''}`}
            role="dialog"
            aria-label="Asistente de análisis"
            data-testid="asistente-panel"
            onDragOver={(e) => {
              if (![...e.dataTransfer.types].includes('Files')) return;
              e.preventDefault();
              setArrastrando(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setArrastrando(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setArrastrando(false);
              void agregarImagenes([...e.dataTransfer.files]);
            }}
          >
            {arrastrando ? <div className="asis-drop">Suelta la imagen para enviarla al asistente</div> : null}
            <header className="asis-h">
              <span className="asis-logo"><Icon name="spark" size="sm" /></span>
              <div className="asis-ttl">
                <b>Asistente</b>
                <small>Base, Odoo y Cashea en vivo · solo lectura</small>
              </div>
              <button type="button" className="btn ghost sm" onClick={abrirLista} aria-expanded={verLista} title="Mis conversaciones">
                <Icon name="history" size="sm" />
                <span className="asis-lbl">Anteriores</span>
              </button>
              <button type="button" className="btn ghost sm" onClick={nueva} disabled={!turnos.length && !sesion} title="Nueva conversación">
                <Icon name="plus" size="sm" />
                <span className="asis-lbl">Nueva</span>
              </button>
              <button type="button" className="btn ghost sm icon" onClick={() => setAbierto(false)} aria-label="Cerrar">
                <Icon name="x" size="sm" />
              </button>
            </header>

            <div className="asis-body">
              {verLista ? (
                <div className="asis-lista">
                  {lista === null ? (
                    <p className="faint">Cargando…</p>
                  ) : lista.length === 0 ? (
                    <p className="faint">Todavía no tienes conversaciones.</p>
                  ) : (
                    lista.map((x) => (
                      <button key={x.session_id} type="button" className={`asis-item ${x.session_id === sesion ? 'on' : ''}`} onClick={() => elegir(x.session_id)}>
                        <span>{x.titulo || 'Conversación'}</span>
                        <small>{new Date(x.ultimo_uso).toLocaleString('es-VE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</small>
                      </button>
                    ))
                  )}
                </div>
              ) : cargando && !turnos.length ? (
                <p className="faint asis-centro">Cargando la conversación…</p>
              ) : !turnos.length ? (
                <div className="asis-vacio">
                  <Icon name="spark" size="lg" />
                  <b>¿Qué quieres revisar?</b>
                  <p className="faint">Leo todas las conversaciones y consulto Odoo y Cashea en vivo. Solo consulto: no cambio nada.</p>
                  {SUGERENCIAS.map((t) => (
                    <button key={t} type="button" className="asis-sug" onClick={() => void enviar(t)}>
                      {t}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="asis-msgs">
                  {turnos.map((t, i) => (
                    <Mensaje key={i} turno={t} sesion={sesion} herramienta={t.enCurso ? herramienta : null} pasos={t.enCurso ? pasos : 0} />
                  ))}
                  <div ref={finRef} />
                </div>
              )}
            </div>

            {imgs.length || avisoImg ? (
              <div className="asis-imgs">
                {imgs.map((im, i) => (
                  <span key={i} className="asis-thumb">
                    {/* eslint-disable-next-line @next/next/no-img-element -- local data URL preview */}
                    <img src={im.vista} alt={`Imagen ${i + 1}`} />
                    <button type="button" onClick={() => setImgs((x) => x.filter((_, j) => j !== i))} aria-label="Quitar imagen">
                      <Icon name="x" size="xs" />
                    </button>
                  </span>
                ))}
                {avisoImg ? <small className="asis-aviso">{avisoImg}</small> : null}
              </div>
            ) : null}
            <div className="asis-in">
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                multiple
                hidden
                onChange={(e) => {
                  void agregarImagenes([...(e.target.files ?? [])]);
                  e.target.value = '';
                }}
              />
              <button type="button" className="btn ghost sm icon" onClick={() => fileRef.current?.click()} aria-label="Adjuntar imagen" title="Adjuntar imagen (también puedes pegarla con Ctrl+V o arrastrarla)" disabled={ocupado}>
                <Icon name="clip" size="sm" />
              </button>
              <textarea
                ref={entradaRef}
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
                onPaste={(e) => {
                  const files = [...e.clipboardData.items].filter((it) => it.kind === 'file' && it.type.startsWith('image/')).map((it) => it.getAsFile()).filter((f): f is File => !!f);
                  if (!files.length) return;
                  e.preventDefault();
                  void agregarImagenes(files);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void enviar();
                  }
                }}
                rows={1}
                placeholder="Pregunta, o pega una captura con Ctrl+V…"
                aria-label="Mensaje para el asistente"
              />
              {ocupado ? (
                <button type="button" className="btn sm" onClick={detener} aria-label="Detener" title="Detener">
                  <Icon name="pause" size="sm" />
                </button>
              ) : (
                <button type="button" className="btn pri sm" onClick={() => void enviar()} disabled={!texto.trim() && !imgs.length} aria-label="Enviar">
                  <Icon name="send" size="sm" />
                </button>
              )}
            </div>
          </section>
        </>
      ) : null}
    </>
  );
}

function Mensaje({ turno, sesion, herramienta, pasos }: { turno: Turno; sesion: string | null; herramienta: string | null; pasos: number }) {
  if (turno.rol === 'usuario')
    return (
      <div className="asis-yo">
        {turno.imagenes?.length ? (
          <span className="asis-yo-imgs">
            {turno.imagenes.map((src, i) => (
              // eslint-disable-next-line @next/next/no-img-element -- local data URL preview
              <img key={i} src={src} alt={`Imagen ${i + 1}`} />
            ))}
          </span>
        ) : null}
        {turno.texto}
      </div>
    );
  return (
    <div className={`asis-el ${turno.error ? 'err' : ''}`}>
      {turno.texto ? <Markdown source={turno.texto} /> : null}
      {turno.enCurso ? (
        <p className="asis-trab">
          <span className="asis-spin" />
          {herramienta ? `${ETIQUETA_HERRAMIENTA[herramienta] ?? 'Trabajando'}…` : turno.texto ? 'Escribiendo…' : 'Pensando…'}
          {pasos > 5 ? <small> · {pasos} consultas</small> : null}
        </p>
      ) : null}
      {sesion && turno.archivos.length ? (
        <div className="asis-files">
          {turno.archivos.map((f) =>
            ES_IMAGEN.test(f.tipo) ? (
              <ArchivoImagen key={f.id} archivo={f} sesion={sesion} />
            ) : (
              <ArchivoChip key={f.id} archivo={f} sesion={sesion} />
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}

/** Gráficos (PNG/JPG/WebP/GIF): se muestran en el chat; el chip de abajo los descarga. SVG va solo como archivo. */
const ES_IMAGEN = /^image\/(png|jpeg|webp|gif)$/;

function ArchivoImagen({ archivo, sesion }: { archivo: ArchivoAsistente; sesion: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [fallo, setFallo] = useState(false);
  useEffect(() => {
    let vivo = true;
    let u: string | null = null;
    bajarArchivo(sesion, archivo.id).then(
      (b) => {
        if (!vivo) return;
        u = URL.createObjectURL(b);
        setUrl(u);
      },
      () => vivo && setFallo(true),
    );
    return () => {
      vivo = false;
      if (u) URL.revokeObjectURL(u);
    };
  }, [sesion, archivo.id]);
  return (
    <figure className="asis-graf">
      {url ? (
        <a href={url} target="_blank" rel="noopener noreferrer" title="Ver en grande">
          {/* eslint-disable-next-line @next/next/no-img-element -- blob URL of a chart the assistant made */}
          <img src={url} alt={archivo.nombre} />
        </a>
      ) : (
        <div className="asis-graf-c">{fallo ? 'No se pudo cargar el gráfico. Descárgalo abajo.' : 'Cargando gráfico…'}</div>
      )}
      <ArchivoChip archivo={archivo} sesion={sesion} />
    </figure>
  );
}

function ArchivoChip({ archivo, sesion }: { archivo: ArchivoAsistente; sesion: string }) {
  const [bajando, setBajando] = useState(false);
  const [error, setError] = useState(false);
  return (
    <button
      type="button"
      className={`asis-file ${error ? 'err' : ''}`}
      onClick={async () => {
        setBajando(true);
        setError(false);
        try {
          const blob = await bajarArchivo(sesion, archivo.id);
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = archivo.nombre;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 30_000);
        } catch {
          setError(true);
        } finally {
          setBajando(false);
        }
      }}
    >
      <Icon name="file" size="sm" />
      <span>
        <b>{archivo.nombre}</b>
        <small>{error ? 'No se pudo descargar. Toca para reintentar' : bajando ? 'Descargando…' : tamanoLegible(archivo.tamano)}</small>
      </span>
      <Icon name="download" size="sm" />
    </button>
  );
}
