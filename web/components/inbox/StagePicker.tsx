'use client';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import type { StageWithPipeline } from '@/lib/data/stages';

/** Stage colour: pipeline_stages.color when set, else by kind / progress through the open stages. */
export function stageColor(st: StageWithPipeline | null, openStages: StageWithPipeline[]): string {
  if (!st) return 'var(--text-3)';
  if (st.color) return st.color;
  if (st.kind === 'won') return 'var(--ok)';
  if (st.kind === 'lost') return 'var(--bad)';
  if (st.kind === 'closed') return 'var(--text-3)';
  const i = Math.max(0, openStages.findIndex((x) => x.id === st.id));
  const steps = ['--seq3', '--seq4', '--seq5', '--seq6', '--seq7'];
  const n = Math.max(1, openStages.length - 1);
  return `var(${steps[Math.round((i / n) * (steps.length - 1))]})`;
}

interface Props {
  stages: StageWithPipeline[]; // stages of the conversation's vertical, ordered
  others?: StageWithPipeline[]; // stages of the other funnels (move a lead that changed topic; open stages are offered)
  current: StageWithPipeline | null;
  canMove: boolean;
  busy: boolean;
  onPick: (st: StageWithPipeline) => void; // open/won/closed: move now · lost: caller asks the reason
}

/** Compact stage control for the thread header: "● Propuesta enviada ▾" with the vertical's stages. */
export function StagePicker({ stages, others = [], current, canMove, busy, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const openStages = stages.filter((x) => x.kind === 'open');
  const main = stages.filter((x) => x.kind !== 'lost');
  const lost = stages.filter((x) => x.kind === 'lost');
  // other funnels: their open stages, grouped by funnel
  const otherFunnels = [...new Map(others.filter((x) => x.kind === 'open').map((x) => [x.pipeline.id, x.pipeline])).values()].map((p) => ({
    pipeline: p,
    stages: others.filter((x) => x.pipeline.id === p.id && x.kind === 'open'),
  }));
  const color = stageColor(current, openStages);

  useEffect(() => {
    if (!open) return;
    const items = () => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not([disabled])') ?? []);
    (items().find((b) => b.getAttribute('aria-checked') === 'true') ?? items()[0])?.focus();
    const down = (e: MouseEvent) => wrap.current && !wrap.current.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        btn.current?.focus();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        const list = items();
        const i = list.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
        list[next]?.focus();
      }
      if (e.key === 'Tab') setOpen(false);
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  const pick = (st: StageWithPipeline) => {
    setOpen(false);
    btn.current?.focus();
    if (st.id !== current?.id) onPick(st);
  };

  const label = current ? current.name : 'Sin etapa';
  if (!canMove)
    return (
      <span className="stpick ro" title="Etapa (solo lectura para tu rol)" style={{ ['--stc' as string]: color }}>
        <span className="d" aria-hidden="true" />
        <span className="lb">{label}</span>
      </span>
    );
  return (
    <div className="stpick-wrap" ref={wrap}>
      <button
        ref={btn}
        type="button"
        className="stpick"
        style={{ ['--stc' as string]: color }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Etapa: ${label}. Cambiar etapa`}
        title={current ? `${current.name} · clave ${current.key}` : 'Asignar etapa'}
        onClick={() => setOpen((o) => !o)}
        disabled={busy}
      >
        <span className="d" aria-hidden="true" />
        <span className="lb">{label}</span>
        <Icon name="down" size="xs" />
      </button>
      {open ? (
        <div className="stmenu" role="menu" aria-label="Mover a la etapa" ref={menu}>
          <div className="hd">Mover a la etapa</div>
          {main.map((st) => (
            <button key={st.id} type="button" role="menuitemradio" aria-checked={st.id === current?.id} onClick={() => pick(st)} title={`clave ${st.key}`}>
              <span className="d" style={{ background: stageColor(st, openStages) }} aria-hidden="true" />
              <span className="lb">{st.name}</span>
              {st.id === current?.id ? <Icon name="check" size="xs" /> : null}
            </button>
          ))}
          {lost.length ? <div className="sep" role="separator" /> : null}
          {lost.map((st) => (
            <button key={st.id} type="button" role="menuitemradio" aria-checked={st.id === current?.id} className="danger" onClick={() => pick(st)}>
              <span className="d" style={{ background: 'var(--bad)' }} aria-hidden="true" />
              <span className="lb">{st.id === current?.id ? st.name : `Marcar ${st.name.toLowerCase()}…`}</span>
              {st.id === current?.id ? <Icon name="check" size="xs" /> : null}
            </button>
          ))}
          {otherFunnels.length ? (
            <>
              <div className="sep" role="separator" />
              <div className="hd">Mover a otro embudo</div>
              {otherFunnels.map((f) => (
                <div key={f.pipeline.id} role="group" aria-label={f.pipeline.name}>
                  <div className="hd sub">{f.pipeline.name}</div>
                  {f.stages.map((st) => (
                    <button key={st.id} type="button" role="menuitem" onClick={() => pick(st)} title={`${f.pipeline.name} · clave ${st.key}`}>
                      <span className="d" style={{ background: stageColor(st, f.stages) }} aria-hidden="true" />
                      <span className="lb">{st.name}</span>
                    </button>
                  ))}
                </div>
              ))}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
