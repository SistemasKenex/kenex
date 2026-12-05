'use client';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { Avatar, Chan, ErrorState, Loading, Modal, Vert, useToast } from '../ui';
import { MessageItem } from './MessageItem';
import { useSession } from '@/lib/session';
import { useAsync, useNow } from '@/lib/hooks';
import { useMessageBroadcast } from '@/lib/realtime';
import { useNames } from '@/lib/data/profiles';
import {
  addNote,
  fetchConversation,
  fetchLatestHandoff,
  fetchMediaFor,
  fetchMessages,
  fetchNewerMessages,
  moveStage,
  releaseToAi,
  sendReply,
  setStatus,
  takeConversation,
  type MsgCursor,
} from '@/lib/data/conversations';
import type { StageWithPipeline } from '@/lib/data/stages';
import { dateLabel, errMsg, minutesSince, waitTxt } from '@/lib/format';
import { brandLabel, CHANNEL_LABEL, LOST_REASONS, STATUS_LABEL } from '@/lib/labels';
import type { ConversationListItem, Media, Message } from '@/lib/types';

interface Props {
  conv: ConversationListItem;
  stages: StageWithPipeline[];
  onChanged: (patch: Partial<ConversationListItem>) => void;
}

export function Thread({ conv, stages, onChanged }: Props) {
  const s = useSession();
  const toast = useToast();
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [media, setMedia] = useState<Record<string, Media>>({});
  const [cursor, setCursor] = useState<MsgCursor | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'reply' | 'note'>('reply');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stageMove, setStageMove] = useState<StageWithPipeline | null>(null);
  const [lostReason, setLostReason] = useState(LOST_REASONS[0]);
  const scroller = useRef<HTMLDivElement>(null);
  const stickBottom = useRef(true);

  const handoff = useAsync(() => fetchLatestHandoff(conv.id), [conv.id]);
  const names = useNames([...msgs.map((m) => (m.author_type === 'user' ? m.author_id : null)), conv.assignee_user_id], conv.country);

  const addMedia = async (ms: Message[]) => {
    const ids = ms.filter((m) => ['audio', 'image', 'video', 'document'].includes(m.kind)).map((m) => m.id);
    if (!ids.length) return;
    try {
      const rows = await fetchMediaFor(ids);
      setMedia((x) => ({ ...x, ...Object.fromEntries(rows.map((r) => [r.message_id, r])) }));
    } catch {
      /* media panel is best effort */
    }
  };

  useEffect(() => {
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset when the conversation changes
    setLoading(true);
    setError(null);
    setMsgs([]);
    setCursor(null);
    stickBottom.current = true;
    fetchMessages(conv.id, null)
      .then((p) => {
        if (!live) return;
        setMsgs(p.rows);
        setCursor(p.next);
        addMedia(p.rows);
      })
      .catch((e) => live && setError(errMsg(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [conv.id]);

  const mergeMsgs = (incoming: Message[]) => {
    if (!incoming.length) return;
    setMsgs((list) => {
      const out = list.slice();
      for (const m of incoming) {
        const i = out.findIndex((x) => x.id === m.id || (m.client_msg_id && x.client_msg_id === m.client_msg_id));
        if (i >= 0) out[i] = { ...out[i], ...m };
        else out.push(m);
      }
      return out.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1));
    });
  };
  const msgsRef = useRef<Message[]>([]);
  useEffect(() => {
    msgsRef.current = msgs;
  }, [msgs]);
  // Catch-up: everything since the newest message we have. Live path = broadcast on conversation:<id> (below);
  // backups = the conversations UPDATE fired by the messages trigger and a slow poll.
  const catchUp = useCallback(async () => {
    const list = msgsRef.current;
    const newest = list[list.length - 1]?.created_at ?? new Date(Date.now() - 86400000).toISOString();
    try {
      const rows = await fetchNewerMessages(conv.id, newest);
      mergeMsgs(rows);
      addMedia(rows.filter((r) => !list.some((x) => x.id === r.id)));
    } catch {
      /* next signal retries */
    }
  }, [conv.id]);
  const lastSignal = `${conv.last_message_at ?? ''}|${conv.updated_at ?? ''}`;
  const firstSignal = useRef(lastSignal);
  useEffect(() => {
    if (lastSignal === firstSignal.current) return;
    catchUp();
  }, [lastSignal, catchUp]);
  useEffect(() => {
    const t = setInterval(() => !document.hidden && catchUp(), 60000);
    return () => clearInterval(t);
  }, [catchUp]);

  // Live messages (notes of other people included): private broadcast with the full row (0017).
  const rtMsgs = useMessageBroadcast([`conversation:${conv.id}`], (b) => {
    const { op, ...row } = b;
    const m = row as unknown as Message;
    if (!m.id || m.conversation_id !== conv.id) return;
    mergeMsgs([m]);
    if (op === 'INSERT') addMedia([m]);
  });

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stickBottom.current) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  const loadOlder = async () => {
    if (!cursor || loadingOlder) return;
    const el = scroller.current;
    const prevH = el?.scrollHeight ?? 0;
    setLoadingOlder(true);
    stickBottom.current = false;
    try {
      const p = await fetchMessages(conv.id, cursor);
      setMsgs((x) => [...p.rows, ...x]);
      setCursor(p.next);
      addMedia(p.rows);
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - prevH;
      });
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setLoadingOlder(false);
    }
  };

  // ---------- stages of this conversation's vertical ----------
  const vstages = useMemo(() => stages.filter((x) => x.pipeline.vertical === conv.vertical).sort((a, b) => a.position - b.position), [stages, conv.vertical]);
  const mainStages = vstages.filter((x) => x.kind !== 'lost');
  const lostStage = vstages.find((x) => x.kind === 'lost');
  const cur = vstages.find((x) => x.id === conv.stage_id) ?? null;
  const curIdx = cur ? (cur.kind === 'lost' ? mainStages.length : mainStages.findIndex((x) => x.id === cur.id)) : -1;

  const doMove = async () => {
    if (!stageMove) return;
    setBusy(true);
    try {
      await moveStage(conv.id, stageMove.key, stageMove.kind === 'lost' ? lostReason : null);
      onChanged({ stage_id: stageMove.id, stage_entered_at: new Date().toISOString() });
      toast(`Movida a «${stageMove.name}» · registrado`);
      setStageMove(null);
    } catch (e) {
      toast(`No se pudo mover: ${errMsg(e)}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  // ---------- actions ----------
  const act = async (fn: () => Promise<void>, patch: Partial<ConversationListItem>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      // Server truth after RPCs (take/reassign set several columns); the optimistic patch is the fallback.
      const fresh = await fetchConversation(conv.id).catch(() => null);
      onChanged(fresh ? { ...patch, ...fresh, contact: fresh.contact ?? conv.contact } : patch);
      toast(ok);
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  const take = () =>
    s.userId && act(() => takeConversation(conv.id), { handled_by: 'human', ai_paused: true, assignee_user_id: s.userId, status: 'open' }, 'Tomaste la conversación · la IA queda en pausa');
  const giveBack = () => act(() => releaseToAi(conv.id), { handled_by: 'ai', ai_paused: false }, 'Devuelta a la IA');
  const resolve = () =>
    act(() => setStatus(conv.id, conv.status === 'resolved' ? 'open' : 'resolved'), { status: conv.status === 'resolved' ? 'open' : 'resolved' }, conv.status === 'resolved' ? 'Conversación reabierta' : 'Conversación resuelta');

  const send = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    try {
      if (mode === 'note') {
        if (!s.userId) throw new Error('Sin sesión');
        await addNote(conv, s.userId, t);
      } else await sendReply(conv.id, t);
      setText('');
      stickBottom.current = true;
      catchUp();
    } catch (e) {
      toast(`${mode === 'note' ? 'No se guardó la nota' : 'No se envió'}: ${errMsg(e)}`, 'err');
    } finally {
      setSending(false);
    }
  };

  const aiHandling = conv.handled_by === 'ai' && !conv.ai_paused;
  const mine = conv.assignee_user_id === s.userId;
  const now = useNow(30000);
  const waitMin = now ? minutesSince(conv.last_inbound_at, now) : 0;
  const windowOpen = conv.channel_kind === 'webchat' || !conv.window_expires_at || new Date(conv.window_expires_at).getTime() > now;
  const winLeftMin = conv.window_expires_at && now ? Math.max(0, Math.round((new Date(conv.window_expires_at).getTime() - now) / 60000)) : null;
  const name = conv.contact?.name || conv.contact?.phone_e164 || `Conversación #${conv.number}`;
  const assigneeName = names(conv.assignee_user_id);

  // Day separators
  const items: ({ day: string } | { m: Message })[] = [];
  let lastDay = '';
  for (const m of msgs) {
    const d = dateLabel(m.created_at);
    if (d !== lastDay) {
      items.push({ day: d });
      lastDay = d;
    }
    items.push({ m });
  }

  return (
    <>
      <div className="th-h" data-rt={rtMsgs}>
        <Avatar name={name} />
        <div className="t">
          <div className="n">
            <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
            <span className="faint tnum" style={{ fontWeight: 500, fontSize: 12.5 }}>
              #{conv.number}
            </span>
          </div>
          <div className="s" style={{ flexWrap: 'nowrap' }}>
            <Chan kind={conv.channel_kind} />
            <span className="tnum" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
              {CHANNEL_LABEL[conv.channel_kind]} · {brandLabel(conv.brand)} {conv.country}
              {conv.contact?.phone_e164 ? ` · ${conv.contact.phone_e164}` : ''}
            </span>
          </div>
          <div className="s" style={{ marginTop: 4 }}>
            <Vert v={conv.vertical} />
            {conv.intent ? (
              <span className="pill" style={{ height: 18 }}>
                {conv.intent}
              </span>
            ) : null}
            <span className={`pill ${conv.status === 'resolved' ? 'ok' : conv.status === 'pending' ? 'warn' : ''}`} style={{ height: 18 }}>
              {STATUS_LABEL[conv.status]}
            </span>
          </div>
        </div>
        <div className="acts">
          {conv.assignee_user_id ? (
            <span className="btn sm" style={{ cursor: 'default' }} title="Asignada a">
              <Avatar name={assigneeName ?? '?'} size="xs" />
              <span>{mine ? 'Tú' : (assigneeName ?? 'Asignada').split(' ')[0]}</span>
            </span>
          ) : null}
          <button className="btn sm" onClick={resolve} disabled={busy} title={conv.status === 'resolved' ? 'Reabrir' : 'Resolver'}>
            <Icon name={conv.status === 'resolved' ? 'undo' : 'done'} size="sm" />
            {conv.status === 'resolved' ? 'Reabrir' : 'Resolver'}
          </button>
        </div>
      </div>

      {conv.vertical && vstages.length ? (
        <div className="stepbar">
          <div className="sbh">
            <span className="eyebrow" style={{ flex: 'none' }}>
              Etapa
            </span>
            <b>{cur ? cur.name : 'Sin etapa'}</b>
            <span className="sp" />
            {lostStage ? (
              <button className="btn xs ghost danger" onClick={() => setStageMove(lostStage)} disabled={cur?.id === lostStage.id}>
                {cur?.id === lostStage.id ? lostStage.name : `Marcar ${lostStage.name.toLowerCase()}`}
              </button>
            ) : null}
          </div>
          <ol className="steps" aria-label={`Etapa de la conversación: ${cur?.name ?? 'sin etapa'}`}>
            {mainStages.map((st, i) => {
              const cls = i < curIdx ? 'done' : i === curIdx ? 'cur' : '';
              return (
                <li key={st.id} className={cls}>
                  <button title={`${st.name} · clave ${st.key}`} aria-current={i === curIdx ? 'step' : undefined} onClick={() => (st.id === cur?.id ? toast(`Ya está en «${st.name}»`) : setStageMove(st))}>
                    <span className="dt">{i < curIdx ? <Icon name="check" size="xs" /> : null}</span>
                    <span className="lb">{st.name}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}

      {aiHandling ? (
        <div className="banner ai" role="status">
          <span className="ico">
            <Icon name="spark" size="sm" />
          </span>
          <span>
            <b>La IA está atendiendo</b>
            {conv.cost_ai_usd ? ` · costo IA US$ ${conv.cost_ai_usd.toFixed(4)}` : ''}
          </span>
          <span className="sp" />
          <button className="btn sm pri" onClick={take} disabled={busy}>
            <Icon name="hand" size="sm" />
            Tomar conversación
          </button>
        </div>
      ) : conv.handled_by === 'human' && mine ? (
        <div className="banner human" role="status">
          <Icon name="user" />
          <span>
            <b>Atiendes tú.</b> La IA está en pausa en esta conversación.
          </span>
          <span className="sp" />
          <button className="btn sm ai" onClick={giveBack} disabled={busy}>
            <Icon name="spark" size="sm" />
            Devolver a la IA
          </button>
        </div>
      ) : conv.handled_by === 'human' && conv.assignee_user_id ? (
        <div className="banner human" role="status">
          <Avatar name={assigneeName ?? '?'} size="xs" />
          <span>
            Atiende <b>{assigneeName ?? 'otro asesor'}</b> · la IA está en pausa
          </span>
          <span className="sp" />
          {s.canSupervise ? (
            <button className="btn sm" onClick={take} disabled={busy}>
              <Icon name="hand" size="sm" />
              Tomarla yo
            </button>
          ) : null}
        </div>
      ) : (
        <div className="banner win closed" role="status" style={{ background: 'var(--warn-bg)' }}>
          <Icon name="hand" />
          <span>
            <b>Esperando humano</b>
            {waitMin ? ` · el cliente espera hace ${waitTxt(waitMin)}` : ''}
            {handoff.data?.reason ? ` · motivo: ${handoff.data.reason}` : ''}
          </span>
          <span className="sp" />
          <button className="btn sm pri" onClick={take} disabled={busy}>
            <Icon name="hand" size="sm" />
            Tomar conversación
          </button>
        </div>
      )}
      {conv.channel_kind !== 'webchat' ? (
        windowOpen ? (
          <div className="banner win">
            <Icon name="clock" size="sm" />
            <span>
              Ventana de 24 h de {CHANNEL_LABEL[conv.channel_kind]} <b style={{ color: 'var(--ok)' }}>abierta</b>
              {winLeftMin != null ? (
                <>
                  {' '}
                  · quedan <b className="tnum">{waitTxt(winLeftMin)}</b>
                </>
              ) : null}
            </span>
            {winLeftMin != null ? (
              <span className="winbar" aria-hidden="true">
                <i style={{ width: `${Math.min(100, (winLeftMin / 1440) * 100)}%` }} />
              </span>
            ) : null}
            <span className="sp" />
          </div>
        ) : (
          <div className="banner win closed">
            <Icon name="alert" size="sm" />
            <span>
              Ventana de 24 h de {CHANNEL_LABEL[conv.channel_kind]} <b>cerrada</b>. Solo se puede enviar una <b>plantilla aprobada</b> (módulo de campañas).
            </span>
          </div>
        )
      ) : (
        <div className="banner win">
          <Icon name="web" size="sm" />
          <span>Chat web{conv.chat_link_id ? ' · llegó por un chat link' : ''}</span>
        </div>
      )}

      <div
        className="msgs"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        <div className="msgs-in">
          {handoff.data?.summary ? (
            <details className="pinned" open>
              <summary className="ph">
                <Icon name="pin" size="sm" />
                <span style={{ whiteSpace: 'nowrap' }}>Resumen del traspaso</span>
                <span className="pill ai" style={{ marginLeft: 'auto' }}>
                  <Icon name="spark" size="xs" />
                  IA
                </span>
                <Icon name="down" size="sm" className="chev" />
              </summary>
              <div style={{ fontSize: 13, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{handoff.data.summary}</div>
            </details>
          ) : null}
          {cursor ? (
            <div className="older">
              <button className="btn xs ghost" onClick={loadOlder} disabled={loadingOlder}>
                {loadingOlder ? 'Cargando…' : 'Ver mensajes anteriores'}
              </button>
            </div>
          ) : null}
          {loading ? <Loading label="Cargando mensajes…" /> : null}
          {error ? <ErrorState error={`No se pudieron cargar los mensajes: ${error}`} compact /> : null}
          {!loading && !error && !msgs.length ? <div className="faint" style={{ textAlign: 'center', padding: 30 }}>Sin mensajes todavía.</div> : null}
          {items.map((x, i) =>
            'day' in x ? (
              <div className="day" key={`d${i}`}>
                <span>{x.day}</span>
              </div>
            ) : (
              <MessageItem key={x.m.id} m={x.m} media={media[x.m.id]} authorName={x.m.author_type === 'user' ? names(x.m.author_id) : null} />
            ),
          )}
        </div>
      </div>

      {aiHandling ? (
        <div className="composer">
          <div className="cbox ro">
            <Icon name="eye" size="sm" />
            <span>
              La IA está atendiendo. Si la tomas, la IA queda en pausa y la conversación pasa a <b>Mías</b>. Puedes dejar una{' '}
              <button className="lnk" onClick={() => setMode('note')}>
                nota interna
              </button>
              .
            </span>
            <button className="btn sm pri" onClick={take} disabled={busy}>
              <Icon name="hand" size="sm" />
              Tomar
            </button>
          </div>
          {mode === 'note' ? <NoteBox text={text} setText={setText} onSend={send} sending={sending} /> : null}
        </div>
      ) : (
        <div className="composer">
          <div className="ctabs" role="tablist" aria-label="Modo del compositor">
            <button role="tab" aria-selected={mode === 'reply'} onClick={() => setMode('reply')} disabled={!windowOpen}>
              <Icon name="msg" size="xs" /> Responder
            </button>
            <button role="tab" className="note" aria-selected={mode === 'note'} onClick={() => setMode('note')}>
              <Icon name="note" size="xs" /> Nota interna
            </button>
            <span className="sp" />
            <span className="hints">
              <kbd>Ctrl</kbd>+<kbd>Enter</kbd> enviar
            </span>
          </div>
          <div className={`cbox ${mode === 'note' ? 'note' : ''}`}>
            <label className="sr" htmlFor="ta">
              {mode === 'note' ? 'Nota interna' : 'Respuesta'}
            </label>
            <textarea
              id="ta"
              rows={2}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder={
                mode === 'note'
                  ? 'Nota interna: solo la ve el equipo.'
                  : windowOpen
                    ? `Responder a ${name.split(' ')[0]} por ${CHANNEL_LABEL[conv.channel_kind]}…`
                    : 'La ventana de 24 h está cerrada: solo notas internas.'
              }
              disabled={mode === 'reply' && !windowOpen}
            />
            <div className="ctools">
              <span className="sp" />
              <button className={`btn sm ${mode === 'note' ? 'notebtn' : 'pri'}`} onClick={send} disabled={sending || !text.trim() || (mode === 'reply' && !windowOpen)}>
                <Icon name={mode === 'note' ? 'note' : 'send'} size="sm" />
                {sending ? 'Enviando…' : mode === 'note' ? 'Guardar nota' : 'Enviar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {stageMove ? (
        <Modal title="Cambiar etapa" onClose={() => setStageMove(null)}>
          <p style={{ margin: '0 0 12px', lineHeight: 1.7 }}>
            Mover <b>{name}</b> <span className="faint tnum">#{conv.number}</span> de <span className="pill">{cur?.name ?? 'Sin etapa'}</span> a{' '}
            <span className={`pill ${stageMove.kind === 'lost' ? 'bad' : 'pri'}`}>{stageMove.name}</span>
          </p>
          {stageMove.kind === 'lost' ? (
            <div className="fld">
              <label htmlFor="lostr">Motivo de pérdida</label>
              <select id="lostr" className="sel" value={lostReason} onChange={(e) => setLostReason(e.target.value)}>
                {LOST_REASONS.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </div>
          ) : null}
          <p className="faint" style={{ fontSize: 12, margin: '0 0 16px' }}>
            Queda en el historial con tu nombre y la hora. La IA verá la nueva etapa en su próximo turno.
          </p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setStageMove(null)}>
              Cancelar
            </button>
            <button className="btn pri" onClick={doMove} disabled={busy}>
              <Icon name="check" size="sm" />
              Mover
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

function NoteBox({ text, setText, onSend, sending }: { text: string; setText: (t: string) => void; onSend: () => void; sending: boolean }) {
  return (
    <div className="cbox note" style={{ marginTop: 8 }}>
      <textarea
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Nota interna: solo la ve el equipo."
        aria-label="Nota interna"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            onSend();
          }
        }}
      />
      <div className="ctools">
        <span className="sp" />
        <button className="btn sm notebtn" onClick={onSend} disabled={sending || !text.trim()}>
          <Icon name="note" size="sm" />
          Guardar nota
        </button>
      </div>
    </div>
  );
}
