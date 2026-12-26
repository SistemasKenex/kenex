'use client';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { Avatar, Chan, ErrorState, Loading, Modal, Vert, useToast } from '../ui';
import { MessageItem, ReplyQuote, replyRefOf, showMessage } from './MessageItem';
import { useSession } from '@/lib/session';
import { useAsync, useNow } from '@/lib/hooks';
import { useMessageBroadcast } from '@/lib/realtime';
import { useNames } from '@/lib/data/profiles';
import {
  addNote,
  fetchConversation,
  fetchUnanswered,
  type Unanswered,
  fetchLatestHandoff,
  fetchMediaFor,
  fetchMessages,
  fetchMessagesByIds,
  fetchContactCases,
  type CaseInfo,
  fetchNewerMessages,
  moveStage,
  reassignConversation,
  changeConversationBrand,
  releaseToAi,
  sendImageReply,
  sendReply,
  fetchConversationChannels,
  fetchFollowups,
  closeConversation,
  reopenConversation,
  takeConversation,
  type MsgCursor,
} from '@/lib/data/conversations';
import type { StageWithPipeline } from '@/lib/data/stages';
import { StagePicker } from './StagePicker';
import { SendTemplateModal } from './SendTemplate';
import { SnoozeModal, followupStatus } from './Snooze';
import { WonOrderModal } from './WonOrderModal';
import { LostReasonField, NoReplyModal } from './CloseGuards';
import { lostReasonReady } from '@/lib/lostReason';
import { needsOrder } from '@/lib/wonOrder';
import { AssigneePicker } from './AssigneePicker';
import { useQuickReplies } from './QuickReplies';
import { unfilledVariables } from '@/lib/quickReplies';
import { DictationButton } from './Dictation';
import { AttachmentTray, useAttachments } from './Attachments';
import { FILE_ACCEPT, fileKindOf } from '@/lib/attachments';
import { dateLabel, dateTime, errMsg, minutesSince, waitTxt } from '@/lib/format';

import { BRAND_LABEL, brandLabel, CHANNEL_LABEL, STATUS_LABEL, caseMotive, contactLabel, handoffReasonLabel, intentLabel } from '@/lib/labels';
import type { ConversationListItem, Media, Message } from '@/lib/types';

interface Props {
  conv: ConversationListItem;
  stages: StageWithPipeline[];
  onChanged: (patch: Partial<ConversationListItem>) => void;
  /** Phone layout: back to the conversation list. */
  onBack?: () => void;
  /** Tablet / phone layout: open the contact card sheet. */
  onOpenSide?: () => void;
}

/** The side panel asks the thread to scroll to a case of the same contact (detail = conversation id). */
export const GOTO_CASE_EVENT = 'kenex:goto-case';
export const gotoCase = (id: string) => window.dispatchEvent(new CustomEvent<string>(GOTO_CASE_EVENT, { detail: id }));

interface CaseSep {
  id: string;
  number: number;
  current: boolean;
  date: string;
  motive: string;
  who: string;
  status: string;
}
type CaseLike = Pick<CaseInfo, 'id' | 'number' | 'status' | 'created_at' | 'intent' | 'summary' | 'assignee_user_id' | 'handled_by' | 'handoff_reason'>;
/** What the separator before a case says: number, date, why, who attended and how it ended. */
function caseSep(c: CaseLike, current: boolean, names: (id: string | null | undefined) => string | null): CaseSep {
  return {
    id: c.id,
    number: c.number,
    current,
    date: dateTime(c.created_at),
    motive: caseMotive(c),
    who: names(c.assignee_user_id) ?? (c.handled_by === 'ai' ? 'Nova' : 'Sin asesor'),
    status: STATUS_LABEL[c.status] ?? c.status,
  };
}

export function Thread({ conv, stages, onChanged, onBack, onOpenSide }: Props) {
  const s = useSession();
  const toast = useToast();
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [media, setMedia] = useState<Record<string, Media>>({});
  const [cursor, setCursor] = useState<MsgCursor | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // One thread per customer (PEN-15679): once this case has no older messages, scrolling up goes on with the contact's
  // earlier cases (any channel), one page at a time: `pastIdx` = the case being paged, `pastCursor` = its oldest loaded.
  const cases = useAsync(() => (conv.contact_id ? fetchContactCases(conv.contact_id) : Promise.resolve([])), [conv.id], []);
  const pastCases = useMemo(() => (cases.data ?? []).filter((c) => c.id !== conv.id && c.created_at < conv.created_at), [cases.data, conv.id, conv.created_at]);
  const [pastIdx, setPastIdx] = useState(0);
  const [pastCursor, setPastCursor] = useState<MsgCursor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'reply' | 'note'>('reply');
  const [text, setText] = useState('');
  // 0548: the advisor answers a specific message (WhatsApp shows it quoted)
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const att = useAttachments(conv.channel_kind, (m) => toast(m, 'err'));
  const hasFiles = att.files.length > 0;
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [stageMove, setStageMove] = useState<StageWithPipeline | null>(null);
  const [lostReason, setLostReason] = useState('');
  // «Cerrar conversación» when the funnel has several closing stages (Ganada/Perdida…): which one, and the reason if lost
  const [closeAsk, setCloseAsk] = useState<StageWithPipeline | 'pick' | null>(null);
  // 0556: the last question has no answer: the case went to «Esperando al cliente»; closing anyway needs a second click
  const [waitAsk, setWaitAsk] = useState<{ stage: StageWithPipeline | null; hours: number } | null>(null);
  // 0611: «Ganada» without the order of the sale: assign it or close the case in another funnel
  const [orderAsk, setOrderAsk] = useState<StageWithPipeline | null>(null);
  // 0612: the customer wrote last and nobody answered: confirm before closing. `go` goes on with what the advisor asked.
  const [replyAsk, setReplyAsk] = useState<{ item: Unanswered; go: () => Promise<void> } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stickBottom = useRef(true);

  const handoff = useAsync(() => fetchLatestHandoff(conv.id), [conv.id]);
  const names = useNames([...msgs.map((m) => (m.author_type === 'user' ? m.author_id : null)), conv.assignee_user_id, ...pastCases.map((c) => c.assignee_user_id)], conv.country);

  const mediaRef = useRef<Record<string, Media>>({});
  useEffect(() => {
    mediaRef.current = media;
  }, [media]);
  // PEN-15622: processWhatsAppMedia inserts the media row BEFORE uploading to Storage (storage_path starts null),
  // so an image/video/document row with storage_path == null is still pending and MUST be re-fetched!
  const mediaNeedsRefresh = (m: Message, md: Media | undefined) => {
    if (!['audio', 'image', 'video', 'document'].includes(m.kind)) return false;
    const terminal = md?.stt_status === 'failed' || md?.stt_status === 'no_channel_token';
    if (!md) return true;
    if (!md.storage_path && !terminal) return true;
    if (m.kind === 'audio' && !md.transcript && !terminal) return true;
    return false;
  };
  // Media rows (and voice transcripts) can land after the message itself: re-read the recent ones still missing.
  const refreshPendingMedia = () => {
    const pending = msgsRef.current.filter((m) => mediaNeedsRefresh(m, mediaRef.current[m.id])).slice(-20);
    if (pending.length) addMedia(pending);
  };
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
    const timers: ReturnType<typeof setTimeout>[] = [];
    fetchMessages(conv.id, null)
      .then(async (p) => {
        if (!live) return;
        setMsgs(p.rows);
        setCursor(p.next);
        await addMedia(p.rows);
        if (!live) return;
        const freshPending = p.rows.filter(
          (m) => Date.now() - Date.parse(m.created_at) < 120_000 && mediaNeedsRefresh(m, mediaRef.current[m.id]),
        );
        if (freshPending.length) {
          for (const ms of [1500, 4000, 10000]) {
            timers.push(
              setTimeout(() => {
                if (!live) return;
                const still = freshPending.filter((m) => mediaNeedsRefresh(m, mediaRef.current[m.id]));
                if (still.length) addMedia(still);
              }, ms),
            );
          }
        }
      })
      .catch((e) => live && setError(errMsg(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
      for (const t of timers) clearTimeout(t);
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
      refreshPendingMedia();
    } catch {
      /* next signal retries */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- helpers read refs; only the conversation matters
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
    if (op === 'INSERT') {
      addMedia([m]);
      // The media row is created first with storage_path=null, then updated once uploaded to Storage:
      // keep retrying until storage_path (and transcript for audio) actually arrives.
      if (['audio', 'image', 'video', 'document'].includes(m.kind))
        for (const ms of [1000, 2500, 5000, 12000, 25000])
          setTimeout(() => mediaNeedsRefresh(m, mediaRef.current[m.id]) && addMedia([m]), ms);
    } else if (['audio', 'image', 'video', 'document'].includes(m.kind)) addMedia([m]); // e.g. transcript/storage ready
  });

  // Prepending older messages must not move what the advisor is reading: remember the height/offset before, restore after.
  const prependAnchor = useRef<{ h: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const a = prependAnchor.current;
    if (a) {
      prependAnchor.current = null;
      el.scrollTop = a.top + (el.scrollHeight - a.h);
    } else if (stickBottom.current) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  const nextPast = cursor ? null : (pastCases[pastIdx] ?? null);
  const loadOlder = async () => {
    if ((!cursor && !nextPast) || loadingOlder) return;
    const el = scroller.current;
    setLoadingOlder(true);
    stickBottom.current = false;
    try {
      const prevConv = cursor ? null : pastCases[pastIdx];
      if (!cursor && !prevConv) return;
      const p = await fetchMessages(prevConv ? prevConv.id : conv.id, prevConv ? pastCursor : cursor);
      if (el) prependAnchor.current = { h: el.scrollHeight, top: el.scrollTop };
      setMsgs((x) => [...p.rows, ...x]);
      if (!prevConv) setCursor(p.next);
      else if (p.next) setPastCursor(p.next);
      else {
        setPastIdx((i) => i + 1);
        setPastCursor(null);
      }
      addMedia(p.rows);
    } catch (e) {
      // a jump asks for the next page by itself: without this a failing connection would retry forever
      setJump(null);
      setJumpMsg(null);
      toast(errMsg(e), 'err');
    } finally {
      setLoadingOlder(false);
    }
  };

  // Scrolling to the top pages in the next older stretch by itself; the «Ver…» button stays as the keyboard fallback.
  const topRef = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  // PEN-15846: a quoted message that is not loaded yet (older, or from an earlier case): page back until it shows
  const [jumpMsg, setJumpMsg] = useState<Message | null>(null);
  useEffect(() => {
    const el = topRef.current;
    const root = scroller.current;
    if (!el || !root || loading || loadingOlder || jump || jumpMsg || cases.loading || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((e) => e[0]?.isIntersecting && loadOlder(), { root, rootMargin: '160px 0px 0px 0px' });
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadOlder reads exactly these paging states
  }, [loading, loadingOlder, cursor, pastIdx, pastCursor, nextPast?.id, msgs.length, jump, jumpMsg, cases.loading]);

  // The side panel asks to go to a case of this contact (event, since Thread and SidePanel are siblings).
  useEffect(() => {
    const h = (e: Event) => setJump((e as CustomEvent<string>).detail);
    window.addEventListener(GOTO_CASE_EVENT, h);
    return () => window.removeEventListener(GOTO_CASE_EVENT, h);
  }, []);
  useEffect(() => {
    if (!jump || loading || loadingOlder || cases.loading) return;
    const root = scroller.current;
    if (!root) return;
    const target = root.querySelector<HTMLElement>(`[data-case="${CSS.escape(jump)}"]`);
    if (target) {
      stickBottom.current = false;
      target.scrollIntoView({ block: 'start' });
      setFlash(jump);
      setJump(null);
      return;
    }
    const idx = pastCases.findIndex((c) => c.id === jump);
    if (jump === conv.id && !nextPast && !cursor) {
      // no earlier case shown: the current one is the whole thread
      stickBottom.current = true;
      root.scrollTop = root.scrollHeight;
      setJump(null);
    } else if (jump !== conv.id && (idx < 0 || idx < pastIdx)) {
      toast('Ese caso no tiene mensajes para mostrar.', 'err');
      setJump(null);
    } else {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the jump is a one-shot request: pages back until it shows
      loadOlder();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-check after every page that loads
  }, [jump, msgs, loading, loadingOlder, cases.loading, cursor, pastIdx]);
  const goToMessage = async (id: string) => {
    if (showMessage(id) || jumpMsg) return;
    try {
      const m = quoted[id] ?? (await fetchMessagesByIds([id]))[0];
      if (m && (m.conversation_id === conv.id || pastCases.some((c) => c.id === m.conversation_id))) setJumpMsg(m);
      else toast('Ese mensaje ya no está disponible.', 'err');
    } catch (e) {
      toast(errMsg(e), 'err');
    }
  };
  useEffect(() => {
    if (!jumpMsg || loading || loadingOlder || cases.loading) return;
    if (showMessage(jumpMsg.id)) {
      stickBottom.current = false;
      setJumpMsg(null);
    } else if (!cursor && !nextPast) {
      toast('Ese mensaje ya no está disponible.', 'err');
      setJumpMsg(null);
    } else {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the jump is a one-shot request: pages back until it shows
      loadOlder();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-check after every page that loads
  }, [jumpMsg, msgs, loading, loadingOlder, cases.loading, cursor, pastIdx]);
  // Quoted messages outside the loaded stretch: read once, so the quote shows its photo without scrolling up
  const [quoted, setQuoted] = useState<Record<string, Message>>({});
  const askedQuotes = useRef(new Set<string>());
  useEffect(() => {
    const have = new Set(msgs.map((m) => m.id));
    const missing = [...new Set(msgs.map((m) => replyRefOf(m.payload)?.id))].filter((id): id is string => !!id && !have.has(id) && !askedQuotes.current.has(id));
    if (!missing.length) return;
    missing.forEach((id) => askedQuotes.current.add(id));
    fetchMessagesByIds(missing)
      .then((rows) => {
        setQuoted((x) => ({ ...x, ...Object.fromEntries(rows.map((m) => [m.id, m])) }));
        addMedia(rows);
      })
      .catch(() => missing.forEach((id) => askedQuotes.current.delete(id))); // the quote keeps its text; asked again with the next messages
  }, [msgs]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 2000);
    return () => clearTimeout(t);
  }, [flash]);

  // ---------- stages of this conversation's vertical ----------
  const vstages = useMemo(() => stages.filter((x) => x.pipeline.vertical === conv.vertical).sort((a, b) => a.position - b.position), [stages, conv.vertical]);
  const cur = vstages.find((x) => x.id === conv.stage_id) ?? null;
  // stages of the other funnels, to move a lead that changed topic (Garantías → Ventas; 0451)
  const otherStages = useMemo(() => stages.filter((x) => x.pipeline.vertical !== conv.vertical).sort((a, b) => a.pipeline.name.localeCompare(b.pipeline.name) || a.position - b.position), [stages, conv.vertical]);
  // Pedidos · Respondida is where Nova closes (0469); a person closing a pedido closes it as Resuelta
  const closingStages = vstages.filter((x) => x.kind !== 'open' && !(x.pipeline.vertical === 'pedidos' && x.key === 'answered'));
  // move_stage itself checks visibility; the campaigns role does not work conversations.
  const canMoveStage = s.can('conversaciones', 'edit');
  const canClose = s.can('etapas', 'close');

  // Open/won stages move right away from the header picker; "lost" goes through the modal for the reason.
  const doMove = async (target: StageWithPipeline | null = stageMove, asked = false) => {
    if (!target) return;
    if (target.kind !== 'open' && target.pipeline.vertical === conv.vertical) {
      setStageMove(null);
      return closeWith(target, false);
    }
    setBusy(true);
    try {
      if (target.kind !== 'open' && !asked && (await askReply(() => doMove(target, true)))) return setStageMove(null);
      const otherFunnel = target.pipeline.vertical !== conv.vertical;
      await moveStage(conv.id, target.key, target.kind === 'lost' ? lostReasonReady(lostReason) : null, otherFunnel ? target.pipeline.vertical : null);
      // another funnel also changes vertical and queue: read the row back
      const fresh = otherFunnel ? await fetchConversation(conv.id).catch(() => null) : null;
      onChanged(fresh ? { ...fresh, contact: fresh.contact ?? conv.contact } : { stage_id: target.id, stage_entered_at: new Date().toISOString() });
      toast(otherFunnel ? `Movida a ${target.pipeline.name} · «${target.name}» · registrado` : `Movida a «${target.name}» · registrado`);
      setStageMove(null);
    } catch (e) {
      if (needsOrder(e)) {
        setStageMove(null);
        return setOrderAsk(target);
      }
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
  // Pass it to another advisor or back to the queue (admin/supervisor, or the advisor who holds it; 0445)
  const reassign = (userId: string | null, name: string | null) =>
    act(
      () => reassignConversation(conv.id, userId),
      { assignee_user_id: userId, handled_by: 'human' },
      userId ? (userId === s.userId ? 'Ahora la atiendes tú' : `Reasignada a ${name ?? 'otro asesor'}`) : 'Devuelta a la cola',
    );
  // 0502: a conversation of the other brand goes to that brand's round robin
  const toBrand = (brand: string, userId: string | null, name: string | null) =>
    act(
      () => changeConversationBrand(conv.id, brand, userId),
      { brand, assignee_user_id: userId, handled_by: 'human' },
      userId ? `Pasada a ${BRAND_LABEL[brand] ?? brand}: ahora la atiende ${name ?? 'esa persona'}` : `Pasada a ${BRAND_LABEL[brand] ?? brand}: el reparto la asigna`,
    );
  const giveBack = () => act(() => releaseToAi(conv.id), { handled_by: 'ai', ai_paused: false }, 'Devuelta a la IA');
  // «Cerrar conversación» (Gabriel, 6-dic; 0451): to the funnel's closing stage + resolved. «Reabrir» goes back.
  const forceClose = useRef(false); // the advisor already chose «Cerrar de todas formas»: the stage picker must not ask again
  // true: there is something unanswered and the dialog is open. If the check fails the advisor can still close.
  const askReply = async (go: () => Promise<void>): Promise<boolean> => {
    const [item] = await fetchUnanswered([conv.id]).catch(() => []);
    if (item) setReplyAsk({ item, go });
    return !!item;
  };
  const closeWith = async (stage: StageWithPipeline | null, force = forceClose.current, asked = false) => {
    forceClose.current = force;
    setBusy(true);
    try {
      if (!asked && (await askReply(() => closeWith(stage, force, true)))) return setCloseAsk(null);
      const { result: r, waitHours } = await closeConversation(conv.id, stage?.key ?? null, stage?.kind === 'lost' ? lostReasonReady(lostReason) : null, force);
      if (r === 'choose_stage') {
        setCloseAsk('pick');
        return;
      }
      const fresh = await fetchConversation(conv.id).catch(() => null);
      const patch: Partial<ConversationListItem> = { status: r === 'waiting' ? 'pending' : 'resolved' };
      onChanged(fresh ? { ...patch, ...fresh, contact: fresh.contact ?? conv.contact } : patch);
      setCloseAsk(null);
      if (r === 'waiting') {
        setWaitAsk({ stage, hours: waitHours });
        return;
      }
      setWaitAsk(null);
      setLostReason('');
      forceClose.current = false;
      toast(stage ? `Conversación cerrada · «${stage.name}»` : 'Conversación cerrada');
    } catch (e) {
      if (needsOrder(e)) {
        setCloseAsk(null);
        setWaitAsk(null);
        return setOrderAsk(stage);
      }
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  // The server decides: it asks which closing stage (several) or says the case waits for the customer (open question)
  const close = () => closeWith(null, false);
  const closeOrReopen = () => (conv.status === 'resolved' ? act(() => reopenConversation(conv.id), { status: 'open' }, 'Conversación reabierta') : close());
  // 0530: back to the open ones; the database cancels the pending follow-ups
  const reactivate = () => act(() => reopenConversation(conv.id), { status: 'open', snoozed_until: null }, 'Conversación reactivada · seguimientos cancelados');


  // ---------- replies (text, or files with an optional comment) ----------
  const attach = async (files: File[]) => {
    if (sending) return;
    if (await att.add(files)) setMode('reply');
  };
  const sendFiles = async (caption: string) => {
    setSending(true);
    const { sent, total, failed } = await att.sendAll(async (f, first, onProgress) => {
      await sendImageReply(conv.id, f.blob, first ? caption : '', f.pending, onProgress, f.kind, f.name, viaOther, first ? quoteId : null);
      if (first) {
        // the comment and the quote went with this one; what the advisor typed meanwhile stays
        setReplyTo(null);
        setText((x) => (x.trim() === caption ? '' : x));
      }
      stickBottom.current = true;
      catchUp();
    });
    setSending(false);
    if (failed) toast(`${total > 1 ? `Salieron ${sent} de ${total}. ` : ''}No se envió ${failed.file.name || 'el archivo'}: ${errMsg(failed.error)}`, 'err');
  };

  const send = async () => {
    const t = text.trim();
    const files = mode === 'reply' && hasFiles;
    if ((!t && !files) || sending) return;
    const unfilled = mode === 'reply' ? unfilledVariables(t) : [];
    if (unfilled.length) {
      toast(`Completa ${unfilled.map((k) => `{${k}}`).join(', ')} antes de enviar: el cliente lo vería tal cual`, 'err');
      return;
    }
    if (files) return sendFiles(t);
    setSending(true);
    try {
      if (mode === 'note') {
        if (!s.userId) throw new Error('Sin sesión');
        await addNote(conv, s.userId, t);
      } else {
        await sendReply(conv.id, t, viaOther, quoteId);
        setReplyTo(null);
        // the conversation goes to the top of the list right away (Gabriel, 9-dic); realtime confirms it after
        onChanged({ last_message_at: new Date().toISOString(), last_message_preview: t.slice(0, 140), last_message_author_type: 'user', last_message_direction: 'out' });
      }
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
  const [tplOpen, setTplOpen] = useState(false);
  // 0494: no customer message in the last 24 h (or never) = closed; only an approved template, until the customer writes again
  // 0507: the conversation may have used several channels; replies go through the customer's last one unless the advisor picks another
  const chans = useAsync(() => fetchConversationChannels(conv.id), [conv.id, conv.channel_kind], []);
  const [viaSel, setViaSel] = useState<{ id: string; ch: string; via: string } | null>(null);
  const via = viaSel && viaSel.id === conv.id && viaSel.ch === conv.channel_kind ? viaSel.via : conv.channel_kind;
  const viaOther = via !== conv.channel_kind ? via : null;
  const windowOpen =
    via === 'webchat' || (via !== conv.channel_kind ? true : !!conv.window_expires_at && new Date(conv.window_expires_at).getTime() > now);
  const winLeftMin = conv.window_expires_at && now ? Math.max(0, Math.round((new Date(conv.window_expires_at).getTime() - now) / 60000)) : null;
  const name = contactLabel(conv);
  const assigneeName = names(conv.assignee_user_id);
  // composer extras (0471): quick replies with «/» and live voice dictation (only the text is sent)
  const ta = useRef<HTMLTextAreaElement>(null);
  const [dictating, setDictating] = useState(false);
  const canWrite = !(mode === 'reply' && !windowOpen);
  // quoting needs the WhatsApp id of a message of this conversation, and a composer that can answer now
  const canQuote = (m: Message) => via === 'whatsapp' && windowOpen && !aiHandling && m.conversation_id === conv.id && !!m.external_id && !m.is_private;
  const quoteId = mode === 'reply' && replyTo ? replyTo.id : null;
  const startReply = (m: Message) => {
    setMode('reply');
    setReplyTo(m);
    requestAnimationFrame(() => ta.current?.focus());
  };
  const canTemplate = s.can('plantillas', 'send') && s.can('conversaciones', 'edit') && conv.channel_kind !== 'instagram';
  const [tplPick, setTplPick] = useState<string | null>(null);
  // 0530: «Posponer» with automatic follow-ups (WhatsApp, templates only)
  const canSnooze = canTemplate && conv.channel_kind === 'whatsapp' && (conv.status === 'open' || conv.status === 'pending');
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const followups = useAsync(() => fetchFollowups(conv.id), [conv.id, conv.status, conv.snoozed_until], [], conv.status === 'snoozed');
  const qr = useQuickReplies({ conv, text, setText, taRef: ta, enabled: canWrite && !dictating, onTemplate: canTemplate && mode === 'reply' ? (id) => (setTplPick(id), setTplOpen(true)) : undefined });

  // Quoted message resolved from what is loaded in the thread (the reply_to snapshot has no media)
  const quotedOf = (m: Message) => {
    const id = replyRefOf(m.payload)?.id;
    const q = id ? (msgById.get(id) ?? quoted[id]) : undefined;
    return q ? { m: q, media: media[q.id] } : undefined;
  };
  // Day separators
  const items: ({ day: string } | { chan: string } | { sep: CaseSep } | { m: Message; old: boolean })[] = [];
  let lastDay = '';
  let lastConv = '';
  // 0507: when the customer moved between channels, a line marks where each stretch starts
  const msgById = new Map(msgs.map((x) => [x.id, x]));
  const multiChan = new Set(msgs.map((m) => m.channel_kind).filter(Boolean)).size > 1;
  let lastChan = '';
  for (const m of msgs) {
    if (m.conversation_id !== lastConv) {
      const pi = pastCases.findIndex((x) => x.id === m.conversation_id);
      // a case gets its separator only once its first message is on screen (its pages load from the newest back)
      if (pi >= 0 && pi < pastIdx) items.push({ sep: caseSep(pastCases[pi], false, names) });
      else if (m.conversation_id === conv.id && lastConv && !cursor) {
        const mine = cases.data?.find((x) => x.id === conv.id);
        items.push({
          sep: caseSep({ ...conv, handoff_reason: mine?.handoff_reason ?? handoff.data?.reason ?? null }, true, names),
        });
      }
      lastConv = m.conversation_id;
      lastDay = '';
    }
    const d = dateLabel(m.created_at);
    if (d !== lastDay) {
      items.push({ day: d });
      lastDay = d;
    }
    if (multiChan && m.channel_kind && !m.is_private && m.channel_kind !== lastChan) {
      items.push({ chan: m.channel_kind });
      lastChan = m.channel_kind;
    }
    items.push({ m, old: m.conversation_id !== conv.id });
  }

  // Channel context folded into the status strip (one thin line); a closed 24 h window keeps its own warning.
  const chanInline =
    conv.channel_kind === 'webchat' ? (
      <span className="strip-chan" title={conv.chat_link_id ? 'Chat web · llegó por un chat link' : 'Chat web'}>
        <Icon name="web" size="xs" />
        Chat web{conv.chat_link_id ? ' · chat link' : ''}
      </span>
    ) : windowOpen ? (
      <span className="strip-chan" title={`Ventana de 24 h de ${CHANNEL_LABEL[conv.channel_kind]} abierta`}>
        <Icon name="clock" size="xs" />
        24 h <b style={{ color: 'var(--ok)' }}>abierta</b>
        {winLeftMin != null ? (
          <>
            {' '}
            · quedan <b className="tnum">{waitTxt(winLeftMin)}</b>
            <span className="winbar" aria-hidden="true">
              <i style={{ width: `${Math.min(100, (winLeftMin / 1440) * 100)}%` }} />
            </span>
          </>
        ) : null}
      </span>
    ) : null;

  return (
    <>
      <div className="th-h" data-rt={rtMsgs}>
        {onBack ? (
          <button type="button" className="iconbtn th-back" onClick={onBack} aria-label="Volver a la lista">
            <Icon name="arrow" size="lg" className="flip-x" />
          </button>
        ) : null}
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
                {intentLabel(conv.intent)}
              </span>
            ) : null}
            <span className={`pill ${conv.status === 'resolved' ? 'ok' : conv.status === 'pending' ? 'warn' : ''}`} style={{ height: 18 }}>
              {STATUS_LABEL[conv.status]}
            </span>
          </div>
        </div>
        <div className="acts">
          <AssigneePicker
            conversationId={conv.id}
            assigneeId={conv.assignee_user_id}
            assigneeName={assigneeName}
            mine={mine}
            canChange={s.can('conversaciones', 'assign') || mine}
            busy={busy}
            onPick={reassign}
            otherBrand={
              (s.can('conversaciones', 'assign') || mine) && conv.brand
                ? (Object.entries(BRAND_LABEL).filter(([k]) => k !== conv.brand).map(([key, name]) => ({ key, name }))[0] ?? null)
                : null
            }
            onBrand={toBrand}
          />
          {conv.vertical && vstages.length ? (
            <StagePicker stages={canClose ? vstages : vstages.filter((x) => x.kind === 'open' || x.id === cur?.id)} others={otherStages} current={cur} canMove={canMoveStage} busy={busy} onPick={(st) => (st.kind === 'lost' ? (setLostReason(''), setStageMove(st)) : doMove(st))} />
          ) : null}
          {canSnooze ? (
            <button className="btn sm" onClick={() => setSnoozeOpen(true)} disabled={busy} title="Posponer: sale de las abiertas y WhatsApp hace el seguimiento solo">
              <Icon name="snooze" size="sm" />
              Posponer
            </button>
          ) : null}
          {conv.status === 'snoozed' ? (
            <button className="btn sm" onClick={reactivate} disabled={busy} title="Reactivar: vuelve a las abiertas y cancela los seguimientos pendientes">
              <Icon name="undo" size="sm" />
              Reactivar
            </button>
          ) : null}
          {conv.status === 'resolved' || canClose ? (
          <button
            className="btn sm"
            onClick={closeOrReopen}
            disabled={busy}
            title={conv.status === 'resolved' ? 'Reabrir: vuelve a la etapa en la que estaba antes de cerrarla' : 'Cerrar: pasa a la etapa de cierre del embudo y sale de las abiertas'}
          >
            <Icon name={conv.status === 'resolved' ? 'undo' : 'done'} size="sm" />
            {conv.status === 'resolved' ? 'Reabrir' : 'Cerrar conversación'}
          </button>
          ) : null}
          {onOpenSide ? (
            <button type="button" className="btn sm th-info" onClick={onOpenSide} aria-controls="inbox-side" title="Ficha del contacto">
              <Icon name="user" size="sm" />
              Ficha
            </button>
          ) : null}
        </div>
      </div>

      {conv.status === 'snoozed' ? (
        <div className="banner thin" role="status" data-testid="snooze-banner">
          <Icon name="snooze" />
          <span className="txt">
            <b>Pospuesta.</b> {followups.data?.length ? followupStatus(followups.data) : 'Sin seguimiento automático.'}
          </span>
        </div>
      ) : null}
      {aiHandling ? (
        <div className="banner ai thin" role="status">
          <span className="ico">
            <Icon name="spark" size="sm" />
          </span>
          <span className="txt">
            <b>La IA está atendiendo</b>
            {conv.cost_ai_usd ? ` · costo IA US$ ${conv.cost_ai_usd.toFixed(4)}` : ''}
          </span>
          {chanInline}
          <span className="sp" />
          <button className="btn xs pri" onClick={take} disabled={busy}>
            <Icon name="hand" size="sm" />
            Tomar conversación
          </button>
        </div>
      ) : conv.handled_by === 'human' && mine ? (
        <div className="banner human thin" role="status">
          <Icon name="user" />
          <span className="txt">
            <b>Atiendes tú.</b> La IA está en pausa en esta conversación.
          </span>
          {chanInline}
          <span className="sp" />
          <button className="btn xs ai" onClick={giveBack} disabled={busy}>
            <Icon name="spark" size="sm" />
            Devolver a la IA
          </button>
        </div>
      ) : conv.handled_by === 'human' && conv.assignee_user_id ? (
        <div className="banner human thin" role="status">
          <Avatar name={assigneeName ?? '?'} size="xs" />
          <span className="txt">
            Atiende <b>{assigneeName ?? 'otro asesor'}</b> · la IA está en pausa
          </span>
          {chanInline}
          {/* Ya repartida: no se ofrece «Tomarla yo». Un admin o supervisor cambia el asesor desde el selector del encabezado. */}
        </div>
      ) : (
        <div className="banner win closed thin" role="status" style={{ background: 'var(--warn-bg)' }}>
          <Icon name="hand" />
          <span className="txt">
            <b>Esperando humano</b>
            {waitMin ? ` · el cliente espera hace ${waitTxt(waitMin)}` : ''}
            {handoff.data?.reason ? ` · motivo: ${handoffReasonLabel(handoff.data.reason)}` : ''}
            {!conv.ai_paused && !conv.human_replied_at ? ' · la IA sigue respondiendo hasta que escribas o la tomes' : ''}
          </span>
          {chanInline}
          <span className="sp" />
          <button className="btn xs pri" onClick={take} disabled={busy}>
            <Icon name="hand" size="sm" />
            Tomar conversación
          </button>
        </div>
      )}
      {conv.channel_kind !== 'webchat' && !windowOpen ? (
        <div className="banner win closed thin">
          <Icon name="alert" size="sm" />
          <span>
            Ventana de 24 h de {CHANNEL_LABEL[conv.channel_kind]} <b>cerrada</b>. Solo se puede enviar una <b>plantilla aprobada</b>.
          </span>
          {conv.channel_kind === 'whatsapp' && canTemplate ? (
            <button className="btn xs" onClick={() => setTplOpen(true)}>
              <Icon name="send" size="xs" />
              Enviar plantilla
            </button>
          ) : null}
        </div>
      ) : null}

      {snoozeOpen ? <SnoozeModal conv={conv} onClose={() => setSnoozeOpen(false)} onDone={() => (setSnoozeOpen(false), act(async () => {}, { status: 'snoozed' }, 'Pospuesta · seguimiento automático programado'))} /> : null}
      {tplOpen ? (
        <SendTemplateModal
          key={tplPick ?? 'none'}
          conv={conv}
          initialId={tplPick ?? undefined}
          onClose={() => (setTplOpen(false), setTplPick(null))}
          onSent={() => (setTplOpen(false), setTplPick(null))}
        />
      ) : null}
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
          {cursor || nextPast ? (
            <div className="older" ref={topRef}>
              <button className="btn xs ghost" onClick={loadOlder} disabled={loadingOlder}>
                {jumpMsg
                  ? 'Buscando el mensaje citado…'
                  : loadingOlder
                  ? 'Cargando…'
                  : cursor || pastCursor
                    ? 'Ver mensajes anteriores'
                    : `Ver caso anterior #${nextPast!.number} · ${dateTime(nextPast!.created_at)}`}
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
            ) : 'sep' in x ? (
              <div
                className={`case-sep${x.sep.current ? ' cur' : ''}${flash === x.sep.id ? ' flash' : ''}`}
                key={`s${x.sep.id}`}
                data-case={x.sep.id}
                role="separator"
                aria-label={`${x.sep.current ? 'Caso actual' : 'Caso'} #${x.sep.number}`}
              >
                <span className="cs-l1">
                  <Icon name="history" size="xs" />
                  <b>{x.sep.current ? `Caso actual #${x.sep.number}` : `Caso #${x.sep.number}`}</b>
                  <span>· {x.sep.date}</span>
                </span>
                <span className="cs-l2">
                  <span className="cs-motive">{x.sep.motive}</span>
                  <span>· {x.sep.who}</span>
                  <span className="cs-status">· {x.sep.status}</span>
                </span>
              </div>
            ) : 'chan' in x ? (
              <div className="day chan" key={`c${i}`}>
                <span>
                  <Icon name={x.chan === 'whatsapp' ? 'wa' : x.chan === 'instagram' ? 'ig' : 'web'} size="xs" /> Por {CHANNEL_LABEL[x.chan as keyof typeof CHANNEL_LABEL] ?? x.chan}
                </span>
              </div>
            ) : (
              <div className={x.old ? 'case-old' : undefined} key={x.m.id}>
                <MessageItem
                  m={x.m}
                  media={media[x.m.id]}
                  quoted={quotedOf(x.m)}
                  authorName={x.m.author_type === 'user' ? names(x.m.author_id) : null}
                  onReply={canQuote(x.m) ? startReply : undefined}
                  onGoTo={goToMessage}
                />
              </div>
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
              <kbd>/</kbd> respuestas rápidas · <kbd>Enter</kbd> enviar · <kbd>Shift</kbd>+<kbd>Enter</kbd> nueva línea
            </span>
          </div>
          {qr.menu}
          <div
            className={`cbox ${mode === 'note' ? 'note' : ''} ${dragOver ? 'drop' : ''}`}
            onDragOver={(e) => {
              if (mode !== 'reply' || !windowOpen || !e.dataTransfer.types.includes('Files')) return;
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              setDragOver(false);
              if (mode !== 'reply' || !windowOpen) return;
              const dropped = [...e.dataTransfer.files];
              if (!dropped.length) return;
              e.preventDefault();
              attach(dropped);
            }}
          >
            {mode === 'reply' && replyTo ? (
              <div className="creply" data-testid="composer-reply">
                <ReplyQuote
                  r={{
                    id: replyTo.id,
                    author: replyTo.direction === 'in' ? 'customer' : replyTo.author_type,
                    name: replyTo.direction === 'in' ? name : replyTo.author_type === 'user' ? names(replyTo.author_id) : null,
                    kind: replyTo.kind,
                    text: replyTo.body ?? '',
                  }}
                  onClose={() => {
                    setReplyTo(null);
                    ta.current?.focus();
                  }}
                />
              </div>
            ) : null}
            {mode === 'reply' ? <AttachmentTray files={att.files} preparing={att.preparing} sending={sending} onRemove={att.remove} /> : null}
            <label className="sr" htmlFor="ta">
              {mode === 'note' ? 'Nota interna' : 'Respuesta'}
            </label>
            <textarea
              id="ta"
              ref={ta}
              rows={2}
              value={text}
              readOnly={dictating}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (qr.onKeyDown(e)) return;
                if (e.key === 'Escape' && replyTo) {
                  e.preventDefault();
                  setReplyTo(null);
                  return;
                }
                // Enter sends, Shift+Enter is a new line (Gabriel, 9-dic); not while composing an accent/IME character
                if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) {
                  if (dictating) return;
                  e.preventDefault();
                  send();
                }
              }}
              onPaste={(e) => {
                if (mode !== 'reply' || !windowOpen) return;
                const pasted = [...e.clipboardData.files].filter((x) => fileKindOf(x) === 'image');
                if (!pasted.length) return;
                e.preventDefault();
                attach(pasted);
              }}
              placeholder={
                mode === 'reply' && hasFiles
                  ? 'Comentario (opcional)…'
                  : mode === 'note'
                  ? 'Nota interna: solo la ve el equipo.'
                  : windowOpen
                    ? `Responder a ${name.split(' ')[0]} por ${CHANNEL_LABEL[conv.channel_kind]}…`
                    : 'La ventana de 24 h está cerrada: solo notas internas.'
              }
              disabled={mode === 'reply' && !windowOpen}
            />
            <div className="ctools">
              {mode === 'reply' ? (
                <>
                  <button
                    type="button"
                    className="iconbtn"
                    onClick={() => fileInput.current?.click()}
                    disabled={!windowOpen || sending || att.preparing}
                    aria-label="Adjuntar imágenes, PDF o video"
                    title="Adjuntar una o varias imágenes, PDF, Word, Excel o video MP4 (también puedes pegar o arrastrar)"
                  >
                    <Icon name="clip" size="sm" />
                  </button>
                  <input
                    ref={fileInput}
                    type="file"
                    accept={FILE_ACCEPT}
                    multiple
                    hidden
                    data-testid="composer-file"
                    onChange={(e) => {
                      const picked = [...(e.target.files ?? [])];
                      e.target.value = '';
                      attach(picked);
                    }}
                  />
                </>
              ) : null}
              {qr.button}
              <DictationButton text={text} setText={setText} disabled={!canWrite || sending} onActiveChange={setDictating} />
              <span className="sp" />
              {mode === 'reply' && (chans.data?.length ?? 0) > 1 ? (
                <select
                  className="inp"
                  style={{ width: 'auto', height: 28, fontSize: 12, padding: '0 6px' }}
                  value={via}
                  onChange={(e) => setViaSel({ id: conv.id, ch: conv.channel_kind, via: e.target.value })}
                  aria-label="Enviar por"
                  title="El cliente escribió por varios canales: elige por cuál sale la respuesta"
                >
                  {(chans.data ?? []).map((c) => (
                    <option key={c.channel_kind} value={c.channel_kind}>
                      Por {CHANNEL_LABEL[c.channel_kind as keyof typeof CHANNEL_LABEL] ?? c.channel_kind}
                      {c.channel_kind === conv.channel_kind ? ' (último)' : ''}
                    </option>
                  ))}
                </select>
              ) : null}
              <button
                className={`btn sm ${mode === 'note' ? 'notebtn' : 'pri'}`}
                onClick={send}
                disabled={sending || att.preparing || dictating || (mode === 'reply' && hasFiles ? false : !text.trim()) || (mode === 'reply' && !windowOpen)}
                title={dictating ? 'Detén el dictado para enviar' : undefined}
              >
                <Icon name={mode === 'note' ? 'note' : 'send'} size="sm" />
                {sending ? 'Enviando…' : mode === 'note' ? 'Guardar nota' : 'Enviar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {waitAsk ? (
        <Modal title="Esperando al cliente" onClose={() => setWaitAsk(null)}>
          <p style={{ margin: '0 0 12px', lineHeight: 1.6 }}>
            Quedó en «Esperando al cliente»: tu última pregunta no tiene respuesta. Se cerrará sola si el cliente no responde en {waitAsk.hours} h.
          </p>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button className="btn" onClick={() => setWaitAsk(null)}>
              Entendido
            </button>
            <button className="btn" onClick={() => closeWith(waitAsk.stage, true)} disabled={busy}>
              Cerrar de todas formas
            </button>
          </div>
        </Modal>
      ) : null}

      {replyAsk ? (
        <NoReplyModal
          item={replyAsk.item}
          name={name}
          number={conv.number}
          onClose={() => {
            setReplyAsk(null);
            forceClose.current = false;
          }}
          onReply={() => {
            setReplyAsk(null);
            forceClose.current = false;
            setMode('reply');
            setTimeout(() => ta.current?.focus(), 50); // after the dialog gives the focus back
          }}
          onConfirm={async () => {
            const { go } = replyAsk;
            setReplyAsk(null);
            await go();
          }}
        />
      ) : null}

      {orderAsk ? (
        <WonOrderModal
          conv={conv}
          name={name}
          stages={stages}
          onClose={() => {
            setOrderAsk(null);
            forceClose.current = false;
          }}
          onLinked={async () => {
            const target = orderAsk;
            setOrderAsk(null);
            if (target.pipeline.vertical === conv.vertical) await closeWith(target);
            else await doMove(target);
          }}
          onMoved={async (st) => {
            const fresh = await fetchConversation(conv.id).catch(() => null);
            onChanged(fresh ? { ...fresh, contact: fresh.contact ?? conv.contact } : { stage_id: st.id, vertical: st.pipeline.vertical });
            setOrderAsk(null);
            forceClose.current = false;
            toast(fresh?.status === 'pending' ? `Movida a ${st.pipeline.name} · queda esperando al cliente: tu última pregunta no tiene respuesta` : `Cerrada en ${st.pipeline.name} · «${st.name}»`);
          }}
        />
      ) : null}

      {closeAsk ? (
        <Modal title="Cerrar conversación" onClose={() => setCloseAsk(null)}>
          <p style={{ margin: '0 0 12px', lineHeight: 1.6 }}>
            ¿Cómo termina <b>{name}</b> <span className="faint tnum">#{conv.number}</span>? Pasa a esa etapa y sale de las conversaciones abiertas; si el cliente vuelve a escribir, se reabre.
          </p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            {closingStages.map((st) => (
              <button
                key={st.id}
                type="button"
                className={`btn sm ${closeAsk !== 'pick' && closeAsk.id === st.id ? 'pri' : ''}`}
                aria-pressed={closeAsk !== 'pick' && closeAsk.id === st.id}
                onClick={() => (st.kind === 'lost' ? (setLostReason(''), setCloseAsk(st)) : closeWith(st))}
                disabled={busy}
              >
                {st.name}
              </button>
            ))}
          </div>
          {closeAsk !== 'pick' && closeAsk.kind === 'lost' ? (
            <>
              <LostReasonField id="closelost" value={lostReason} onChange={setLostReason} />
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn" onClick={() => setCloseAsk(null)}>
                  Cancelar
                </button>
                <button className="btn pri" onClick={() => closeWith(closeAsk)} disabled={busy || !lostReasonReady(lostReason)}>
                  <Icon name="check" size="sm" />
                  Cerrar como {closeAsk.name.toLowerCase()}
                </button>
              </div>
            </>
          ) : null}
        </Modal>
      ) : null}

      {stageMove ? (
        <Modal title="Cambiar etapa" onClose={() => setStageMove(null)}>
          <p style={{ margin: '0 0 12px', lineHeight: 1.7 }}>
            Mover <b>{name}</b> <span className="faint tnum">#{conv.number}</span> de <span className="pill">{cur?.name ?? 'Sin etapa'}</span> a{' '}
            <span className={`pill ${stageMove.kind === 'lost' ? 'bad' : 'pri'}`}>{stageMove.name}</span>
          </p>
          {stageMove.kind === 'lost' ? (
            <LostReasonField id="lostr" value={lostReason} onChange={setLostReason} />
          ) : null}
          <p className="faint" style={{ fontSize: 12, margin: '0 0 16px' }}>
            Queda en el historial con tu nombre y la hora. La IA verá la nueva etapa en su próximo turno.
          </p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setStageMove(null)}>
              Cancelar
            </button>
            <button className="btn pri" onClick={() => doMove()} disabled={busy || (stageMove.kind === 'lost' && !lostReasonReady(lostReason))}>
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
          if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!sending && text.trim()) onSend();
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
