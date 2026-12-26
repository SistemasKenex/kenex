'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Chan, Empty, ErrorState, Loading, Menu, Modal, Vert, useToast } from '../ui';
import { AssigneeChip } from '../AssigneeChip';
import { useSession } from '@/lib/session';
import { useAsync, useNow, type Page } from '@/lib/hooks';
import { fetchAdvisors, useNames } from '@/lib/data/profiles';
import {
  fetchCardsCashea,
  type CardCashea,
  fetchFunnel,
  fetchStageBoardCards,
  fetchStageCards,
  type CardCursor,
  fetchStageCounts,
  fetchStages,
  renameStage,
  type OwnerFilter,
  type StageWithPipeline,
} from '@/lib/data/stages';
import { fetchUnanswered, moveStage, type Unanswered } from '@/lib/data/conversations';
import { lostReasonReady } from '@/lib/lostReason';
import { LostReasonField, NoReplyModal } from '../inbox/CloseGuards';
import { useRouter } from 'next/navigation';
import { needsOrder } from '@/lib/wonOrder';
import { WonOrderModal } from '../inbox/WonOrderModal';
import { ConvLabels, useLabelDefs } from '../LabelChip';
import { ageBucket, errMsg, fmt, minutesSince, norm, waitTxt } from '@/lib/format';
import { VERTICAL_LABEL, VERTICAL_SHORT, aiCovering, awaitingAdvisor, contactLabel, intentLabel } from '@/lib/labels';
import { VERTICALS, type ConversationListItem, type StageCountRow, type Vertical } from '@/lib/types';

const NAME_MAX = 40;

export function EtapasView() {
  const s = useSession();
  const [view, setView] = useState<'tablero' | 'embudo'>('tablero');
  const [verticalPick, setVertical] = useState<Vertical>('ventas');
  // Roles y permisos (0477): only the funnels of the user's scope
  const myVerticals = useMemo(() => VERTICALS.filter((v) => !s.scope.verticals || s.scope.verticals.includes(v)), [s.scope.verticals]);
  const vertical: Vertical = myVerticals.includes(verticalPick) ? verticalPick : (myVerticals[0] ?? verticalPick);
  const [ownerPick, setOwner] = useState<OwnerFilter | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const { defs: labelDefs } = useLabelDefs();
  // Advisors see their own board by default (8-dic): derived without a double-fetch on mount
  const isAdvisor = s.status === 'ready' && !s.canSupervise;
  const owner: OwnerFilter = ownerPick ?? (isAdvisor ? 'mine' : 'all');
  const advBrands = s.brand !== 'all' ? [s.brand] : (s.allowedBrands ?? null);
  const advisors = useAsync(() => fetchAdvisors(s.country, advBrands), [s.country, advBrands?.join(',')], [], s.status === 'ready' && s.canSupervise);
  const stages = useAsync(() => fetchStages(s.country), [s.country], []);
  const vstages = useMemo(() => (stages.data ?? []).filter((x) => x.pipeline.vertical === vertical).sort((a, b) => a.position - b.position), [stages.data, vertical]);

  return (
    <div className="page" style={{ maxWidth: 'none' }}>
      <div className="ph-title">
        <div>
          <h2>Etapas</h2>
          <p>
            {!s.canSupervise
              ? 'Tus conversaciones por etapa. Pasarla a una etapa de cierre cierra la conversación.'
              : 'En qué punto del negocio está cada conversación. La etapa es su estado: las etapas de cierre cierran la conversación y, si el cliente vuelve a escribir, regresa a la primera etapa con Nova.'}
          </p>
        </div>
        <div className="seg" role="group" aria-label="Vista">
          <button aria-pressed={view === 'tablero'} onClick={() => setView('tablero')}>
            <Icon name="kanban" size="sm" />
            Tablero
          </button>
          {s.canSupervise ? (
            <button aria-pressed={view === 'embudo'} onClick={() => setView('embudo')}>
              <Icon name="funnel" size="sm" />
              Embudo
            </button>
          ) : null}
        </div>
      </div>
      <div className="row wrap" style={{ gap: 10, marginBottom: 16 }}>
        <div className="seg" role="group" aria-label="Vertical">
          {myVerticals.map((v) => (
            <button key={v} aria-pressed={vertical === v} onClick={() => setVertical(v)}>
              <Vert v={v} dotOnly />
              {VERTICAL_SHORT[v]}
            </button>
          ))}
        </div>
        <span className={`chip ${s.brand !== 'all' ? 'on' : ''}`}>
          <span>Marca:</span>
          <b>{s.brand === 'all' ? 'Todas' : s.brand === 'cubitt' ? 'Cubitt' : 'Casio'}</b>
        </span>
        {view === 'tablero' && labelDefs.some((d) => d.active) ? (
          <select className={`sel chip ${label ? 'on' : ''}`} value={label ?? ''} onChange={(e) => setLabel(e.target.value || null)} aria-label="Etiqueta" title="Ver solo las conversaciones con esta etiqueta">
            <option value="">Etiqueta: todas</option>
            {labelDefs
              .filter((d) => d.active)
              .map((d) => (
                <option key={d.key} value={d.key}>
                  Etiqueta: {d.name}
                </option>
              ))}
          </select>
        ) : null}
        {view === 'tablero' ? (
          <select
            className={`sel chip ${owner !== 'all' ? 'on' : ''}`}
            value={owner}
            onChange={(e) => setOwner(e.target.value as OwnerFilter)}
            aria-label="Asesor"
            title="Ver las conversaciones de un asesor, las tuyas, las sin asignar o las que atiende la IA"
          >
            <option value="all">Asesor: todos</option>
            <option value="mine">Asesor: mías</option>
            <option value="unassigned">Asesor: sin asignar</option>
            <option value="ai">Asesor: atiende la IA</option>
            {s.canSupervise && advisors.data?.length ? (
              <optgroup label="Por asesor">
                {advisors.data.map((a) => (
                  <option key={a.id} value={`u:${a.id}`}>
                    Asesor: {a.id === s.userId ? `${a.name} (tú)` : a.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
        ) : null}
      </div>
      {stages.error ? <ErrorState error={`No se pudieron cargar las etapas: ${stages.error}`} onRetry={stages.reload} /> : null}
      {stages.loading ? <Loading label="Cargando etapas…" /> : null}
      {!stages.loading && !stages.error && !vstages.length ? (
        <div className="card">
          <Empty icon="funnel" title={`Sin etapas configuradas para ${VERTICAL_LABEL[vertical]}`}>
            Las etapas se siembran por país (PLAN §3.4b). Cuando el esquema esté aplicado aparecerán aquí.
          </Empty>
        </div>
      ) : null}
      {vstages.length ? (
        view === 'tablero' ? (
          <Board vertical={vertical} stages={vstages} allStages={stages.data ?? []} owner={owner} label={label} onRenamed={stages.reload} />
        ) : (
          <Funnel vertical={vertical} />
        )
      ) : null}
    </div>
  );
}

// ======================= TABLERO =======================
function Board({ vertical, stages, allStages, owner, label, onRenamed }: { vertical: Vertical; stages: StageWithPipeline[]; allStages: StageWithPipeline[]; owner: OwnerFilter; label: string | null; onRenamed: () => void }) {
  const s = useSession();
  const toast = useToast();
  const editable = s.can('etapas', 'edit');
  const canClose = s.can('etapas', 'close');
  const ready = s.status === 'ready' || s.status === 'preview';
  const counts = useAsync(() => fetchStageCounts(s.country, s.brand, vertical, owner, label), [s.country, s.brand, vertical, owner, label], [], ready);
  // 0539: Fetch initial cards of ALL columns in 1 single RPC instead of 6-8 separate requests
  const boardCards = useAsync(
    () => fetchStageBoardCards(s.country, s.brand, vertical, owner, label),
    [s.country, s.brand, vertical, owner, label],
    new Map(),
    ready,
  );
  const countBy = useMemo(() => new Map((counts.data ?? []).map((r: StageCountRow) => [r.stage_id, r])), [counts.data]);
  const [ver, setVer] = useState<Record<string, number>>({});
  // Reset per-column overrides whenever the board filter reloads
  const filterKey = `${s.country}|${s.brand}|${vertical}|${owner}|${label ?? ''}`;
  const prevFilterKey = useRef(filterKey);
  useEffect(() => {
    if (prevFilterKey.current !== filterKey) {
      prevFilterKey.current = filterKey;
      setVer({});
    }
  }, [filterKey]);

  // 0539: Single batched Cashea lookup for all loaded board cards (plus incremental fetch on "Ver más" / drag-drop)
  const initialIds = useMemo(() => {
    const out: string[] = [];
    if (boardCards.data) for (const p of boardCards.data.values()) for (const c of p.rows) out.push(c.id);
    return out;
  }, [boardCards.data]);
  const initialIdsKey = initialIds.join(',');
  const [cashea, setCashea] = useState<Map<string, CardCashea>>(new Map());
  const casheaFetchedRef = useRef(new Set<string>());
  useEffect(() => {
    let live = true;
    casheaFetchedRef.current = new Set(initialIds);
    if (!initialIds.length) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear chips when board has no cards
      setCashea(new Map());
      return;
    }
    fetchCardsCashea(initialIds)
      .then((m) => live && setCashea(m))
      .catch(() => live && setCashea(new Map()));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by joined IDs
  }, [initialIdsKey]);
  const ensureCashea = useCallback((ids: string[]) => {
    const missing = ids.filter((id) => !casheaFetchedRef.current.has(id));
    if (!missing.length) return;
    missing.forEach((id) => casheaFetchedRef.current.add(id));
    fetchCardsCashea(missing)
      .then((m) => {
        if (!m.size) return;
        setCashea((prev) => {
          const next = new Map(prev);
          for (const [k, v] of m) next.set(k, v);
          return next;
        });
      })
      .catch(() => undefined);
  }, []);

  const [pending, setPending] = useState<{ conv: ConversationListItem; from: StageWithPipeline; to: StageWithPipeline } | null>(null);
  // 0611: «Ganada» without the order of the sale
  const [orderAsk, setOrderAsk] = useState<{ conv: ConversationListItem; from: StageWithPipeline; to: StageWithPipeline } | null>(null);
  const router = useRouter();
  const [replyAsk, setReplyAsk] = useState<{ item: Unanswered; conv: ConversationListItem; go: () => void | Promise<void> } | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  const drag = useRef<{ conv: ConversationListItem; from: StageWithPipeline } | null>(null);

  const bump = (...ids: string[]) => setVer((v) => ({ ...v, ...Object.fromEntries(ids.map((id) => [id, (v[id] ?? 0) + 1])) }));
  const request = (conv: ConversationListItem, from: StageWithPipeline, to: StageWithPipeline) => {
    if (from.id === to.id) return;
    if (to.kind !== 'open' && !canClose) {
      toast('Tu rol no puede cerrar conversaciones: pídeselo a un supervisor.', 'err');
      return;
    }
    const go = () => {
      if (to.kind !== 'lost') return doMove(conv, from, to, null);
      setReason('');
      setPending({ conv, from, to });
    };
    if (to.kind === 'open') return go();
    // 0612: the customer wrote last and nobody answered: confirm first. If the check fails, it can still be moved.
    fetchUnanswered([conv.id])
      .catch(() => [])
      .then(([item]) => (item ? setReplyAsk({ item, conv, go }) : go()));
  };
  const doMove = async (conv: ConversationListItem, from: StageWithPipeline, to: StageWithPipeline, why: string | null) => {
    setBusy(true);
    try {
      await moveStage(conv.id, to.key, why);
      toast(`Movida a «${to.name}» · registrado`);
      bump(from.id, to.id);
      counts.reload();
      setPending(null);
    } catch (e) {
      if (needsOrder(e)) return setOrderAsk({ conv, from, to });
      toast(`No se pudo mover: ${errMsg(e)}`, 'err');
    } finally {
      setBusy(false);
    }
  };
  const total = (counts.data ?? []).reduce((a, r) => a + Number(r.open_count), 0);
  const open = stages.filter((x) => x.kind === 'open');
  // 8-dic (Gabriel): the closed columns always go together at the end, after the open ones, and are marked as closed
  const board = [...open, ...stages.filter((x) => x.kind !== 'open')];

  return (
    <>
      <div className="between" style={{ marginBottom: 10 }}>
        <div className="row" style={{ gap: 10 }}>
          <Vert v={vertical} dotOnly />
          <b style={{ fontSize: 15 }}>{VERTICAL_LABEL[vertical]}</b>
          <span className="faint tnum">
            {fmt(open.reduce((a, st) => a + Number(countBy.get(st.id)?.open_count ?? 0), 0))} abiertas · {fmt(total)} con las terminadas en 30 días
          </span>
        </div>
        <span className="faint" style={{ fontSize: 12 }}>
          <Icon name="hand" size="xs" /> Arrastra una tarjeta para cambiar su etapa · también con el botón ⋯
        </span>
      </div>
      {counts.error ? <ErrorState error={`Conteos no disponibles: ${counts.error}`} onRetry={counts.reload} compact /> : null}
      {boardCards.error ? <ErrorState error={`No se pudieron cargar las tarjetas: ${boardCards.error}`} onRetry={boardCards.reload} compact /> : null}
      {editable ? (
        <div className="bhelp" role="note">
          <Icon name="edit" size="xs" />
          <span>Pasa el mouse por el título de una columna y toca el lápiz para renombrarla. La IA y las reglas usan la clave interna de la etapa: cambiar el nombre no rompe nada.</span>
        </div>
      ) : null}
      <div className="board" style={{ ['--cols' as string]: open.length, ['--tcols' as string]: stages.length - open.length }}>
        {board.map((st, i) => (
          <Column
            key={st.id}
            stage={st}
            firstTerm={i === open.length && i > 0}
            siblings={stages}
            count={countBy.get(st.id)}
            initialPage={boardCards.data?.get(st.id) ?? null}
            boardLoading={boardCards.loading}
            cashea={cashea}
            onNeedCashea={ensureCashea}
            version={ver[st.id] ?? 0}
            filterKey={filterKey}
            owner={owner}
            label={label}
            editable={editable}
            isOver={over === st.id}
            onRenamed={onRenamed}
            onDragOver={(e) => {
              if (!drag.current) return;
              e.preventDefault();
              setOver(st.id);
            }}
            onDragLeave={() => setOver((o) => (o === st.id ? null : o))}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              const d = drag.current;
              drag.current = null;
              if (d) request(d.conv, d.from, st);
            }}
            onDragStart={(conv) => (drag.current = { conv, from: st })}
            onMoveTo={(conv, to) => request(conv, st, to)}
          />
        ))}
      </div>
      {replyAsk ? (
        <NoReplyModal
          item={replyAsk.item}
          name={contactLabel(replyAsk.conv)}
          number={replyAsk.conv.number}
          onClose={() => setReplyAsk(null)}
          onReply={() => router.push(`/inbox?c=${replyAsk.conv.id}`)}
          onConfirm={async () => {
            const { go } = replyAsk;
            setReplyAsk(null);
            await go();
          }}
        />
      ) : null}
      {orderAsk ? (
        <WonOrderModal
          conv={orderAsk.conv}
          name={contactLabel(orderAsk.conv)}
          stages={allStages}
          onClose={() => setOrderAsk(null)}
          onLinked={async () => {
            const a = orderAsk;
            setOrderAsk(null);
            await doMove(a.conv, a.from, a.to, null);
          }}
          onMoved={(st) => {
            toast(`Movida a ${st.pipeline.name} · «${st.name}»`);
            bump(orderAsk.from.id);
            counts.reload();
            setOrderAsk(null);
          }}
        />
      ) : null}
      {pending ? (
        <Modal title="Cambiar etapa" onClose={() => setPending(null)}>
          <p style={{ margin: '0 0 12px', lineHeight: 1.7 }}>
            Mover <b>{contactLabel(pending.conv)} (#{pending.conv.number})</b> de <span className="pill">{pending.from.name}</span> a{' '}
            <span className="pill bad">{pending.to.name}</span>
          </p>
          <LostReasonField id="lostr" value={reason} onChange={setReason} />
          <p className="faint" style={{ fontSize: 12, margin: '0 0 16px' }}>
            Queda en el historial con tu nombre y la hora. La IA verá la nueva etapa en su próximo turno.
          </p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setPending(null)}>
              Cancelar
            </button>
            <button className="btn pri" disabled={busy || !lostReasonReady(reason)} onClick={() => doMove(pending.conv, pending.from, pending.to, lostReasonReady(reason))}>
              <Icon name="check" size="sm" />
              Mover
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

function Column(props: {
  stage: StageWithPipeline;
  siblings: StageWithPipeline[];
  count: StageCountRow | undefined;
  initialPage: Page<ConversationListItem, CardCursor> | null;
  boardLoading: boolean;
  cashea: Map<string, CardCashea>;
  onNeedCashea: (ids: string[]) => void;
  version: number;
  filterKey: string;
  owner: OwnerFilter;
  label: string | null;
  editable: boolean;
  isOver: boolean;
  /** First closed column: a divider separates it from the open ones. */
  firstTerm?: boolean;
  onRenamed: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
  onDragStart: (c: ConversationListItem) => void;
  onMoveTo: (c: ConversationListItem, to: StageWithPipeline) => void;
}) {
  const { stage: st, siblings, count, initialPage, boardLoading, cashea, onNeedCashea, version, filterKey, owner, label, editable } = props;
  const s = useSession();
  const toast = useToast();
  const now = useNow(60000);
  const [items, setItems] = useState<ConversationListItem[]>(() => initialPage?.rows ?? []);
  const [cursor, setCursor] = useState<CardCursor | null>(() => initialPage?.next ?? null);
  const [colLoading, setColLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [colErr, setColErr] = useState<string | null>(null);
  const [retryState, setRetryState] = useState<{ fk: string; n: number }>({ fk: '', n: 0 });
  const retryTick = retryState.fk === filterKey ? retryState.n : 0;
  const moreInflight = useRef(false);

  // Sync first page from the single batched Board RPC when filters change or initial load completes
  useEffect(() => {
    if (version > 0 || retryTick > 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync column from batched board response
    setItems(initialPage?.rows ?? []);
    setCursor(initialPage?.next ?? null);
    setColErr(null);
    setColLoading(false);
  }, [initialPage, filterKey, version, retryTick]);

  // Reload only this column after a drag/drop, menu move (version > 0), or manual retry
  useEffect(() => {
    if (version === 0 && retryTick === 0) return;
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- start of single-column refresh after move/retry
    setColLoading(true);
    setColErr(null);
    fetchStageCards(s.country, s.brand, st, null, owner, s.userId, label)
      .then((p) => {
        if (!live) return;
        setItems(p.rows);
        setCursor(p.next);
        onNeedCashea(p.rows.map((r) => r.id));
      })
      .catch((e) => live && setColErr(errMsg(e)))
      .finally(() => live && setColLoading(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only fire on explicit column version bump or retry
  }, [version, retryTick]);

  const reloadCol = useCallback(() => setRetryState((r) => ({ fk: filterKey, n: r.fk === filterKey ? r.n + 1 : 1 })), [filterKey]);

  const loadMore = useCallback(() => {
    if (!cursor || moreInflight.current) return;
    moreInflight.current = true;
    setLoadingMore(true);
    fetchStageCards(s.country, s.brand, st, cursor, owner, s.userId, label)
      .then((p) => {
        setItems((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...p.rows.filter((x) => !seen.has(x.id))];
        });
        setCursor(p.next);
        onNeedCashea(p.rows.map((r) => r.id));
      })
      .catch((e) => setColErr(errMsg(e)))
      .finally(() => {
        moreInflight.current = false;
        setLoadingMore(false);
      });
  }, [cursor, s.country, s.brand, st, owner, s.userId, label, onNeedCashea]);

  const isLoading = (version === 0 && retryTick === 0 && boardLoading) || colLoading;
  const hasMore = cursor !== null;
  const names = useNames(items.map((c) => c.assignee_user_id), s.country);
  const { byKey: labelByKey } = useLabelDefs();
  const [edit, setEdit] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inp = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (edit !== null) inp.current?.focus();
  }, [edit !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const n = Number(count?.open_count ?? 0);
  const term = st.kind !== 'open';
  const nameErr = (() => {
    if (edit === null) return '';
    const t = edit.trim();
    if (!t) return 'El nombre no puede quedar vacío.';
    if (t.length > NAME_MAX) return `Máximo ${NAME_MAX} caracteres (tiene ${t.length}).`;
    const dup = siblings.find((x) => x.id !== st.id && norm(x.name) === norm(t));
    if (dup) return `Ya hay una etapa «${dup.name}» en ${VERTICAL_LABEL[st.pipeline.vertical]}.`;
    return '';
  })();
  const save = async () => {
    if (edit === null) return;
    const t = edit.trim();
    if (nameErr) return;
    if (t === st.name) return setEdit(null);
    setSaving(true);
    try {
      await renameStage(st.id, t);
      toast(`Etapa renombrada: «${st.name}» → «${t}»`);
      setEdit(null);
      props.onRenamed();
    } catch (e) {
      toast(`No se pudo renombrar: ${errMsg(e)}`, 'err');
    } finally {
      setSaving(false);
    }
  };
  const oldest = count?.oldest_entered_at ? minutesSince(count.oldest_entered_at, now || undefined) : null;

  return (
    <section
      className={`bcol ${term ? 'term' : ''} ${props.firstTerm ? 'tfirst' : ''} ${st.kind === 'lost' ? 'lost' : ''} ${props.isOver ? 'over' : ''}`}
      aria-label={`${st.name}: ${n}`}
      onDragOver={props.onDragOver}
      onDragLeave={props.onDragLeave}
      onDrop={props.onDrop}
    >
      <header className="bh">
        {term ? (
          <span className={`bterm-tag ${st.kind === 'lost' ? 'lost' : ''}`}>
            <Icon name="done" size="xs" /> Cerrada
          </span>
        ) : null}
        {edit !== null ? (
          <>
            <div className="bname edit" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <input
                ref={inp}
                className={`stren-in ${nameErr ? 'bad' : ''}`}
                type="text"
                value={edit}
                maxLength={NAME_MAX + 10}
                onChange={(e) => setEdit(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') save();
                  if (e.key === 'Escape') setEdit(null);
                }}
                aria-label={`Nuevo nombre de la etapa ${st.name}`}
                aria-describedby={`stren-${st.id}`}
                autoComplete="off"
                spellCheck={false}
                disabled={saving}
              />
              <button className="bren" style={{ opacity: 1 }} onClick={save} aria-label="Guardar nombre" title="Guardar (Enter)" disabled={saving || !!nameErr}>
                <Icon name="check" size="xs" />
              </button>
              <button className="bren" style={{ opacity: 1 }} onClick={() => setEdit(null)} aria-label="Cancelar" title="Cancelar (Esc)">
                <Icon name="x" size="xs" />
              </button>
            </div>
            <div className="bren-meta">
              <span id={`stren-${st.id}`} className="err" role="alert">
                {nameErr}
              </span>
              <span className={`tnum ${edit.trim().length > NAME_MAX ? 'bad' : ''}`}>
                {edit.trim().length}/{NAME_MAX}
              </span>
            </div>
            <div className="bren-meta" style={{ marginTop: 1 }}>
              <span>
                Enter guarda · Esc cancela · clave interna <code>{st.key}</code>
              </span>
            </div>
          </>
        ) : (
          <div className="between" style={{ alignItems: 'flex-start' }}>
            <span className="bname" style={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
              <b title={st.name} className="ell">
                {st.name}
              </b>
              {editable ? (
                <button className="bren" onClick={() => setEdit(st.name)} aria-label={`Editar el nombre de la etapa ${st.name}`} title="Editar nombre">
                  <Icon name="edit" size="xs" />
                </button>
              ) : null}
              <Link className="bren" href={`/inbox?vertical=${st.pipeline.vertical}&stage=${st.id}`} aria-label={`Ver ${st.name} en el Inbox`} title="Ver en el Inbox">
                <Icon name="inbox" size="xs" />
              </Link>
            </span>
            <span className={`pill ${st.kind === 'lost' ? 'bad' : term ? 'ok' : ''} tnum`} style={{ flex: 'none' }}>
              {fmt(n)}
            </span>
          </div>
        )}
        <div className="bsub">
          {term ? (
            <span>Últimos 30 días</span>
          ) : oldest != null ? (
            <span title="Tiempo de la conversación más antigua en la etapa">
              <Icon name="clock" size="xs" /> más antigua {waitTxt(oldest)}
            </span>
          ) : (
            <span>Sin conversaciones</span>
          )}
          {count?.ai_count ? <span> · {fmt(Number(count.ai_count))} con IA</span> : null}
          {count?.waiting_count ? <span className="bwait"> · {fmt(Number(count.waiting_count))} {Number(count.waiting_count) === 1 ? 'espera' : 'esperan'} asesor</span> : null}
        </div>
      </header>
      <div className="bcards">
        {colErr ? <ErrorState compact error={colErr} onRetry={reloadCol} /> : null}
        {isLoading ? <Loading inline label="Cargando…" /> : null}
        {!isLoading && !colErr && !items.length ? (
          <div className="faint" style={{ fontSize: 12, textAlign: 'center', padding: '16px 4px' }}>
            Sin tarjetas
          </div>
        ) : null}
        {items.map((c) => {
          const age = minutesSince(c.stage_entered_at, now || undefined);
          const nm = contactLabel(c);
          const owner = names(c.assignee_user_id);
          const awaiting = awaitingAdvisor(c);
          const wait = awaiting ? minutesSince(c.last_inbound_at, now || undefined) : 0;
          return (
            <article
              key={c.id}
              className={`kcard ${awaiting ? 'await' : ''}`}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', c.id);
                (e.currentTarget as HTMLElement).classList.add('dragging');
                props.onDragStart(c);
              }}
              onDragEnd={(e) => (e.currentTarget as HTMLElement).classList.remove('dragging')}
            >
              {/* a real link over the card: right click → «Abrir en pestaña nueva», Ctrl/⌘/middle click too (msg 5077) */}
              <Link className="kopen" href={`/inbox?c=${c.id}`} prefetch={false} draggable={false} aria-label={`Abrir ${nm} · ${intentLabel(c.intent)}`} />
              <div className="kc1">
                <Chan kind={c.channel_kind} />
                <b className="ell">{nm}</b>
                <BrandTag brand={c.brand} />
                <span className="kmenu" onClick={(e) => e.stopPropagation()}>
                  <Menu
                    label={`Mover ${nm} a otra etapa`}
                    align="right"
                    button={
                      <button className="kmove" aria-label={`Mover ${nm} a otra etapa`}>
                        <Icon name="more" size="sm" />
                      </button>
                    }
                  >
                    {(close) => (
                      <>
                        <div className="pg">Mover a</div>
                        {siblings
                          .filter((x) => x.id !== st.id)
                          .map((x) => (
                            <button
                              key={x.id}
                              className="po"
                              onClick={() => {
                                close();
                                props.onMoveTo(c, x);
                              }}
                            >
                              {x.name}
                            </button>
                          ))}
                      </>
                    )}
                  </Menu>
                </span>
              </div>
              <div className="kc2">
                <span className="ell">{c.intent ? intentLabel(c.intent) : (c.summary ?? `Conversación #${c.number}`)}</span>
              </div>
              {cashea.get(c.id) ? <CasheaChip k={cashea.get(c.id)!} /> : null}
              {c.labels?.length ? (
                <div className="kc2">
                  <ConvLabels labels={c.labels} byKey={labelByKey} />
                </div>
              ) : null}
              {awaiting ? (
                <div className="kwait" title={aiCovering(c) ? 'La IA responde mientras tanto' : undefined}>
                  <span className={`sla ${wait >= 30 ? 'late' : 'warn'}`}>
                    <Icon name="clock" size="xs" />
                    Espera asesor{wait >= 1 ? ` · ${waitTxt(wait)}` : ''}
                  </span>
                </div>
              ) : null}
              <div className="kc3">
                <span className={`age a${ageBucket(age)}`} title="Tiempo en la etapa">
                  <Icon name="clock" size="xs" />
                  {waitTxt(age)}
                </span>
                <span className="sp" />
                <AssigneeChip assigneeId={c.assignee_user_id} name={owner} viewerId={s.userId} ai={c.handled_by === 'ai'} />
              </div>
            </article>
          );
        })}
        {hasMore ? (
          <button className="btn sm ghost" style={{ width: '100%', justifyContent: 'center' }} onClick={loadMore} disabled={loadingMore}>
            {loadingMore ? 'Cargando…' : n > items.length ? `Ver ${fmt(Math.min(8, n - items.length))} más de ${fmt(n - items.length)}` : 'Ver más'}
          </button>
        ) : null}
      </div>
    </section>
  );
}

// Cashea order of the card (0467): status from the local copy of Cashea; red when Odoo and Cashea disagree.
const CASHEA_STATUS: Record<string, string> = { OPEN: 'abierta', IN_PROGRESS: 'en proceso', CANCELLED: 'anulada', CLOSED: 'cerrada' };
const CASHEA_WHO: Record<string, string> = { MERCHANT_WEB: 'la tienda', USER: 'el cliente', CHECKOUT: 'Cashea' };
const ODOO_STATE: Record<string, string> = { draft: 'borrador', sent: 'cotización', sale: 'confirmado', done: 'bloqueado', cancel: 'cancelado' };
function CasheaChip({ k }: { k: CardCashea }) {
  const cancelled = k.status === 'CANCELLED';
  const liveCashea = k.status === 'OPEN' || k.status === 'IN_PROGRESS';
  const mismatch = k.odoo_state
    ? cancelled && k.odoo_state !== 'cancel'
      ? 'anulada · sigue activa en Odoo'
      : liveCashea && k.odoo_state === 'cancel'
        ? 'activa · cancelada en Odoo'
        : null
    : null;
  const label = cancelled
    ? 'anulada'
    : k.delivery_status === 'DELIVERED'
      ? 'entregada'
      : k.status === 'CLOSED'
        ? 'cerrada'
        : liveCashea && k.delivery_status === 'TO_DELIVER'
          ? 'por entregar'
          : (CASHEA_STATUS[k.status ?? ''] ?? (k.status ?? '').toLowerCase());
  const who = cancelled ? CASHEA_WHO[k.cancellation_origin ?? ''] : null;
  const title = [
    `Orden de Cashea ${k.order_id}: ${CASHEA_STATUS[k.status ?? ''] ?? k.status ?? '—'}${k.delivery_status ? ` · ${k.delivery_status === 'DELIVERED' ? 'entregada' : 'por entregar'}` : ''}`,
    who ? `La anuló ${who}` : null,
    k.odoo_ref ? `Odoo ${k.odoo_ref}: ${ODOO_STATE[k.odoo_state ?? ''] ?? k.odoo_state ?? '—'}` : null,
    mismatch ? `Ojo: ${mismatch}` : null,
    k.orders > 1 ? `${k.orders} órdenes de Cashea en la conversación; se muestra la activa` : null,
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <div className={`kcash ${mismatch || cancelled ? 'bad' : label === 'entregada' || label === 'cerrada' ? 'ok' : ''}`} title={title} data-testid="card-cashea">
      {mismatch ? <Icon name="alert" size="xs" /> : null}
      <b>Cashea</b>
      <span className="ell">{mismatch ?? `${label}${who ? ` por ${who}` : ''}`}</span>
    </div>
  );
}

// ======================= EMBUDO =======================
function FunnelSvg({ data, compact }: { data: [string, number][]; compact?: boolean }) {
  const W = compact ? 560 : 760,
    H = compact ? 150 : 250,
    n = data.length,
    cw = W / Math.max(1, n),
    top = compact ? 34 : 52,
    bh = H - top - (compact ? 22 : 40),
    bw = cw * (compact ? 0.5 : 0.44);
  const max = Math.max(1, data[0]?.[1] ?? 1);
  const cy = top + bh / 2;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Embudo: ${data.map(([l, v]) => `${l} ${fmt(v)}`).join(', ')}`}>
      {data.map(([l, v], i) => {
        const h = Math.max(4, (v / max) * bh),
          x = i * cw + (cw - bw) / 2,
          y = cy - h / 2;
        const next = data[i + 1];
        const h2 = next ? Math.max(4, (next[1] / max) * bh) : 0;
        const x2 = (i + 1) * cw + (cw - bw) / 2;
        return (
          <g key={l + i}>
            {next ? (
              <>
                <polygon points={`${x + bw},${y} ${x2},${cy - h2 / 2} ${x2},${cy + h2 / 2} ${x + bw},${y + h}`} fill="var(--s1)" opacity=".14" />
                <text x={(x + bw + x2) / 2} y={cy + 4} textAnchor="middle" style={{ fontSize: compact ? 10 : 11, fontWeight: 700, fill: 'var(--text)' }}>
                  {v ? `${fmt((next[1] / v) * 100, 1)} %` : '—'}
                </text>
              </>
            ) : null}
            <rect x={x} y={y} width={bw} height={h} rx={4} fill="var(--s1)">
              <title>{`${l}: ${fmt(v)} conversaciones · ${fmt((v / max) * 100, 1)} % del total`}</title>
            </rect>
            <text x={i * cw + cw / 2} y={compact ? 12 : 16} textAnchor="middle" style={{ fontSize: compact ? 10.5 : 12, fontWeight: 600, fill: 'var(--text)' }}>
              {compact && l.length > 16 ? l.slice(0, 15) + '…' : l}
            </text>
            <text x={i * cw + cw / 2} y={compact ? 26 : 38} textAnchor="middle" style={{ fontSize: compact ? 12 : 17, fontWeight: 700, fill: 'var(--text)' }}>
              {fmt(v)}
            </text>
            {!compact ? (
              <text x={i * cw + cw / 2} y={H - 12} textAnchor="middle">
                {fmt((v / max) * 100, 1)} % del total
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

function Funnel({ vertical }: { vertical: Vertical }) {
  const s = useSession();
  const [days, setDays] = useState(30);
  const [table, setTable] = useState(false);
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  useEffect(() => {
    const to = new Date();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the period is computed from the clock after mount
    setRange({ from: new Date(to.getTime() - days * 86400000).toISOString(), to: to.toISOString() });
  }, [days]);
  const data = useAsync(() => fetchFunnel(s.country, s.brand, vertical, range!.from, range!.to), [s.country, s.brand, vertical, range?.from], null, !!range);
  const rows = (data.data?.stages ?? []).filter((r) => r.kind !== 'lost');
  const lostRow = (data.data?.stages ?? []).find((r) => r.kind === 'lost');
  const series: [string, number][] = rows.map((r) => [r.stage_name, Number(r.reached)]);
  const won = rows.filter((r) => r.kind === 'won' || r.kind === 'closed');
  const wonAi = won.reduce((a, r) => a + Number(r.reached_by_ai), 0);
  const wonUser = won.reduce((a, r) => a + Number(r.reached_by_user), 0);
  const wonRule = won.reduce((a, r) => a + Number(r.reached_by_rule), 0);
  const totalLost = (data.data?.lost ?? []).reduce((a, r) => a + Number(r.n), 0);
  const maxLost = Math.max(1, ...(data.data?.lost ?? []).map((r) => Number(r.n)));
  const first = series[0]?.[1] ?? 0;
  const wonN = won.reduce((a, r) => Math.max(a, Number(r.reached)), 0);

  return (
    <>
      <div className="row" style={{ gap: 10, marginBottom: 12 }}>
        <div className="seg" role="group" aria-label="Periodo">
          {[7, 30, 90].map((d) => (
            <button key={d} aria-pressed={days === d} onClick={() => setDays(d)}>
              {d} días
            </button>
          ))}
        </div>
        <span className="faint" style={{ fontSize: 12 }}>
          Conversaciones de {VERTICAL_LABEL[vertical]} creadas en el periodo, por la etapa más avanzada que alcanzaron.
        </span>
      </div>
      {data.error ? <ErrorState error={`No se pudo calcular el embudo: ${data.error}`} onRetry={data.reload} /> : null}
      {data.loading ? <Loading label="Calculando embudo…" /> : null}
      {!data.loading && !data.error && !first ? (
        <div className="card">
          <Empty icon="funnel" title="Sin conversaciones en este periodo">
            El embudo se calcula desde el historial de etapas (stage_events). Aparecerá cuando haya conversaciones de {VERTICAL_LABEL[vertical]}.
          </Empty>
        </div>
      ) : null}
      {!data.loading && first ? (
        <div className="grid split-m" style={{ gridTemplateColumns: 'minmax(0,1.75fr) minmax(0,1fr)', alignItems: 'start' }}>
          <section className="card pad chart">
            <div className="between" style={{ marginBottom: 6 }}>
              <div>
                <h3>
                  Embudo de {VERTICAL_LABEL[vertical]} · últimos {days} días
                </h3>
                <div className="faint" style={{ fontSize: 12 }}>
                  Entre etapas, % de conversión
                </div>
              </div>
              <button className="btn xs" onClick={() => setTable((t) => !t)}>
                {table ? 'Ver gráfico' : 'Ver tabla'}
              </button>
            </div>
            {table ? (
              <table className="t" style={{ marginTop: 8 }}>
                <thead>
                  <tr>
                    <th>Etapa</th>
                    <th className="r">Conversaciones</th>
                    <th className="r">% del total</th>
                    <th className="r">Desde la anterior</th>
                    <th className="r">Movió la IA</th>
                    <th className="r">Movió una regla</th>
                    <th className="r">Movió una persona</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={r.stage_id} style={{ cursor: 'default' }}>
                      <td>{r.stage_name}</td>
                      <td className="r tnum">{fmt(Number(r.reached))}</td>
                      <td className="r tnum">{fmt((Number(r.reached) / first) * 100, 1)} %</td>
                      <td className="r tnum">{i && Number(rows[i - 1].reached) ? `${fmt((Number(r.reached) / Number(rows[i - 1].reached)) * 100, 1)} %` : '—'}</td>
                      <td className="r tnum">{fmt(Number(r.reached_by_ai))}</td>
                      <td className="r tnum">{fmt(Number(r.reached_by_rule))}</td>
                      <td className="r tnum">{fmt(Number(r.reached_by_user))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <FunnelSvg data={series} />
            )}
            <div className="row wrap" style={{ gap: 18, marginTop: 10, fontSize: 12.5 }}>
              {won.length ? (
                <span>
                  <b className="tnum">{fmt((wonN / first) * 100, 1)} %</b> <span className="muted">conversión total</span>
                </span>
              ) : null}
              {lostRow ? (
                <span>
                  <b className="tnum">{fmt(Number(lostRow.reached))}</b> <span className="muted">{lostRow.stage_name.toLowerCase()}</span>
                </span>
              ) : null}
            </div>
          </section>
          <div className="stack">
            <section className="card pad chart">
              <h3>Motivos de pérdida</h3>
              <div className="faint" style={{ fontSize: 12, marginBottom: 10 }}>
                {fmt(totalLost)} conversaciones perdidas
              </div>
              {(data.data?.lost ?? []).length ? (
                data.data!.lost.map((r) => (
                  <div className="hbar" key={r.reason} title={`${r.reason}: ${fmt(Number(r.n))}`}>
                    <span className="lb">{r.reason}</span>
                    <span className="tr">
                      <i style={{ width: `${(Number(r.n) / maxLost) * 100}%`, background: 'var(--s2)' }} />
                    </span>
                    <span className="vl">{fmt(Number(r.n))}</span>
                  </div>
                ))
              ) : (
                <div className="faint" style={{ fontSize: 12.5 }}>
                  Sin pérdidas registradas en el periodo.
                </div>
              )}
            </section>
            <section className="card pad chart">
              <h3>IA vs. humano</h3>
              <div className="faint" style={{ fontSize: 12, marginBottom: 10 }}>
                Quién llevó la conversación al cierre ganado
              </div>
              <div className="legend" style={{ marginBottom: 8 }}>
                <span>
                  <i style={{ background: 'var(--s1)' }} />
                  IA
                </span>
                <span>
                  <i style={{ background: 'var(--s3)' }} />
                  Regla
                </span>
                <span>
                  <i style={{ background: 'var(--s2)' }} />
                  Persona
                </span>
              </div>
              {(
                [
                  ['IA', wonAi, 'var(--s1)'],
                  ['Regla', wonRule, 'var(--s3)'],
                  ['Persona', wonUser, 'var(--s2)'],
                ] as [string, number, string][]
              ).map(([l, v, c]) => (
                <div className="hbar" style={{ gridTemplateColumns: '70px 1fr 56px' }} key={l}>
                  <span className="lb">{l}</span>
                  <span className="tr">
                    <i style={{ width: `${(v / Math.max(1, wonAi + wonRule + wonUser)) * 100}%`, background: c }} />
                  </span>
                  <span className="vl">{fmt(v)}</span>
                </div>
              ))}
              <p className="faint" style={{ fontSize: 11.5, margin: '8px 0 0' }}>
                «Regla» incluye la detección de pedido en Shopify del mismo teléfono o correo en 7 días.
              </p>
            </section>
          </div>
        </div>
      ) : null}
    </>
  );
}
