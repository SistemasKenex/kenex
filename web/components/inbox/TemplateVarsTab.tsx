'use client';
// Pestaña «Variables» de la ficha del lead (Gabriel, 9-dic-2026): los campos de las variables de cada plantilla aprobada de
// WhatsApp de la marca. Lo que se guarda aquí aparece ya lleno al enviar la plantilla con «/»; los avisos de envío y las
// plantillas enviadas dejan aquí sus valores.
import { useState } from 'react';
import { Icon } from '../Icon';
import { ErrorState, Loading, useToast } from '../ui';
import { VarsForm, sendVars } from '../admin/PlantillasView';
import { SendTemplateModal, useBrandTemplates } from './SendTemplate';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { CATEGORY_LABEL, defaultVars, fetchContactTemplateVars, requiredVars, saveContactTemplateVars } from '@/lib/data/campaigns';
import { errMsg } from '@/lib/format';
import type { ConversationListItem } from '@/lib/types';

export function TemplateVarsTab({ conv }: { conv: ConversationListItem }) {
  const s = useSession();
  const toast = useToast();
  const { tpls, loading, error, reload } = useBrandTemplates(conv);
  const saved = useAsync(() => fetchContactTemplateVars(conv.contact_id!), [conv.contact_id], {}, !!conv.contact_id);
  const [edited, setEdited] = useState<Record<string, Record<string, string>>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sendId, setSendId] = useState<string | null>(null);
  const canEdit = s.can('conversaciones', 'edit');
  const canSend = s.can('plantillas', 'send') && canEdit;
  const withVars = tpls.filter((t) => requiredVars(t).length > 0);

  const save = async (id: string) => {
    setBusy(id);
    try {
      await saveContactTemplateVars(conv.contact_id!, id, sendVars(edited[id]), s.userId);
      toast('Variables guardadas en la ficha');
      setEdited((e) => Object.fromEntries(Object.entries(e).filter(([k]) => k !== id)));
      saved.reload();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(null);
    }
  };

  if (!conv.contact_id) return <div className="sb faint">Conversación sin contacto asociado.</div>;
  return (
    <div className="sb">
      <div className="sb-h">
        <span className="eyebrow">Variables de plantillas de WhatsApp</span>
      </div>
      <p className="hint" style={{ marginTop: 0 }}>
        Lo que guardes aquí sale ya lleno al enviar la plantilla (escribe <b>/</b> en el mensaje).
      </p>
      {loading || saved.loading ? <Loading inline label="Cargando plantillas…" /> : null}
      {error ? <ErrorState compact error={error} onRetry={reload} /> : null}
      {!loading && !error && !withVars.length ? <div className="faint" style={{ fontSize: 12.5 }}>Esta marca no tiene plantillas aprobadas con variables.</div> : null}
      {withVars.map((t) => {
        const stored = saved.data?.[t.id];
        const vars = edited[t.id] ?? stored ?? defaultVars(t, conv.contact?.name);
        const filled = requiredVars(t).filter((v) => (vars[v.key] ?? '').trim()).length;
        const total = requiredVars(t).length;
        const isOpen = open === t.id;
        return (
          <div className="tv-item" key={t.id}>
            <button type="button" className="tv-h" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : t.id)}>
              <Icon name={isOpen ? 'down' : 'right'} size="xs" />
              <code className="ell">{t.name}</code>
              <span className={`pill ${t.category === 'marketing' ? 'pri' : 'info'}`}>{CATEGORY_LABEL[t.category]}</span>
              <span className={`pill ${filled === total ? 'ok' : 'line'}`} title="Variables llenas">
                {filled}/{total}
              </span>
            </button>
            {isOpen ? (
              <div className="tv-b">
                <p className="faint tv-body">{t.body_text}</p>
                <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
                  <VarsForm t={t} vars={vars} onChange={(v) => setEdited((e) => ({ ...e, [t.id]: v }))} />
                </fieldset>
                <div className="row" style={{ gap: 6, marginTop: 8, justifyContent: 'flex-end' }}>
                  {canEdit ? (
                    <button className="btn xs" onClick={() => save(t.id)} disabled={!edited[t.id] || busy === t.id}>
                      <Icon name="check" size="xs" />
                      {busy === t.id ? 'Guardando…' : 'Guardar'}
                    </button>
                  ) : null}
                  {canSend ? (
                    <button className="btn xs pri" onClick={() => setSendId(t.id)}>
                      <Icon name="send" size="xs" />
                      Enviar
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
      {sendId ? (
        <SendTemplateModal
          conv={conv}
          initialId={sendId}
          initialVars={edited[sendId]}
          onClose={() => setSendId(null)}
          onSent={() => {
            setSendId(null);
            saved.reload();
          }}
        />
      ) : null}
    </div>
  );
}
