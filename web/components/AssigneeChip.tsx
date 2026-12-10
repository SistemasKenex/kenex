// Who holds a conversation, in the Inbox list and on the Etapas cards (Kenex, 10-dic-2026: «hay que ponerle qué asesor
// tiene cada lead»). One chip for every place: the IA while it attends, the advisor (avatar + short name, «Tú» for the
// viewer) or «Sin asignar».
import { Icon } from './Icon';
import { Avatar } from './ui';
import { shortPersonName } from '@/lib/labels';

interface Props {
  assigneeId: string | null | undefined;
  /** display name of assigneeId (useNames); null while it loads */
  name: string | null;
  viewerId: string | null | undefined;
  /** handled_by === 'ai' */
  ai?: boolean;
}

export function AssigneeChip({ assigneeId, name, viewerId, ai }: Props) {
  if (ai)
    return (
      <span className="iabadge" title="Atendida por la IA">
        <Icon name="spark" />
        IA
      </span>
    );
  if (!assigneeId) return <span className="pill line owner-none">Sin asignar</span>;
  const mine = assigneeId === viewerId;
  return (
    <span className="owner" title={`Asignada a ${mine ? 'ti' : (name ?? '…')}`}>
      <Avatar name={name ?? '?'} size="xs" />
      <span>{mine ? 'Tú' : shortPersonName(name)}</span>
    </span>
  );
}
