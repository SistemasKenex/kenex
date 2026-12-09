'use client';
// Respuestas rápidas en el compositor (0471): «/atajo» abre la lista filtrada; Enter o Tab inserta; el botón «/» la
// abre desde el ratón. Las variables se completan con los datos de la conversación; las que no tienen dato quedan
// como {variable} y se seleccionan para que el asesor las escriba.
// 0494: debajo salen las plantillas aprobadas de WhatsApp de la marca; al elegir una se abre la ventana para llenar sus
// variables (las de la ficha ya vienen llenas) y el número de destino.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Icon } from '../Icon';
import { useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { fetchQuickReplies, markQuickReplyUsed, type QuickReply } from '@/lib/data/quickReplies';
import { fetchOrders } from '@/lib/data/conversations';
import { supabase } from '@/lib/supabase/client';
import { fillQuickReply, qrKeys, slashQuery, type QrValues } from '@/lib/quickReplies';
import { BRAND_LABEL } from '@/lib/labels';
import { CATEGORY_LABEL } from '@/lib/data/campaigns';
import { useBrandTemplates } from './SendTemplate';
import { errMsg, norm } from '@/lib/format';
import type { ConversationListItem } from '@/lib/types';

interface Args {
  conv: ConversationListItem;
  text: string;
  setText: (t: string) => void;
  taRef: RefObject<HTMLTextAreaElement | null>;
  enabled: boolean;
  /** opens the template window (only for who can send templates) */
  onTemplate?: (templateId: string) => void;
}

const firstWord = (s: string | null | undefined) => (s ?? '').trim().split(/\s+/)[0] || null;

/** Order number of the conversation: the ones Nova or the advisor attached (order_refs), else the last linked one. */
async function orderRef(conv: ConversationListItem): Promise<string | null> {
  const refs = conv.order_refs ?? [];
  if (refs.length) return refs[refs.length - 1];
  const { data } = await supabase().from('conversation_orders').select('ref').eq('conversation_id', conv.id).order('linked_at', { ascending: false }).limit(1);
  return (data?.[0] as { ref?: string } | undefined)?.ref ?? null;
}

export function useQuickReplies({ conv, text, setText, taRef, enabled, onTemplate }: Args): {
  menu: ReactNode;
  button: ReactNode;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
} {
  const s = useSession();
  const toast = useToast();
  const all = useAsync(() => fetchQuickReplies(s.country), [s.country], [], s.status === 'ready');
  const [idx, setIdx] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [filling, setFilling] = useState(false);
  const guiaCache = useRef<{ conv: string; value: string | null } | null>(null);
  const brandTpls = useBrandTemplates(conv, !!onTemplate && s.status === 'ready');

  const replies = useMemo(
    () => (all.data ?? []).filter((r) => r.active && (!r.brand || !conv.brand || r.brand === conv.brand)),
    [all.data, conv.brand],
  );
  // caret of the textarea, kept in state (reading the ref while rendering is not allowed)
  const [caret, setCaret] = useState(0);
  // document-level listeners: the textarea element changes when the composer switches between its variants
  useEffect(() => {
    const upd = (e: Event) => {
      const el = taRef.current;
      if (!el || (e.type !== 'selectionchange' && e.target !== el) || (e.type === 'selectionchange' && document.activeElement !== el)) return;
      setCaret(el.selectionStart ?? el.value.length);
    };
    // not 'input': a state update before React's onChange makes the controlled textarea drop the keystroke
    const evs = ['keyup', 'click', 'selectionchange'] as const;
    evs.forEach((ev) => document.addEventListener(ev, upd, true));
    return () => evs.forEach((ev) => document.removeEventListener(ev, upd, true));
  }, [taRef]);
  const pendingSel = useRef<{ text: string; from: number; to: number } | null>(null);
  useLayoutEffect(() => {
    const p = pendingSel.current;
    const el = taRef.current;
    if (!p || !el || el.value !== p.text || text !== p.text) return;
    pendingSel.current = null;
    el.focus();
    el.setSelectionRange(p.from, p.to);
    setCaret(p.from);
  }, [text, taRef]);
  const slash = enabled ? slashQuery(text, caret) : null;
  const hasTpl = !!onTemplate;
  const tplList = useMemo(() => (hasTpl ? brandTpls.tpls : []), [hasTpl, brandTpls.tpls]);
  const open = !!slash && slash.start !== dismissedAt && (replies.length > 0 || tplList.length > 0);
  const matches = useMemo(() => {
    if (!slash) return [];
    const q = norm(slash.query);
    return replies
      .filter((r) => !q || r.shortcut.startsWith(q) || norm(r.title).includes(q))
      .sort((a, b) => Number(b.shortcut.startsWith(q)) - Number(a.shortcut.startsWith(q)))
      .slice(0, 8);
  }, [replies, slash]);
  const tplMatches = useMemo(() => {
    if (!slash) return [];
    const q = norm(slash.query).replace(/\s+/g, '_');
    return tplList.filter((t) => !q || norm(t.name).includes(q) || norm(t.body_text).includes(norm(slash.query))).slice(0, 6);
  }, [tplList, slash]);
  const total = matches.length + tplMatches.length;
  // keep the highlighted row inside the list when it shrinks
  const sel = Math.min(idx, Math.max(0, total - 1));
  useEffect(() => {
    if (!slash) setDismissedAt(null);
  }, [slash]);

  const values = useCallback(
    async (keys: string[]): Promise<QrValues> => {
      const v: QrValues = {
        nombre: firstWord(conv.contact?.name),
        nombre_completo: conv.contact?.name?.trim() || null,
        asesor: firstWord(s.profile?.full_name),
        marca: conv.brand ? (BRAND_LABEL[conv.brand] ?? conv.brand) : null,
      };
      if (keys.includes('pedido') || keys.includes('guia')) v.pedido = await orderRef(conv).catch(() => null);
      if (keys.includes('guia')) {
        if (guiaCache.current?.conv === conv.id) v.guia = guiaCache.current.value;
        else if (conv.contact_id) {
          const orders = await fetchOrders(conv.contact_id, conv.id).catch(() => []);
          const withGuide = orders.filter((o) => o.dispatch?.tracking);
          const o = withGuide.find((x) => v.pedido && x.ref === v.pedido) ?? withGuide[0];
          v.guia = o?.dispatch?.tracking ?? null;
          if (!v.pedido && o) v.pedido = o.ref;
          guiaCache.current = { conv: conv.id, value: v.guia ?? null };
        }
      }
      return v;
    },
    [conv, s.profile?.full_name],
  );

  const insert = useCallback(
    async (r: QuickReply) => {
      const ta = taRef.current;
      const keys = qrKeys(r.body);
      setFilling(true);
      let filled: { text: string; missing: string[] };
      try {
        filled = fillQuickReply(r.body, await values(keys));
      } catch (e) {
        toast(errMsg(e), 'err');
        filled = fillQuickReply(r.body, {});
      } finally {
        setFilling(false);
      }
      const cur = ta?.value ?? text;
      const at = ta?.selectionStart ?? cur.length;
      const q = slashQuery(cur, at);
      const from = q ? q.start : at;
      const before = cur.slice(0, from);
      const after = cur.slice(q ? at : (ta?.selectionEnd ?? at));
      const next = before + filled.text + after;
      // select the first variable left to fill (e.g. {guia} when Odoo has no guide yet), else caret after the text;
      // applied once React has put the new value in the textarea (layout effect below)
      const firstMissing = filled.missing.length ? next.indexOf(`{${filled.missing[0]}}`, before.length) : -1;
      pendingSel.current =
        firstMissing >= 0
          ? { text: next, from: firstMissing, to: firstMissing + filled.missing[0].length + 2 }
          : { text: next, from: before.length + filled.text.length, to: before.length + filled.text.length };
      setText(next);
      setIdx(0);
      markQuickReplyUsed(r.id);
      if (filled.missing.length) toast(`Completa ${filled.missing.map((k) => `{${k}}`).join(', ')}: no hay dato en la conversación`);
    },
    [taRef, text, setText, values, toast],
  );

  // a template: the «/query» leaves the message and the template window opens
  const pickTemplate = (id: string) => {
    const ta = taRef.current;
    const cur = ta?.value ?? text;
    const at = ta?.selectionStart ?? cur.length;
    const q = slashQuery(cur, at);
    if (q) setText(cur.slice(0, q.start) + cur.slice(at));
    setIdx(0);
    onTemplate?.(id);
  };
  const choose = (i: number) => (i < matches.length ? void insert(matches[i]) : pickTemplate(tplMatches[i - matches.length].id));

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open || !total) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setIdx((i) => (Math.min(i, total - 1) + (e.key === 'ArrowDown' ? 1 : total - 1)) % total);
      return true;
    }
    if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.shiftKey) || e.key === 'Tab') {
      e.preventDefault();
      choose(sel);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setDismissedAt(slash?.start ?? null);
      return true;
    }
    return false;
  };

  const menu =
    open || filling ? (
      <div className="qr-menu" role="listbox" aria-label="Respuestas rápidas" data-testid="qr-menu">
        <div className="qr-h">
          <Icon name="bolt" size="xs" />
          Respuestas rápidas
          <span className="faint">{filling ? 'Completando datos…' : '↑↓ elegir · Enter insertar · Esc cerrar'}</span>
        </div>
        {!filling && !total ? <div className="qr-empty faint">Nada coincide con «/{slash?.query}».</div> : null}
        {!filling
          ? matches.map((r, i) => (
              <button
                key={r.id}
                type="button"
                role="option"
                aria-selected={i === sel}
                className={i === sel ? 'on' : ''}
                onMouseEnter={() => setIdx(i)}
                onMouseDown={(e) => e.preventDefault()} // keep the caret in the textarea
                onClick={() => void insert(r)}
              >
                <span className="qr-k">/{r.shortcut}</span>
                <span className="qr-t">
                  <b className="ell">{r.title}</b>
                  <span className="faint ell">{r.body}</span>
                </span>
                {r.brand ? <span className="qr-b">{BRAND_LABEL[r.brand] ?? r.brand}</span> : null}
              </button>
            ))
          : null}
        {!filling && tplMatches.length ? (
          <>
            <div className="qr-h qr-sub">
              <Icon name="wa" size="xs" />
              Plantillas de WhatsApp aprobadas
              <span className="faint">abre la ventana para llenar variables y número</span>
            </div>
            {tplMatches.map((t, j) => {
              const i = matches.length + j;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="option"
                  aria-selected={i === sel}
                  className={i === sel ? 'on' : ''}
                  data-testid="qr-template"
                  onMouseEnter={() => setIdx(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pickTemplate(t.id)}
                >
                  <span className="qr-k">
                    <Icon name="wa" size="xs" />
                  </span>
                  <span className="qr-t">
                    <b className="ell">{t.name}</b>
                    <span className="faint ell">{t.body_text}</span>
                  </span>
                  <span className="qr-b">{CATEGORY_LABEL[t.category] ?? t.category}</span>
                </button>
              );
            })}
          </>
        ) : null}
      </div>
    ) : null;

  const button = enabled ? (
    <button
      type="button"
      className="iconbtn"
      data-testid="qr-button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        const el = taRef.current;
        if (!el) return;
        if (!replies.length && !tplList.length) {
          toast(all.loading ? 'Cargando respuestas rápidas…' : 'Aún no hay respuestas rápidas: un admin o supervisor las crea en «Respuestas rápidas».');
          return;
        }
        const at = el.selectionStart ?? text.length;
        const pre = text.slice(0, at);
        const ins = (pre && !/\s$/.test(pre) ? ' ' : '') + '/';
        const next = pre + ins + text.slice(el.selectionEnd ?? at);
        setText(next);
        setDismissedAt(null);
        requestAnimationFrame(() => {
          el.focus();
          el.setSelectionRange(at + ins.length, at + ins.length);
          setCaret(at + ins.length);
        });
      }}
      aria-label="Respuestas rápidas"
      title="Respuestas rápidas (también escribiendo / en el mensaje)"
    >
      <Icon name="slash" size="sm" />
    </button>
  ) : null;

  return { menu, button, onKeyDown };
}
