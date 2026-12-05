'use client';
import { useState } from 'react';
import { Icon } from '../Icon';
import { ErrorState, Loading } from '../ui';
import { useSession } from '@/lib/session';
import { kbSearch } from '@/lib/data/kb';
import { Markdown } from '@/lib/markdown';
import { errMsg, fmt } from '@/lib/format';
import { VERTICAL_SHORT } from '@/lib/labels';
import { VERTICALS, type KbSearchRow, type Vertical } from '@/lib/types';

const EXAMPLES = ['¿Cuánto dura la garantía?', '¿Puedo pagar con Cashea?', 'mi reloj no enciende', '¿Dónde están las tiendas?'];

/** "¿Qué encontraría el agente?": runs the same RPC the agent uses (kb_search) with the selected country and brand. */
export function KbProbe({ onClose, onOpen }: { onClose: () => void; onOpen: (docId: string, sectionId: string) => void }) {
  const s = useSession();
  const [q, setQ] = useState('');
  const [vertical, setVertical] = useState<Vertical | ''>('');
  const [brand, setBrand] = useState<string>(s.brand === 'all' ? 'cubitt' : s.brand);
  const [rows, setRows] = useState<KbSearchRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const run = async (text = q) => {
    if (!text.trim()) return;
    setQ(text);
    setBusy(true);
    setError(null);
    try {
      setRows(await kbSearch(s.country, brand, text.trim(), vertical || null, 6));
    } catch (e) {
      setError(errMsg(e));
      setRows(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ padding: '16px 20px 0' }}>
      <section className="card probe" aria-label="Probar la base de conocimiento">
        <div className="card-h">
          <h3 style={{ flex: 1 }}>
            <Icon name="search" size="sm" /> ¿Qué encontraría el agente?
          </h3>
          <button className="iconbtn" onClick={onClose} aria-label="Cerrar probador">
            <Icon name="x" />
          </button>
        </div>
        <div style={{ padding: '0 16px 14px' }}>
          <form
            className="row"
            style={{ gap: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              run();
            }}
          >
            <input className="inp" style={{ flex: 1 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Escribe la pregunta tal como la haría un cliente…" aria-label="Pregunta" autoFocus />
            <select className="sel" style={{ width: 120 }} value={brand} onChange={(e) => setBrand(e.target.value)} aria-label="Marca">
              <option value="cubitt">Cubitt</option>
              <option value="casio">Casio</option>
            </select>
            <select className="sel" style={{ width: 150 }} value={vertical} onChange={(e) => setVertical(e.target.value as Vertical | '')} aria-label="Vertical">
              <option value="">Cualquier vertical</option>
              {VERTICALS.map((v) => (
                <option key={v} value={v}>
                  {VERTICAL_SHORT[v]}
                </option>
              ))}
            </select>
            <button className="btn pri" disabled={busy || !q.trim()}>
              Buscar
            </button>
          </form>
          <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
            {EXAMPLES.map((e) => (
              <button key={e} type="button" className="chip" onClick={() => run(e)}>
                {e}
              </button>
            ))}
          </div>
          <p className="faint" style={{ fontSize: 12, margin: '8px 0 0' }}>
            Misma búsqueda que usa el agente (país {s.country}): solo secciones publicadas de documentos publicados, sin tildes, cualquier palabra cuenta. Si lo que esperas no aparece,
            agrega etiquetas o reescribe el título de la sección.
          </p>
          {busy ? <Loading inline label="Buscando…" /> : null}
          {error ? <ErrorState compact error={`No se pudo buscar: ${error}`} /> : null}
          {rows && !rows.length && !busy ? (
            <div className="res-it">
              <b>El agente no encontraría nada.</b> Respondería que no tiene la información y, según las reglas, pasaría a un humano.
            </div>
          ) : null}
          {(rows ?? []).map((r, i) => (
            <div key={r.id} className="res-it">
              <div className="between">
                <span>
                  <b>
                    {i + 1}. {r.heading || 'Sin título'}
                  </b>{' '}
                  <span className="faint">· {r.document_title}</span>
                </span>
                <span className="row" style={{ gap: 6 }}>
                  {r.audience === 'interno' ? <span className="pill info">Interno · no se cita</span> : null}
                  <span className="rk">rank {fmt(r.rank, 3)}</span>
                </span>
              </div>
              {(r.tags ?? []).length ? (
                <div className="row wrap" style={{ gap: 4, marginTop: 4 }}>
                  {(r.tags ?? []).map((t) => (
                    <span key={t} className="tag">
                      {t}
                    </span>
                  ))}
                </div>
              ) : null}
              {open === r.id ? (
                <div style={{ marginTop: 8 }}>
                  <Markdown source={r.body_md ?? ''} />
                </div>
              ) : (
                <p className="faint" style={{ fontSize: 12.5, margin: '6px 0 0' }}>
                  {(r.body_md ?? '').replace(/[#*_`>|]/g, '').slice(0, 220)}
                  {(r.body_md ?? '').length > 220 ? '…' : ''}
                </p>
              )}
              <div className="row" style={{ gap: 6, marginTop: 6 }}>
                <button className="btn xs ghost" onClick={() => setOpen(open === r.id ? null : r.id)}>
                  {open === r.id ? 'Ocultar' : 'Ver completo'}
                </button>
                <button className="btn xs" onClick={() => onOpen(r.document_id, r.id)}>
                  <Icon name="edit" size="xs" />
                  Abrir y editar
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
