'use client';
// Plantilla aprobada desde el Inbox cuando la ventana de 24 h está cerrada (permiso «plantillas.send», 0487).
import { useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { Modal, useToast } from '../ui';
import { WaPreview } from '../admin/PlantillasView';
import { useAsync } from '@/lib/hooks';
import { CATEGORY_LABEL, fetchTemplates, placeholders, renderTpl, sendTemplateInConversation } from '@/lib/data/campaigns';
import { errMsg, norm } from '@/lib/format';
import type { ConversationListItem } from '@/lib/types';

export function SendTemplateModal({ conv, onClose, onSent }: { conv: ConversationListItem; onClose: () => void; onSent: () => void }) {
  const toast = useToast();
  const list = useAsync(() => fetchTemplates(conv.country), [conv.country], []);
  const [q, setQ] = useState('');
  const [id, setId] = useState('');
  const [vars, setVars] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const first = (conv.contact?.name ?? '').trim().split(/\s+/)[0] ?? '';
  const tpls = useMemo(
    () =>
      (list.data ?? [])
        .filter((t) => t.status === 'approved' && t.brand === conv.brand && (!q || norm(`${t.name} ${t.body_text}`).includes(norm(q))))
        .sort((a, b) => (a.category === b.category ? a.name.localeCompare(b.name) : a.category === 'utility' ? -1 : 1)),
    [list.data, conv.brand, q],
  );
  const t = tpls.find((x) => x.id === id) ?? null;
  const keys = t ? placeholders(t.body_text) : [];
  const ok = !!t && keys.every((k) => (vars[k] ?? '').trim());

  const send = async () => {
    if (!t) return;
    setBusy(true);
    try {
      await sendTemplateInConversation(conv.id, t.id, vars);
      toast('Plantilla enviada');
      onSent();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Enviar plantilla de WhatsApp" onClose={onClose} width={820}>
      <div className="tpl-grid">
        <div>
          <input className="inp" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar plantilla…" aria-label="Buscar plantilla" style={{ marginBottom: 8 }} />
          <div className="tpl-pick">
            {list.loading ? <p className="faint">Cargando…</p> : null}
            {!list.loading && !tpls.length ? <p className="faint">No hay plantillas aprobadas de esta marca.</p> : null}
            {tpls.map((x) => (
              <button
                key={x.id}
                type="button"
                className={x.id === id ? 'on' : ''}
                onClick={() => {
                  setId(x.id);
                  setVars(Object.fromEntries(placeholders(x.body_text).map((k, i) => [k, i === 0 && /hola|estimad|saludos/i.test(x.body_text) ? first : ''])));
                }}
              >
                <code>{x.name}</code>
                <span className={`pill ${x.category === 'marketing' ? 'pri' : 'info'}`}>{CATEGORY_LABEL[x.category]}</span>
                <small>{x.body_text.slice(0, 90)}</small>
              </button>
            ))}
          </div>
          {keys.length ? (
            <div className="form-grid" style={{ marginTop: 10 }}>
              {keys.map((k) => (
                <div className="fld full" key={k}>
                  <label htmlFor={`st-${k}`}>Variable {`{{${k}}}`}</label>
                  <input id={`st-${k}`} value={vars[k] ?? ''} onChange={(e) => setVars({ ...vars, [k]: e.target.value })} />
                </div>
              ))}
            </div>
          ) : null}
        </div>
        {t ? <WaPreview header={t.header_text} body={renderTpl(t.body_text, vars)} footer={t.footer_text} buttons={t.buttons} /> : <div className="wa-prev empty">Elige una plantilla.</div>}
      </div>
      <div className="modal-f">
        {t?.category === 'marketing' ? <span className="hint" style={{ marginRight: 'auto' }}>Meta la cobra como marketing.</span> : null}
        <button className="btn" onClick={onClose}>
          Cancelar
        </button>
        <button className="btn pri" onClick={send} disabled={!ok || busy}>
          <Icon name="send" size="sm" />
          {busy ? 'Enviando…' : 'Enviar'}
        </button>
      </div>
    </Modal>
  );
}
