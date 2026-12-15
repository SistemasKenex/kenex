'use client';
import { useEffect, useState } from 'react';
import { Icon } from '../Icon';
import { Menu } from '../ui';
import { useSession } from '@/lib/session';
import { fetchFxRate, type FxRate } from '@/lib/data/fx';
import { dateTime, fmt } from '@/lib/format';

const REFRESH_MS = 30 * 60 * 1000;
const STALE_DAYS = 3;

/** "2026-12-04" → "4-dic" (or "vie 4-dic" with weekday). valid_on is a calendar date in Caracas. */
function validOnLabel(d: string, weekday = false): string {
  const x = new Date(`${d}T12:00:00-04:00`);
  const opts = { timeZone: 'America/Caracas' } as const;
  const dm = x.toLocaleDateString('es-VE', { ...opts, day: 'numeric', month: 'short' }).replace(/\./g, '').replace(' ', '-');
  if (!weekday) return dm;
  return `${x.toLocaleDateString('es-VE', { ...opts, weekday: 'short' }).replace('.', '')} ${dm}`;
}
const bs = (n: number) => `Bs ${fmt(n, 2)}`;
const isFallback = (src: string) => src !== 'bcv';
const sourceLabel = (src: string) => (src === 'bcv' ? 'BCV oficial (bcv.org.ve)' : `Respaldo (${src.replace(/^fallback:/, '')})`);

/** Parses Venezuelan/standard numbers ("1.250,50", "1250.50", "45,5") into a positive finite number or null. */
function parseAmount(raw: string): number | null {
  const s = raw.trim().replace(/\s+/g, '');
  if (!s) return null;
  // If both "." and "," appear, the rightmost one is the decimal separator
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  let norm = s;
  if (lastDot !== -1 && lastComma !== -1) {
    norm = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma !== -1) {
    norm = s.replace(',', '.');
  }
  const n = Number(norm);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function FxCalculator({ fx }: { fx: FxRate }) {
  const [useNext, setUseNext] = useState(false);
  const activeRate = useNext && fx.next ? fx.next.rate : fx.rate;
  const [usd, setUsd] = useState('');
  const [ves, setVes] = useState('');
  const [copied, setCopied] = useState<'usd' | 'ves' | null>(null);

  const onUsd = (v: string) => {
    setUsd(v);
    const n = parseAmount(v);
    setVes(n == null ? '' : (n * activeRate).toFixed(2));
  };

  const onVes = (v: string) => {
    setVes(v);
    const n = parseAmount(v);
    setUsd(n == null || !activeRate ? '' : (n / activeRate).toFixed(2));
  };

  const switchRate = (nextFlag: boolean) => {
    setUseNext(nextFlag);
    const r = nextFlag && fx.next ? fx.next.rate : fx.rate;
    const u = parseAmount(usd);
    if (u != null) setVes((u * r).toFixed(2));
    else {
      const b = parseAmount(ves);
      if (b != null && r) setUsd((b / r).toFixed(2));
    }
  };

  const copyVal = (which: 'usd' | 'ves') => {
    const n = parseAmount(which === 'usd' ? usd : ves);
    if (n == null) return;
    const text = which === 'usd' ? `US$ ${fmt(n, 2)}` : `Bs ${fmt(n, 2)}`;
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(which);
      setTimeout(() => setCopied((c) => (c === which ? null : c)), 1400);
    }).catch(() => {});
  };

  const usdNum = parseAmount(usd);
  const vesNum = parseAmount(ves);

  return (
    <div className="fxcalc" onClick={(e) => e.stopPropagation()}>
      <div className="fxcalc-h">
        <span>Calculadora rápida</span>
        {usd || ves ? (
          <button type="button" className="fxcalc-clr" onClick={() => { setUsd(''); setVes(''); }}>
            Limpiar
          </button>
        ) : null}
      </div>

      {fx.next ? (
        <div className="fxcalc-rates">
          <button type="button" className={!useNext ? 'on' : ''} onClick={() => switchRate(false)}>
            Hoy · {fmt(fx.rate, 2)}
          </button>
          <button type="button" className={useNext ? 'on' : ''} onClick={() => switchRate(true)}>
            Próxima · {fmt(fx.next.rate, 2)}
          </button>
        </div>
      ) : null}

      <div className="fxcalc-row">
        <label className="fxcalc-field">
          <span>Dólares (US$)</span>
          <div className="fxcalc-in">
            <input
              type="text"
              inputMode="decimal"
              value={usd}
              onChange={(e) => onUsd(e.target.value)}
              placeholder="0,00"
              aria-label="Monto en dólares"
              autoFocus
            />
            {usdNum != null ? (
              <button type="button" className="fxcalc-cp" onClick={() => copyVal('usd')} title="Copiar monto en USD">
                {copied === 'usd' ? '✓' : <Icon name="copy" size="xs" />}
              </button>
            ) : null}
          </div>
        </label>

        <label className="fxcalc-field">
          <span>Bolívares (Bs.)</span>
          <div className="fxcalc-in">
            <input
              type="text"
              inputMode="decimal"
              value={ves}
              onChange={(e) => onVes(e.target.value)}
              placeholder="0,00"
              aria-label="Monto en bolívares"
            />
            {vesNum != null ? (
              <button type="button" className="fxcalc-cp" onClick={() => copyVal('ves')} title="Copiar monto en Bs">
                {copied === 'ves' ? '✓' : <Icon name="copy" size="xs" />}
              </button>
            ) : null}
          </div>
        </label>
      </div>

      {usdNum != null && vesNum != null ? (
        <div className="fxcalc-res tnum">
          <b>US$ {fmt(usdNum, 2)}</b> = <b>Bs {fmt(vesNum, 2)}</b>
        </div>
      ) : null}
    </div>
  );
}

/** Official BCV USD rate for the selected country, at the foot of the menu (9-dic; was in the top bar). Visible to every role. */
export function FxRateBadge({ drop = 'down' }: { drop?: 'down' | 'up' } = {}) {
  const s = useSession();
  const country = s.country;
  const enabled = s.status === 'ready' && !!s.perms && Object.keys(s.perms).length > 0;
  const [state, setState] = useState<{ country: string; fx: FxRate | null; error: boolean } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let last = 0;
    const load = () => {
      last = Date.now();
      fetchFxRate(country).then(
        (fx) => alive && setState({ country, fx, error: false }),
        () => alive && setState((p) => ({ country, fx: p?.country === country ? p.fx : null, error: true })),
      );
    };
    load();
    const t = window.setInterval(load, REFRESH_MS);
    const vis = () => document.visibilityState === 'visible' && Date.now() - last > REFRESH_MS && load();
    document.addEventListener('visibilitychange', vis);
    return () => {
      alive = false;
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [country, enabled]);

  if (!enabled || !state || state.country !== country || !state.fx) return null;
  const fx = state.fx;
  const stale = fx.days_old > STALE_DAYS;
  const fallback = isFallback(fx.source);
  const warn = stale || fallback || fx.is_future;
  const short = `BCV ${bs(fx.rate)} · ${validOnLabel(fx.valid_on)}`;

  return (
    <Menu
      label="Tasa BCV y calculadora"
      align={drop === 'up' ? 'left' : 'right'}
      drop={drop}
      button={
        <button className={`fxbtn ${warn ? 'warn' : ''}`} data-testid="fx-rate" title={warn ? 'Revisa la tasa · abrir calculadora' : 'Tasa oficial del dólar · abrir calculadora USD / Bs'}>
          {warn ? <Icon name="alert" size="xs" /> : null}
          <span className="k">BCV</span>
          <span className="v">{bs(fx.rate)}</span>
          <span className="d">· {validOnLabel(fx.valid_on)}</span>
        </button>
      }
    >
      {() => (
        <div className="fxpop" aria-label={short}>
          <div className="pg">Tasa oficial USD · {fx.country}</div>
          <div className="fxbig">
            {bs(fx.rate)} <small>por US$ 1</small>
          </div>
          <FxCalculator fx={fx} />
          <dl>
            <dt>Fuente</dt>
            <dd>{sourceLabel(fx.source)}</dd>
            <dt>Fecha valor</dt>
            <dd>
              {validOnLabel(fx.valid_on, true)}
              {fx.days_old > 0 ? <span className="faint"> · hace {fx.days_old} {fx.days_old === 1 ? 'día' : 'días'}</span> : null}
            </dd>
            <dt>Actualizada</dt>
            <dd>{dateTime(fx.fetched_at)}</dd>
            {fx.next ? (
              <>
                <dt>Próxima</dt>
                <dd>
                  {bs(fx.next.rate)} · {validOnLabel(fx.next.valid_on, true)}
                </dd>
              </>
            ) : null}
          </dl>
          {fallback ? <div className="fxnote">El BCV no respondió en la última lectura: se usa la fuente de respaldo, que replica la tasa oficial.</div> : null}
          {stale ? <div className="fxnote">La tasa tiene {fx.days_old} días sin actualizarse. Verifica en bcv.org.ve antes de cotizar en bolívares.</div> : null}
          {fx.is_future ? <div className="fxnote">Aún no hay tasa vigente para hoy: se muestra la próxima publicada.</div> : null}
          {state.error ? <div className="fxnote">No se pudo refrescar la tasa; se muestra el último valor leído.</div> : null}
        </div>
      )}
    </Menu>
  );
}
