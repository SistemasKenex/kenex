'use client';
// «Posponer» (0530): inside the conversation the advisor chooses how often WhatsApp follows up on its own (the interval
// options and how many times come from Configuración → Alertas y SLA) and with which approved template. The conversation
// leaves the active inbox; a reply from the customer, «Reactivar» or closing it cancels what is pending, and after the
// last follow-up it comes back to its advisor.
import { useState } from 'react';
import { Icon } from '../Icon';
import { Modal, useToast } from '../ui';
import { sendVars } from '../admin/PlantillasView';
import { TemplateChooser, useTemplateChoice } from './SendTemplate';
import { useAsync } from '@/lib/hooks';
import { fetchFollowupOptions, snoozeConversation, type ConversationFollowup } from '@/lib/data/conversations';
import { dateTime, errMsg } from '@/lib/format';
import type { ConversationListItem } from '@/lib/types';

export function SnoozeModal({ conv, onClose, onDone }: { conv: ConversationListItem; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const c = useTemplateChoice(conv);
  const opts = useAsync(() => fetchFollowupOptions(conv.country), [conv.country], null);
  const [every, setEvery] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const o = opts.data;

  const save = async () => {
    if (!c.t || !every) return;
    setBusy(true);
    try {
      await snoozeConversation(conv.id, c.t.id, every, sendVars(c.vars));
      onDone();
    } catch (e) {
      toast(errMsg(e), 'err');
      setBusy(false);
    }
  };

  return (
    <Modal title="Posponer con seguimiento automático" onClose={onClose} width={860}>
      {opts.loading && !o ? <p className="faint">Cargando…</p> : null}
      {!opts.loading && !o ? <p className="faint">El seguimiento automático no está configurado en este país (Configuración → Alertas y SLA).</p> : null}
      {o ? (
        <fieldset className="fld">
          <legend>Enviar el seguimiento cada</legend>
          <div className="seg">
            {o.interval_hours.map((h) => (
              <button key={h} type="button" aria-pressed={every === h} onClick={() => setEvery(h)}>
                {h} h
              </button>
            ))}
          </div>
          <div className="hint">
            {every
              ? `Si el cliente no responde, se le envía la plantilla cada ${every} h, hasta ${o.max_followups} ${o.max_followups === 1 ? 'vez' : 'veces'}. Si responde, se cancela y vuelve a tu bandeja.`
              : 'Elige cada cuánto se le escribe al cliente mientras no responda.'}
          </div>
        </fieldset>
      ) : null}
      <TemplateChooser c={c} />
      <div className="modal-f">
        {c.t?.category === 'marketing' ? <span className="hint" style={{ marginRight: 'auto' }}>Meta cobra cada envío como marketing.</span> : null}
        <button className="btn" onClick={onClose}>
          Cancelar
        </button>
        <button
          className="btn pri"
          onClick={save}
          disabled={!c.t || !every || c.missing.length > 0 || busy}
          title={!every ? 'Elige cada cuánto' : c.missing.length ? `Falta: ${c.missing.join(', ')}` : undefined}
        >
          <Icon name="snooze" size="sm" />
          {busy ? 'Guardando…' : 'Posponer'}
        </button>
      </div>
    </Modal>
  );
}

/** What happens next with a postponed conversation, for the banner under the header. */
export function followupStatus(plan: ConversationFollowup[]): string {
  const next = plan.find((f) => f.status === 'pending' || f.status === 'sending');
  const sent = plan.filter((f) => f.status === 'sent').length;
  const failed = plan.find((f) => f.status === 'failed');
  const parts = [`Cada ${plan[0].hours} h`, next ? `seguimiento ${next.step} de ${next.total} el ${dateTime(next.due_at)}` : 'sin seguimientos pendientes'];
  if (sent) parts.push(`${sent} enviado${sent > 1 ? 's' : ''}`);
  if (failed) parts.push(`no se pudo enviar el ${failed.step}: ${failed.error ?? 'error de WhatsApp'}`);
  return parts.join(' · ');
}
