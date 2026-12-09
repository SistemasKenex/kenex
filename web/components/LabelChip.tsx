'use client';
import { useAsync } from '@/lib/hooks';
import { fetchLabelDefs, type LabelDef } from '@/lib/data/roles';
import { useSession } from '@/lib/session';

/** Colored conversation labels of the country (0477), cached per country for the session. */
const cache = new Map<string, Promise<LabelDef[]>>();
export function useLabelDefs(reloadKey = 0): { defs: LabelDef[]; byKey: Map<string, LabelDef>; reload: () => void } {
  const s = useSession();
  const q = useAsync(
    () => {
      const k = `${s.country}:${reloadKey}`;
      if (!cache.has(k)) cache.set(k, fetchLabelDefs(s.country).catch((e) => (cache.delete(k), Promise.reject(e))));
      return cache.get(k)!;
    },
    [s.country, reloadKey],
    [],
    s.status === 'ready',
  );
  const defs = q.data ?? [];
  return {
    defs,
    byKey: new Map(defs.map((d) => [d.key, d])),
    reload: () => {
      cache.clear();
      q.reload();
    },
  };
}

export function LabelChip({ def, name }: { def?: LabelDef; name?: string }) {
  return (
    <span className={`clbl c-${def?.color ?? 'gray'}`} title={def?.description ?? undefined}>
      {def?.name ?? name}
    </span>
  );
}

/** The colored labels among a conversation's labels (internal tags like «test» are not shown). */
export function ConvLabels({ labels, byKey }: { labels: string[] | null | undefined; byKey: Map<string, LabelDef> }) {
  const shown = (labels ?? []).map((k) => byKey.get(k)).filter((d): d is LabelDef => !!d && d.active);
  if (!shown.length) return null;
  return (
    <span className="clbls">
      {shown.map((d) => (
        <LabelChip key={d.key} def={d} />
      ))}
    </span>
  );
}
