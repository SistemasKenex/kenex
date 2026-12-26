// «Ganada» needs the order of the sale (0611): rules shared by the inbox, the stage board and the bulk close.

/** The database refused «Ganada» because the conversation has no order assigned. */
export const needsOrder = (e: unknown): boolean => typeof e === 'object' && e !== null && (e as { hint?: unknown }).hint === 'order_required';

type ClosingStage = { key: string; kind: string; position: number; pipeline: { vertical: string } };
const FUNNEL_ORDER = ['info', 'pedidos', 'garantias', 'garantias_mayor'];
/** Where a case that was not a sale can be closed. Pedidos · «Respondida» is Nova's; a person closes it as «Resuelta» (0469). */
export function closingOptions<T extends ClosingStage>(stages: T[]): T[] {
  const at = (s: T) => FUNNEL_ORDER.indexOf(s.pipeline.vertical);
  return stages
    .filter((s) => s.kind === 'closed' && at(s) >= 0 && !(s.pipeline.vertical === 'pedidos' && s.key === 'answered'))
    .sort((a, b) => at(a) - at(b) || a.position - b.position);
}
