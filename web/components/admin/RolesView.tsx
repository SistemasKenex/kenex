'use client';
// Roles y permisos (Gabriel, 9-dic-2026; 0477): roles editables con la matriz módulo × ver/crear/editar/eliminar y
// sus permisos especiales, y el catálogo de etiquetas de color. El alcance (marcas, embudos, etiquetas) se pone por
// persona en Usuarios. La base de datos aplica todo (RLS y funciones); esta pantalla solo lo administra.
import { useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { Empty, ErrorState, Modal, SkeletonRows, Toggle, useToast } from '../ui';
import { LabelChip, useLabelDefs } from '../LabelChip';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { errMsg, fmt } from '@/lib/format';
import { ACTION_LABEL, PERM_CATALOG, allPerms, permCount, type PermAction, type Perms } from '@/lib/permissions';
import { AUTO_RULE_LABEL, LABEL_COLORS, LABEL_COLOR_NAME, deleteLabelDef, deleteRole, fetchRoles, saveLabelDef, saveRole, type LabelColor, type LabelDef, type RoleRow } from '@/lib/data/roles';

const COLS: PermAction[] = ['view', 'create', 'edit', 'delete'];
const TOTAL = permCount(allPerms());

export function RolesView() {
  const s = useSession();
  const [tab, setTab] = useState<'roles' | 'etiquetas'>('roles');
  return (
    <div className="page" style={{ maxWidth: 1200 }}>
      <div className="ph-title">
        <div>
          <h2>Roles y permisos</h2>
          <p>
            Cada rol define qué puede hacer la persona en cada módulo: ver, crear, editar y eliminar. Las marcas, los embudos y las etiquetas que atiende cada persona se
            eligen en Usuarios.
          </p>
        </div>
        <div className="seg" role="group" aria-label="Sección">
          <button aria-pressed={tab === 'roles'} onClick={() => setTab('roles')}>
            <Icon name="shield" size="sm" />
            Roles
          </button>
          {s.can('etiquetas') ? (
            <button aria-pressed={tab === 'etiquetas'} onClick={() => setTab('etiquetas')}>
              <Icon name="tag" size="sm" />
              Etiquetas
            </button>
          ) : null}
        </div>
      </div>
      {tab === 'roles' ? <Roles /> : <Etiquetas />}
    </div>
  );
}

// ======================= ROLES =======================
function Roles() {
  const s = useSession();
  const toast = useToast();
  const roles = useAsync(fetchRoles, [], []);
  const [selId, setSelId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ id: string | null; name: string; description: string; permissions: Perms } | null>(null);
  const [busy, setBusy] = useState(false);
  const list = roles.data ?? [];
  const sel = list.find((r) => r.id === selId) ?? list[0] ?? null;
  const editing = draft ?? (sel ? { id: sel.id, name: sel.name, description: sel.description ?? '', permissions: sel.permissions } : null);
  const locked = !!editing && editing.id !== null && sel?.key === 'admin';
  const canSave = editing?.id ? s.can('roles', 'edit') : s.can('roles', 'create');
  const dirty = !!draft;

  const pick = (r: RoleRow) => {
    if (dirty && !window.confirm('Tienes cambios sin guardar en este rol. ¿Descartarlos?')) return;
    setDraft(null);
    setSelId(r.id);
  };
  const change = (fn: (p: Perms) => Perms) => editing && setDraft({ ...editing, permissions: fn(structuredClone(editing.permissions ?? {})) });
  const setAct = (mod: string, act: PermAction, v: boolean) =>
    change((p) => {
      const m = { ...(p[mod] ?? {}) };
      m[act] = v;
      // without «ver» nothing else makes sense; any other action turns «ver» on
      if (act === 'view' && !v) for (const k of Object.keys(m)) m[k as PermAction] = false;
      if (act !== 'view' && v) m.view = true;
      p[mod] = m;
      return p;
    });
  const startNew = (from?: RoleRow) => {
    if (dirty && !window.confirm('Tienes cambios sin guardar. ¿Descartarlos?')) return;
    setDraft({ id: null, name: from ? `${from.name} (copia)` : '', description: from?.description ?? '', permissions: from ? structuredClone(from.permissions) : {} });
  };
  const save = async () => {
    if (!editing) return;
    if (!editing.name.trim()) return toast('Ponle un nombre al rol', 'err');
    setBusy(true);
    try {
      const id = await saveRole(editing.id, editing.name, editing.description, editing.permissions);
      toast(editing.id ? 'Rol guardado: los cambios aplican de inmediato a quienes lo tienen' : 'Rol creado');
      setDraft(null);
      setSelId(id);
      roles.reload();
      s.reload();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!sel || !window.confirm(`¿Eliminar el rol «${sel.name}»?`)) return;
    setBusy(true);
    try {
      await deleteRole(sel.id);
      toast('Rol eliminado');
      setSelId(null);
      roles.reload();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  if (roles.error) return <ErrorState error={`No se pudieron cargar los roles: ${roles.error}`} onRetry={roles.reload} />;
  if (roles.loading && !roles.data) return <SkeletonRows n={5} h={44} />;
  return (
    <div className="rp">
      <section className="card rp-list" aria-label="Roles">
        {list.map((r) => (
          <button key={r.id} className="rp-it" aria-current={!draft?.id && draft ? false : sel?.id === r.id} onClick={() => pick(r)}>
            <Icon name={r.is_system ? 'shield' : 'key'} size="sm" />
            <span className="nm">
              {r.name}
              <div className="sub">
                {fmt(r.users)} {r.users === 1 ? 'persona' : 'personas'} · {r.key === 'admin' ? 'todos los permisos' : `${fmt(permCount(r.permissions))} de ${fmt(TOTAL)} permisos`}
              </div>
            </span>
            {r.is_system ? <span className="pill line">Base</span> : null}
          </button>
        ))}
        {draft && !draft.id ? (
          <div className="rp-it" style={{ padding: '9px 10px', fontSize: 13, fontWeight: 600, color: 'var(--p600)' }}>
            <Icon name="plus" size="sm" /> {draft.name || 'Rol nuevo'}
          </div>
        ) : null}
        {s.can('roles', 'create') ? (
          <button className="btn sm" style={{ width: '100%', marginTop: 8 }} onClick={() => startNew()}>
            <Icon name="plus" size="sm" />
            Nuevo rol
          </button>
        ) : null}
      </section>
      {editing ? (
        <section className="card pad">
          <div className="row wrap" style={{ gap: 10, alignItems: 'flex-end', marginBottom: 12 }}>
            <div className="fld" style={{ flex: '1 1 220px', margin: 0 }}>
              <label htmlFor="rp-name">Nombre del rol</label>
              <input id="rp-name" className="inp" value={editing.name} maxLength={60} disabled={locked || !canSave} onChange={(e) => setDraft({ ...editing, name: e.target.value })} placeholder="Ej.: Postventa Cashea" />
            </div>
            <div className="fld" style={{ flex: '2 1 320px', margin: 0 }}>
              <label htmlFor="rp-desc">Descripción</label>
              <input id="rp-desc" className="inp" value={editing.description} maxLength={200} disabled={locked || !canSave} onChange={(e) => setDraft({ ...editing, description: e.target.value })} placeholder="Para qué es este rol" />
            </div>
          </div>
          {locked ? (
            <p className="faint" style={{ fontSize: 12.5, marginTop: 0 }}>
              <Icon name="shield" size="xs" /> El rol Administrador siempre tiene todos los permisos: no se edita. Para algo parecido con menos permisos, duplícalo.
            </p>
          ) : null}
          <div className="tbl-wrap">
            <table className="rp-mx">
              <thead>
                <tr>
                  <th>Módulo</th>
                  {COLS.map((c) => (
                    <th key={c}>{ACTION_LABEL[c]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {PERM_CATALOG.map((m) => {
                  const p = editing.permissions?.[m.key] ?? {};
                  return (
                    <tr key={m.key} className={p.view ? '' : 'off'}>
                      <td>
                        <b>{m.name}</b>
                        {m.extra ? (
                          <div className="xtra">
                            {Object.entries(m.extra).map(([a, label]) => (
                              <label key={a}>
                                <input type="checkbox" checked={!!p[a as PermAction]} disabled={locked || !canSave} onChange={(e) => setAct(m.key, a as PermAction, e.target.checked)} />
                                {label}
                              </label>
                            ))}
                          </div>
                        ) : null}
                      </td>
                      {COLS.map((c) =>
                        m.actions.includes(c) ? (
                          <td key={c}>
                            <input type="checkbox" aria-label={`${ACTION_LABEL[c]} · ${m.name}`} checked={!!p[c]} disabled={locked || !canSave} onChange={(e) => setAct(m.key, c, e.target.checked)} />
                          </td>
                        ) : (
                          <td key={c} className="na" aria-label="No aplica">
                            —
                          </td>
                        ),
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="faint" style={{ fontSize: 12, margin: '10px 0 14px' }}>
            Sin «Ver» el módulo no aparece en el menú. Marcar crear, editar o eliminar activa «Ver». Nadie puede dar permisos que no tiene.
          </p>
          <div className="row wrap" style={{ gap: 8 }}>
            {sel && !draft?.id && !draft && !sel.is_system && s.can('roles', 'delete') ? (
              <button className="btn danger" onClick={remove} disabled={busy || sel.users > 0} title={sel.users > 0 ? 'Primero cámbiales el rol a las personas que lo tienen' : undefined}>
                <Icon name="trash" size="sm" />
                Eliminar rol
              </button>
            ) : null}
            {sel && !draft && s.can('roles', 'create') ? (
              <button className="btn" onClick={() => startNew(sel)} disabled={busy}>
                <Icon name="copy" size="sm" />
                Duplicar
              </button>
            ) : null}
            <span style={{ flex: 1 }} />
            {dirty ? (
              <button className="btn" onClick={() => setDraft(null)} disabled={busy}>
                Descartar
              </button>
            ) : null}
            {!locked && canSave ? (
              <button className="btn pri" onClick={save} disabled={busy || !dirty}>
                <Icon name="check" size="sm" />
                {busy ? 'Guardando…' : editing.id ? 'Guardar rol' : 'Crear rol'}
              </button>
            ) : null}
          </div>
        </section>
      ) : (
        <Empty icon="shield" title="Sin roles" />
      )}
    </div>
  );
}

// ======================= ETIQUETAS =======================
function Etiquetas() {
  const s = useSession();
  const toast = useToast();
  const [k, setK] = useState(0);
  const { defs, reload } = useLabelDefs(k);
  const [edit, setEdit] = useState<Partial<LabelDef> | null>(null);
  const sorted = useMemo(() => defs.slice().sort((a, b) => a.position - b.position || a.name.localeCompare(b.name)), [defs]);
  const toggle = async (d: LabelDef, active: boolean) => {
    try {
      await saveLabelDef({ ...d, active });
      reload();
      setK((x) => x + 1);
    } catch (e) {
      toast(errMsg(e), 'err');
    }
  };
  return (
    <section className="card">
      <div className="card-h">
        <div style={{ flex: 1 }}>
          <h3 style={{ margin: 0, fontSize: 14 }}>Etiquetas de conversación</h3>
          <p className="faint" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Dividen un mismo embudo (p. ej. por canal de venta: Cashea, Shopify, Odoo; o Al mayor). Si a una persona le pones etiquetas en Usuarios, solo ve las conversaciones con esas
            etiquetas.
          </p>
        </div>
        {s.can('etiquetas', 'create') ? (
          <button className="btn pri" onClick={() => setEdit({ color: 'blue', active: true })}>
            <Icon name="plus" size="sm" />
            Nueva etiqueta
          </button>
        ) : null}
      </div>
      {!sorted.length ? <Empty icon="tag" title="Aún no hay etiquetas" /> : null}
      {sorted.length ? (
        <div className="tbl-wrap">
          <table className="t mcards">
            <thead>
              <tr>
                <th>Etiqueta</th>
                <th>Para qué</th>
                <th>Cómo se pone</th>
                <th>Activa</th>
                <th aria-label="Acciones" />
              </tr>
            </thead>
            <tbody>
              {sorted.map((d) => (
                <tr key={d.id}>
                  <td>
                    <LabelChip def={d} />
                  </td>
                  <td data-label="Para qué" style={{ fontSize: 12.5, whiteSpace: 'normal' }}>
                    {d.description ?? '—'}
                  </td>
                  <td data-label="Cómo se pone" style={{ fontSize: 12.5, whiteSpace: 'normal' }}>
                    {d.auto_rule ? AUTO_RULE_LABEL[d.auto_rule] : 'Manual, desde la ficha de la conversación'}
                  </td>
                  <td data-label="Activa">
                    <Toggle checked={d.active} onChange={(v) => toggle(d, v)} label={`Activar ${d.name}`} disabled={!s.can('etiquetas', 'edit')} />
                  </td>
                  <td data-m="acts" style={{ textAlign: 'right' }}>
                    {s.can('etiquetas', 'edit') ? (
                      <button className="btn xs" onClick={() => setEdit(d)}>
                        <Icon name="edit" size="xs" />
                        Editar
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {edit ? (
        <LabelEditor
          def={edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            reload();
            setK((x) => x + 1);
          }}
        />
      ) : null}
    </section>
  );
}

function LabelEditor({ def, onClose, onSaved }: { def: Partial<LabelDef>; onClose: () => void; onSaved: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [name, setName] = useState(def.name ?? '');
  const [color, setColor] = useState<LabelColor>((def.color as LabelColor) ?? 'blue');
  const [desc, setDesc] = useState(def.description ?? '');
  const [open, setOpen] = useState(def.sees_unlabeled ?? true);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!name.trim()) return toast('Ponle un nombre', 'err');
    setBusy(true);
    try {
      await saveLabelDef({ ...def, country: s.country, name, color, description: desc, sees_unlabeled: open });
      toast(def.id ? 'Etiqueta guardada' : 'Etiqueta creada');
      onSaved();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!def.id || !window.confirm(`¿Eliminar la etiqueta «${def.name}»? Las conversaciones que la tienen la conservan como texto, pero deja de verse y de filtrar.`)) return;
    setBusy(true);
    try {
      await deleteLabelDef(def.id);
      toast('Etiqueta eliminada');
      onSaved();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={def.id ? 'Editar etiqueta' : 'Nueva etiqueta'} onClose={onClose} width={480}>
      <div className="fld">
        <label htmlFor="lb-name">Nombre</label>
        <input id="lb-name" className="inp" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoFocus />
      </div>
      <div className="fld">
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>Color</span>
        <div className="swatches" role="group" aria-label="Color">
          {LABEL_COLORS.map((c) => (
            <button key={c} type="button" className={`clbl c-${c}`} aria-pressed={color === c} aria-label={LABEL_COLOR_NAME[c]} title={LABEL_COLOR_NAME[c]} onClick={() => setColor(c)} />
          ))}
        </div>
        <div style={{ marginTop: 8 }}>
          Vista previa: <LabelChip def={{ ...(def as LabelDef), name: name || 'Etiqueta', color }} />
        </div>
      </div>
      <div className="fld">
        <label htmlFor="lb-desc">Para qué (opcional)</label>
        <input id="lb-desc" className="inp" value={desc} maxLength={200} onChange={(e) => setDesc(e.target.value)} />
      </div>
      <label className="between" style={{ fontSize: 13, marginBottom: 12, gap: 12 }}>
        <span>
          También ve lo que aún no tiene etiqueta
          <small className="faint" style={{ display: 'block', fontSize: 12 }}>
            Quien tenga esta etiqueta en su alcance ve y recibe además las conversaciones de su embudo sin etiqueta de color (p. ej. un pedido aún sin identificar). Apágalo para equipos que solo deben ver lo suyo, como Al mayor.
          </small>
        </span>
        <Toggle checked={open} onChange={setOpen} label="También ve lo que aún no tiene etiqueta" />
      </label>
      {def.auto_rule ? <p className="faint" style={{ fontSize: 12.5 }}>{AUTO_RULE_LABEL[def.auto_rule]}. Puedes cambiarle el nombre y el color; la regla sigue igual.</p> : null}
      <div className="row" style={{ gap: 8 }}>
        {def.id && !def.auto_rule && s.can('etiquetas', 'delete') ? (
          <button className="btn danger" onClick={remove} disabled={busy}>
            <Icon name="trash" size="sm" />
            Eliminar
          </button>
        ) : null}
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={onClose}>
          Cancelar
        </button>
        <button className="btn pri" onClick={save} disabled={busy}>
          {busy ? 'Guardando…' : 'Guardar'}
        </button>
      </div>
    </Modal>
  );
}
