'use client';
// «Posponer» (0530): the conversation leaves the active inbox and WhatsApp follows up on its own with an approved template
// at the configured hours (Configuración → Alertas y SLA). A reply from the customer, «Reactivar» or closing it cancels
// what is pending; after the last follow-up it comes back to its advisor.
import { useState } from 'react';
import { Icon } from '../Icon';
import { Modal, useToast } from '../ui';
import { sendVars } from '../admin/PlantillasView';
import { TemplateChooser, useTemplateChoice } from './SendTemplate';
import { useAsync } from '@/lib/hooks';
import { fetchFollowupHours, snoozeConversation, type ConversationFollowup } from '@/lib/data/conversations';
import { dateTime, errMsg } from '@/lib/format';
import type { ConversationListItem } from '@/lib/types';

/** «24, 48 y 72 h» */
export function hoursList(hours: number[]): string {
  return `${new Intl.ListFormat('es', { type: 'conjunction' }).format(hours.map(String))} h`;
}

export function SnoozeModal({ conv, onClose, onDone }: { conv: ConversationListItem; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const c = useTemplateChoice(conv);
  const hours = useAsync(fetchFollowupHours, [], null);
  const [busy, setBusy] = useState(false);
  const plan = hours.data?.length ? hoursList(hours.data) : null;

  const save = async () => {
    if (!c.t) return;
    setBusy(true);
    try {
      await snoozeConversation(conv.id, c.t.id, sendVars(c.vars));
      onDone();
    } catch (e) {
      toast(errMsg(e), 'err');
      setBusy(false);
    }
  };

  return (
    <Modal title="Posponer con seguimiento automático" onClose={onClose} width={860}>
      <p className="muted" style={{ margin: '0 0 12px' }}>
        La conversación sale de las abiertas y no cuenta en tu tope. Si el cliente no responde, se le envía la plantilla que elijas{' '}
        {plan ? <b>a las {plan}</b> : null} de posponerla. Si responde, los seguimientos se cancelan y vuelve a tu bandeja.
      </p>
      <TemplateChooser c={c} />
      <div className="modal-f">
        {c.t?.category === 'marketing' ? <span className="hint" style={{ marginRight: 'auto' }}>Meta cobra cada envío como marketing.</span> : null}
        <button className="btn" onClick={onClose}>
          Cancelar
        </button>
        <button className="btn pri" onClick={save} disabled={!c.t || c.missing.length > 0 || !plan || busy} title={c.missing.length ? `Falta: ${c.missing.join(', ')}` : undefined}>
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
  const parts = [next ? `Seguimiento ${next.step} de ${next.total} el ${dateTime(next.due_at)}` : 'Sin seguimientos pendientes'];
  if (sent) parts.push(`${sent} enviado${sent > 1 ? 's' : ''}`);
  if (failed) parts.push(`no se pudo enviar el ${failed.step}: ${failed.error ?? 'error de WhatsApp'}`);
  return parts.join(' · ');
}
