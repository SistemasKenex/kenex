'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from '../Icon';
import { Avatar, ErrorState, Loading, Menu, ToastProvider, useToast } from '../ui';
import { ChangePassword } from './ChangePassword';
import { CommandK } from './CommandK';
import { FxRateBadge } from './FxRate';
import { RoundRobinWidget } from './RoundRobin';
import { AlertsWidget } from './Alerts';
import { BoostySupport } from './BoostySupport';
import { NewVersionBanner } from './NewVersion';
import { TeamPopups } from './TeamPopups';
import { Asistente } from './Asistente';
import { TutorialButton } from './Tutorial';
import { SessionProvider, useSession, type BrandFilter } from '@/lib/session';
import { NAV_SECTIONS, ROUTES, canAccess, firstRoute, missingSource, routeFor, type RouteKey } from '@/lib/nav';
import { ROLE_LABEL } from '@/lib/labels';
import { useNavPref } from '@/lib/sidePanelPref';
import { useMediaQuery } from '@/lib/hooks';

export function AdminShell({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <ToastProvider>
        <ShellInner>{children}</ShellInner>
      </ToastProvider>
    </SessionProvider>
  );
}

function ShellInner({ children }: { children: ReactNode }) {
  const s = useSession();
  const pathname = usePathname();
  const route = routeFor(pathname);
  const router = useRouter();
  const [cmdk, setCmdk] = useState(false);
  // Phones: the nav is an off-canvas drawer opened from the top bar; it closes on every navigation.
  const [navOpen, setNavOpen] = useState(false);
  const [navPath, setNavPath] = useState(pathname);
  // Tablet and desktop: the nav collapses to nothing from the arrow on its edge, for more room on small screens (Gabriel, 6-dic).
  const [navShown, toggleNav] = useNavPref(s.userId);
  const phone = useMediaQuery('(max-width: 767px)');
  const navHidden = !navShown && !phone;
  if (navPath !== pathname) {
    setNavPath(pathname);
    setNavOpen(false);
  }

  // /inbox is the default landing after login: a role without Inbox (campañas) goes to its first screen instead of
  // "Sin acceso" (seen in the Playwright run, 6-dic).
  const home = s.perms ? firstRoute(s.can) : undefined;
  const landing = s.status === 'ready' && s.perms && pathname === '/inbox' && !canAccess(s.can, 'inbox') ? (home?.key ?? null) : null;
  useEffect(() => {
    const to = landing ? ROUTES.find((r) => r.key === landing)?.href : null;
    if (to) router.replace(to);
  }, [landing, router]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdk(true);
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  let body: ReactNode = children;
  if (s.status === 'loading') body = <Loading label="Cargando tu sesión…" />;
  else if (s.status === 'error')
    body = (
      <div className="page">
        <ErrorState error={`No se pudo cargar tu sesión: ${s.error}`} onRetry={s.reload} />
      </div>
    );
  else if (s.status === 'ready' && !s.role)
    body = (
      <div className="page">
        <div className="card pad noacc">
          <Icon name="shield" size="lg" />
          <h2>Tu usuario no tiene acceso a {s.country}</h2>
          <p>Pide a un administrador que te asigne un rol (asesor, supervisor, admin o campañas) en este país.</p>
          <button className="btn" onClick={s.signOut}>
            <Icon name="logout" size="sm" />
            Cerrar sesión
          </button>
        </div>
      </div>
    );
  else if (s.status === 'ready' && !s.perms) body = <Loading label="Cargando tus permisos…" />;
  else if (route && !canAccess(s.can, route.key))
    body = (
      <div className="page">
        <div className="card pad noacc">
          <Icon name="shield" size="lg" />
          <h2>Sin acceso a {route.title}</h2>
          <p>
            Tu rol (<b>{s.roleName ?? '—'}</b>) no incluye esta pantalla. En Kenex el permiso se aplica en la base de datos (RLS), no solo en el
            menú: aunque se abra el enlace, la consulta no devuelve datos.
          </p>
          {home ? (
            <Link className="btn pri" href={home.href}>
              Ir a {home.label}
            </Link>
          ) : null}
        </div>
      </div>
    );

  const missing = route && s.status === 'ready' && s.role ? missingSource(route.key, s.country) : null;
  if (missing && route && s.perms && canAccess(s.can, route.key))
    body = (
      <div className="page">
        <div className="card pad noacc">
          <Icon name="db" size="lg" />
          <h2>
            {route.title}: falta conectar el {missing} de {s.countries.find((c) => c.code === s.country)?.name ?? s.country}
          </h2>
          <p>Esta pantalla se llena con los datos de {missing}. Mientras tanto, el Inbox, las Etapas y las Plantillas de este país funcionan normalmente.</p>
        </div>
      </div>
    );

  return (
    <div className={`app ${navOpen ? 'nav-open' : ''} ${navShown ? '' : 'nav-collapsed'}`}>
      <Nav pathname={pathname} hidden={navHidden} />
      <button
        type="button"
        className="nav-toggle"
        onClick={toggleNav}
        aria-controls="main-nav"
        aria-expanded={navShown}
        aria-label={navShown ? 'Ocultar menú' : 'Mostrar menú'}
        title={navShown ? 'Ocultar menú' : 'Mostrar menú'}
      >
        <Icon name="right" size="xs" />
      </button>
      {navOpen ? <div className="nav-scrim" onClick={() => setNavOpen(false)} aria-hidden="true" /> : null}
      <div className="main">
        <TopBar routeKey={route?.key} title={route?.title ?? 'Kenex'} crumb={route?.crumb ?? ''} onSearch={() => setCmdk(true)} onMenu={() => setNavOpen((v) => !v)} navOpen={navOpen} />
        <main className="view" id="view" tabIndex={-1}>
          {body}
        </main>
      </div>
      {cmdk ? <CommandK onClose={() => setCmdk(false)} /> : null}
      <NewVersionBanner />
      <TeamPopups />
      <Asistente />
    </div>
  );
}

function Nav({ pathname, hidden }: { pathname: string; hidden: boolean }) {
  const s = useSession();
  const items = s.perms ? ROUTES.filter((r) => canAccess(s.can, r.key)) : [];
  // folded sections, kept per browser; the section of the open screen always shows
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem('kenex.nav.closed') ?? '{}');
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read the stored choice after mount
      if (v && typeof v === 'object') setClosed(v);
    } catch {
      /* ignore */
    }
  }, []);
  const toggle = (k: string) =>
    setClosed((c) => {
      const next = { ...c, [k]: !c[k] };
      try {
        localStorage.setItem('kenex.nav.closed', JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  const active = routeFor(pathname)?.section;
  const sections = NAV_SECTIONS.map((sec) => ({ ...sec, list: items.filter((r) => r.section === sec.key) })).filter((x) => x.list.length);
  // with a single section (a narrow role) there is nothing to fold
  const foldable = sections.length > 1;
  return (
    <nav className="nav" id="main-nav" aria-label="Navegación principal" inert={hidden} aria-hidden={hidden || undefined}>
      <div className="brand">
        <span className="wordmark" aria-label="Kenex">
          ken<b>e</b>x
        </span>
        <small>Service</small>
      </div>
      <div className="nav-scroll">
        {sections.map(({ key, label, list }) => {
          const isClosed = foldable && !!closed[key] && active !== key;
          return (
            <div key={key} className={`nav-grp ${isClosed ? 'closed' : ''}`}>
              {foldable ? (
                <button type="button" className="nav-sec-btn" aria-expanded={!isClosed} aria-controls={`nav-${key}`} onClick={() => toggle(key)}>
                  {label}
                  {isClosed ? <span className="n">{list.length}</span> : null}
                  <Icon name="down" size="xs" className="chev" />
                </button>
              ) : (
                <div className="nav-sec">{label}</div>
              )}
              <div className="nav-items" id={`nav-${key}`}>
                {list.map((r) => {
                  const on = pathname === r.href || pathname.startsWith(r.href + '/');
                  return (
                    <Link key={r.key} className={`item ${on ? 'on' : ''}`} href={r.href} title={r.label} aria-current={on ? 'page' : undefined}>
                      <Icon name={r.icon} size="lg" />
                      <span className="lbl">{r.label}</span>
                    </Link>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <div className="nav-foot">
        <FxRateBadge drop="up" />
        <div className="health" title={s.status === 'preview' ? 'Sin conexión a Supabase (vista previa de desarrollo)' : 'Conectado'}>
          <span className="pulse" style={s.status === 'preview' ? { background: '#E5A800', boxShadow: '0 0 0 3px rgba(229,168,0,.18)' } : undefined} />
          <span className="txt">{s.status === 'preview' ? 'Vista previa · sin Supabase' : `Conectado · ${s.country}`}</span>
        </div>
      </div>
    </nav>
  );
}

function TopBar({ routeKey, title, crumb, onSearch, onMenu, navOpen }: { routeKey?: RouteKey; title: string; crumb: string; onSearch: () => void; onMenu: () => void; navOpen: boolean }) {
  const s = useSession();
  const toast = useToast();
  const [dark, setDark] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  useEffect(() => {
    let t: string | null = null;
    try {
      t = localStorage.getItem('kenex.theme');
    } catch {
      /* ignore */
    }
    if (t === 'dark') {
      document.documentElement.dataset.theme = 'dark';
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sync with persisted theme after mount
      setDark(true);
    }
  }, []);
  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.dataset.theme = next ? 'dark' : 'light';
    try {
      localStorage.setItem('kenex.theme', next ? 'dark' : 'light');
    } catch {
      /* ignore */
    }
  };
  const name = s.profile?.full_name || s.email || (s.status === 'preview' ? 'Vista previa' : '…');
  // Only the brands this user may see (0446): one brand = one tab; "Todas" only with both.
  const brands = ([
    ['all', 'Todas'],
    ['cubitt', 'Cubitt'],
    ['casio', 'Casio'],
  ] as [BrandFilter, string][]).filter(([k]) => !s.allowedBrands || (k === 'all' ? s.allowedBrands.length > 1 : s.allowedBrands.includes(k)));
  const showPresence = s.can('conversaciones', 'edit') && !s.can('configuracion', 'edit');
  return (
    <header className="top">
      <button className="iconbtn navbtn" onClick={onMenu} aria-label="Menú" aria-expanded={navOpen} aria-controls="main-nav">
        <Icon name={navOpen ? 'x' : 'list'} size="lg" />
      </button>
      <div className="ttl">
        <div className="crumb">{crumb}</div>
        <div className="ttl-h">
          <h1>{title}</h1>
          {routeKey && s.status !== 'preview' ? <TutorialButton module={routeKey} title={title} /> : null}
        </div>
      </div>
      <div className="seg seg-country" role="group" aria-label="País">
        {/* countries not yet active (CO, PA) stay hidden until they open (Gabriel, 9-dic) */}
        {s.countries.filter((c) => c.active).map((c) => (
          <button
            key={c.code}
            aria-pressed={s.country === c.code}
            disabled={!c.active}
            title={c.active ? c.name : `${c.name} · próximamente`}
            onClick={() => s.setCountry(c.code)}
          >
            <span className="flag">{c.code}</span>
            {c.active ? c.name : <span className="soon">Pronto</span>}
          </button>
        ))}
      </div>
      <div className="seg seg-brand" role="group" aria-label="Marca">
        {brands.map(([k, l]) => (
          <button key={k} aria-pressed={s.brand === k} onClick={() => s.setBrand(k)}>
            {l}
          </button>
        ))}
      </div>
            <button className="searchbtn" onClick={onSearch} aria-label="Buscar en todo (Ctrl+K)">
        <Icon name="search" />
        <span>Buscar contactos, mensajes, pedidos…</span>
        <kbd>Ctrl K</kbd>
      </button>
      <span className="sp" />
      <AlertsWidget />
      <RoundRobinWidget />
      {s.status === 'preview' ? (
        <span className="proto" title="Supabase aún no está configurado en este entorno: la app muestra estados vacíos">
          Sin Supabase<span className="long"> · vista previa</span>
        </span>
      ) : null}
      <button className="iconbtn themebtn" onClick={toggleTheme} aria-label={dark ? 'Activar modo claro' : 'Activar modo oscuro'} title={dark ? 'Modo claro' : 'Modo oscuro'}>
        <Icon name={dark ? 'sun' : 'moon'} size="lg" />
      </button>
      {showPresence ? (
        <Menu
          label="Presencia"
          align="right"
          button={
            <button className={`presbtn ${s.presence === 'online' ? 'on' : 'away'}`} title={s.presence === 'online' ? 'Recibes conversaciones nuevas de tus colas' : 'No recibes conversaciones nuevas'}>
              <i />
              <span>{s.presence === 'online' ? 'En línea' : 'Ausente'}</span>
              <Icon name="down" size="xs" />
            </button>
          }
        >
          {(close) => (
            <>
              <div className="pg">Presencia</div>
              {(['online', 'away'] as const).map((p) => (
                <button
                  key={p}
                  className="po"
                  onClick={() => {
                    s.setPresence(p);
                    close();
                  }}
                >
                  <span className={`pres ${p === 'online' ? 'on' : 'away'}`}>
                    <i />
                  </span>
                  {p === 'online' ? 'En línea' : 'Ausente'}
                  {s.presence === p ? (
                    <span className="c">
                      <Icon name="check" size="xs" />
                    </span>
                  ) : null}
                </button>
              ))}
              <div className="faint" style={{ fontSize: 11, padding: '4px 8px 6px', maxWidth: 250 }}>
                Si la app pierde el latido 3 min, pasas a desconectado sola.
              </div>
            </>
          )}
        </Menu>
      ) : null}
      {/* Soporte Boosty: «Ticket» button, right before the user menu */}
      <BoostySupport name={s.profile?.full_name ?? null} email={s.email ?? null} ready={s.status === 'ready'} />
      <Menu
        label="Menú de usuario"
        align="right"
        button={
          <button className="user" aria-label={`${name} · menú de usuario`}>
            <Avatar name={name} size="sm" />
            <span className="txt">
              <span className="nm">{name}</span>
              <span className="rl">{s.roleName ?? (s.role ? ROLE_LABEL[s.role] : '—')}</span>
            </span>
            <Icon name="down" size="xs" />
          </button>
        }
      >
        {(close) => (
          <>
            <div className="umh">
              <Avatar name={name} />
              <div style={{ minWidth: 0 }}>
                <b>{name}</b>
                <div className="faint ell" style={{ fontSize: 12 }}>
                  {s.email ?? '—'}
                </div>
                <span className={`rolepill ${s.role ? { admin: 'r-admin', supervisor: 'r-sup', agent: 'r-asesor', campaigns: 'r-camp' }[s.role] : ''}`} style={{ marginTop: 4 }}>
                  {s.roleName ?? (s.role ? ROLE_LABEL[s.role] : 'Sin rol')} · {s.country}
                </span>
              </div>
            </div>
            <div className="m-only">
              <div className="pg">Marca</div>
              <div className="seg m-seg" role="group" aria-label="Marca">
                {brands.map(([k, l]) => (
                  <button key={k} aria-pressed={s.brand === k} onClick={() => s.setBrand(k)}>
                    {l}
                  </button>
                ))}
              </div>
              <button
                className="po"
                onClick={() => {
                  toggleTheme();
                  close();
                }}
              >
                <Icon name={dark ? 'sun' : 'moon'} size="sm" />
                {dark ? 'Modo claro' : 'Modo oscuro'}
              </button>
              {/* On phones the Boosty «Ticket» button leaves the top bar (responsive.css) and lives here */}
              <button
                className="po"
                onClick={() => {
                  close();
                  (window as unknown as { BoostySupport?: { open: () => void } }).BoostySupport?.open();
                }}
              >
                <Icon name="msg" size="sm" />
                Ticket de soporte a Boosty
              </button>
            </div>
            {s.email ? (
              <button
                className="po"
                onClick={() => {
                  close();
                  setPwOpen(true);
                }}
              >
                <Icon name="key" size="sm" />
                Cambiar mi contraseña
              </button>
            ) : null}
            <button className="po" onClick={s.signOut}>
              <Icon name="logout" size="sm" />
              Cerrar sesión
            </button>
          </>
        )}
      </Menu>
      {pwOpen && s.email ? (
        <ChangePassword
          email={s.email}
          onClose={() => setPwOpen(false)}
          onDone={() => {
            setPwOpen(false);
            toast('Contraseña actualizada');
          }}
        />
      ) : null}
    </header>
  );
}
