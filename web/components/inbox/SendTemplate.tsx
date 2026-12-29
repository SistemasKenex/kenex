'use client';
// Plantilla aprobada de WhatsApp desde una conversación (permiso «plantillas.send», 0487 → 0494). Se abre con «/» en el
// compositor, desde el aviso de ventana cerrada o desde la pestaña Variables de la ficha. Las variables vienen de la ficha
// del lead; lo que falte se llena aquí y queda guardado en la ficha. El número de destino es el WhatsApp del lead (se
// puede cambiar): desde chat web u otro número, la plantilla abre o sigue la conversación de WhatsApp de ese número.
import { useMemo, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '../Icon';
import { FooterNote, Modal, useToast } from '../ui';
import { VarsForm, WaPreview, previewOf, sendVars } from '../admin/PlantillasView';
import { useAsync } from '@/lib/hooks';
import { CATEGORY_LABEL, defaultVars, fetchContactTemplateVars, fetchTemplates, missingVars, sendTemplateInConversation, type WaTemplate } from '@/lib/data/campaigns';
import { phoneExample } from '@/lib/data/contacts';
import { errMsg, norm } from '@/lib/format';
import type { ConversationListItem } from '@/lib/types';

/** Approved templates of the conversation's brand, service ones first. */
export function useBrandTemplates(conv: Pick<ConversationListItem, 'country' | 'brand'>, enabled = true) {
  const list = useAsync(() => fetchTemplates(conv.country), [conv.country], [], enabled);
  const tpls = useMemo(
    () =>
      (list.data ?? [])
        .filter((t) => t.status === 'approved' && (!conv.brand || t.brand === conv.brand))
        .sort((a, b) => (a.category === b.category ? a.name.localeCompare(b.name) : a.category === 'utility' ? -1 : 1)),
    [list.data, conv.brand],
  );
  return { ...list, tpls };
}

const fmtPhone = (p: string | null | undefined) => (p ? (p.startsWith('+') ? p : `+${p}`) : '');

/** Choosing an approved template of the brand and filling its variables (from the lead's card unless typed here):
 *  shared by «Enviar plantilla» and «Posponer». */
export function useTemplateChoice(conv: ConversationListItem, initialId?: string, initialVars?: Record<string, string>) {
  const { tpls: all, loading } = useBrandTemplates(conv);
  const saved = useAsync(() => fetchContactTemplateVars(conv.contact_id!), [conv.contact_id], {}, !!conv.contact_id);
  const [q, setQ] = useState('');
  const [id, setId] = useState(initialId ?? '');
  const [edited, setEdited] = useState<Record<string, Record<string, string>>>(() => (initialId && initialVars ? { [initialId]: initialVars } : {}));
  const tpls = useMemo(() => all.filter((t) => !q || norm(`${t.name} ${t.body_text}`).includes(norm(q))), [all, q]);
  const t: WaTemplate | null = all.find((x) => x.id === id) ?? null;
  // what the card has, else the first values; what the advisor types here wins
  const vars = t ? (edited[t.id] ?? saved.data?.[t.id] ?? defaultVars(t, conv.contact?.name)) : {};
  const setVars = (v: Record<string, string>) => t && setEdited((e) => ({ ...e, [t.id]: v }));
  const fromCard = !!t && !edited[t.id] && !!saved.data?.[t.id];
  const missing = t ? missingVars(t, vars) : [];
  return { loading, q, setQ, tpls, saved: saved.data ?? {}, t, setId, vars, setVars, fromCard, missing };
}
type TemplateChoice = ReturnType<typeof useTemplateChoice>;

/** Search, list, variables and WhatsApp preview of the chosen template; `children` go under the variables. */
export function TemplateChooser({ c, children }: { c: TemplateChoice; children?: ReactNode }) {
  return (
    <div className="tpl-grid">
      <div>
        <input className="inp" type="search" value={c.q} onChange={(e) => c.setQ(e.target.value)} placeholder="Buscar plantilla…" aria-label="Buscar plantilla" style={{ marginBottom: 8 }} />
        <div className="tpl-pick">
          {c.loading ? <p className="faint">Cargando…</p> : null}
          {!c.loading && !c.tpls.length ? <p className="faint">No hay plantillas aprobadas de esta marca.</p> : null}
          {c.tpls.map((x) => (
            <button key={x.id} type="button" className={x.id === c.t?.id ? 'on' : ''} onClick={() => c.setId(x.id)}>
              <code>{x.name}</code>
              <span className={`pill ${x.category === 'marketing' ? 'pri' : 'info'}`}>{CATEGORY_LABEL[x.category]}</span>
              {c.saved[x.id] ? <span className="pill ok">En la ficha</span> : null}
              <small>{x.body_text.slice(0, 90)}</small>
            </button>
          ))}
        </div>
        {c.t ? (
          <div style={{ marginTop: 10 }}>
            {c.fromCard ? <p className="hint" style={{ margin: '0 0 6px' }}>Valores tomados de la ficha del lead (pestaña Variables).</p> : null}
            <VarsForm t={c.t} vars={c.vars} onChange={c.setVars} />
            {children}
          </div>
        ) : null}
      </div>
      {c.t ? <WaPreview t={previewOf(c.t)} vars={c.vars} /> : <div className="wa-prev empty">Elige una plantilla.</div>}
    </div>
  );
}

export function SendTemplateModal({
  conv,
  onClose,
  onSent,
  initialId,
  initialVars,
}: {
  conv: ConversationListItem;
  onClose: () => void;
  onSent: () => void;
  initialId?: string;
  /** values typed in the Variables tab and not saved yet */
  initialVars?: Record<string, string>;
}) {
  const toast = useToast();
  const router = useRouter();
  const c = useTemplateChoice(conv, initialId, initialVars);
  const { t, vars, missing } = c;
  const [phone, setPhone] = useState(fmtPhone(conv.contact?.phone_e164));
  const [busy, setBusy] = useState(false);
  const digits = phone.replace(/\D/g, '');
  // WhatsApp customer who hides the number (PEN-15885): with the field empty the template goes to this same chat
  const hiddenNumber = conv.channel_kind === 'whatsapp' && !!conv.contact && !conv.contact.phone_e164;
  const phoneOk = (hiddenNumber && !digits) || (digits.length >= 10 && digits.length <= 15);
  const sameChat = conv.channel_kind === 'whatsapp' && digits === (conv.contact?.phone_e164 ?? '').replace(/\D/g, '');
  const blocker = !t ? 'Elige una plantilla' : missing.length ? `Falta: ${missing.join(', ')}` : !phoneOk ? 'Falta el número de WhatsApp con código de país' : null;

  const send = async () => {
    if (!t || blocker) return;
    setBusy(true);
    try {
      const r = await sendTemplateInConversation(conv.id, t.id, sendVars(vars), sameChat ? null : phone);
      if (r.moved) {
        toast(`Plantilla enviada por WhatsApp a ${phone}: abrimos esa conversación`);
        onSent();
        router.push(`/inbox?c=${r.conversation_id}`);
      } else {
        toast('Plantilla enviada');
        onSent();
      }
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Enviar plantilla de WhatsApp" onClose={onClose} width={860}>
      <TemplateChooser c={c}>
        <div className="fld" style={{ marginTop: 10 }}>
          <label htmlFor="st-ph">Se enviará por WhatsApp al</label>
          <input id="st-ph" className="inp" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={hiddenNumber ? 'Cliente sin número visible' : phoneExample(conv.country)} inputMode="tel" />
          <div className="hint">
            {!phoneOk
              ? 'Escribe el número con código de país.'
              : sameChat
                ? hiddenNumber
                  ? 'El cliente no muestra su número: déjalo vacío y le llega en esta misma conversación.'
                  : 'En esta misma conversación.'
                : conv.channel_kind === 'webchat'
                  ? 'El lead escribió por el chat web: la plantilla abre (o sigue) su conversación de WhatsApp y te la asigna.'
                  : 'Es otro número: la plantilla va a la conversación de WhatsApp de ese número.'}
          </div>
        </div>
      </TemplateChooser>
      <div className="modal-f">
        <FooterNote blocker={t ? blocker : null}>
          {t?.category === 'marketing'
            ? 'Es de marketing: Meta la cobra aparte y puede no entregarla si el cliente ya recibió varias. Para retomar un caso, mejor una de utilidad.'
            : null}
        </FooterNote>
        <button className="btn" onClick={onClose}>
          Cancelar
        </button>
        <button className="btn pri" onClick={send} disabled={!!blocker || busy}>
          <Icon name="send" size="sm" />
          {busy ? 'Enviando…' : 'Enviar'}
        </button>
      </div>
    </Modal>
  );
}
