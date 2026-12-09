'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PREVIEW_WITHOUT_SUPABASE, SUPABASE_CONFIGURED } from './env';
import { supabase } from './supabase/client';
import { errMsg } from './format';
import type { Country, Membership, PresenceStatus, Profile, Role } from './types';
import { allPerms, type PermAction, type Perms } from './permissions';

export type BrandFilter = 'all' | 'cubitt' | 'casio';

export interface Session {
  status: 'loading' | 'ready' | 'error' | 'preview';
  error: string | null;
  userId: string | null;
  email: string | null;
  profile: Profile | null;
  memberships: Membership[];
  /** Brands this user may see in the selected country (0446); null = both. */
  allowedBrands: string[] | null;
  countries: Country[]; // countries the user can operate (active ones first)
  allCountries: Country[];
  country: string; // selected country code
  setCountry: (c: string) => void;
  brand: BrandFilter;
  setBrand: (b: BrandFilter) => void;
  role: Role | null; // base level in the selected country (derived from the role's permissions, 0477)
  /** Name(s) of the user's role in the selected country (Roles y permisos). */
  roleName: string | null;
  /** Permissions of the user's role in the selected country; null while loading. */
  perms: Perms | null;
  /** Can the user do module.action in the selected country? (the database enforces it too) */
  can: (module: string, action?: PermAction) => boolean;
  /** Funnels and labels the user is limited to in the selected country; null = all. */
  scope: { verticals: string[] | null; labels: string[] | null };
  isAdmin: boolean; // can edit the configuration of the country
  canSupervise: boolean; // sees conversations of other advisors (conversaciones.see_others)
  presence: PresenceStatus;
  setPresence: (p: PresenceStatus) => void;
  signOut: () => Promise<void>;
  reload: () => void;
}

const RANK: Record<Role, number> = { admin: 4, supervisor: 3, agent: 2, campaigns: 1 };
const PREVIEW_COUNTRIES: Country[] = [
  { code: 'VE', name: 'Venezuela', timezone: 'America/Caracas', currency: 'USD', locale: 'es-VE', ai_enabled: true, marketing_enabled: true, active: true },
  { code: 'PA', name: 'Panamá', timezone: 'America/Panama', currency: 'USD', locale: 'es-PA', ai_enabled: true, marketing_enabled: true, active: false },
  { code: 'CO', name: 'Colombia', timezone: 'America/Bogota', currency: 'COP', locale: 'es-CO', ai_enabled: true, marketing_enabled: true, active: false },
];

const Ctx = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession must be used inside <SessionProvider>');
  return s;
}

function readLS(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}
function writeLS(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

export function effectiveRole(profile: Profile | null, memberships: Membership[], country: string): Role | null {
  if (profile?.is_platform_admin) return 'admin';
  let best: Role | null = null;
  for (const m of memberships) {
    if (!m.active) continue;
    if (m.country !== null && m.country !== country) continue;
    if (!best || RANK[m.role] > RANK[best]) best = m.role;
  }
  return best;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Session['status']>(PREVIEW_WITHOUT_SUPABASE ? 'preview' : 'loading');
  const [error, setError] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [allCountries, setAllCountries] = useState<Country[]>(PREVIEW_WITHOUT_SUPABASE ? PREVIEW_COUNTRIES : []);
  const [country, setCountryState] = useState<string>('VE');
  const [brand, setBrandState] = useState<BrandFilter>('all');
  const [presence, setPresenceState] = useState<PresenceStatus>('online');
  const [tick, setTick] = useState(0);
  const [permState, setPermState] = useState<{ country: string; perms: Perms; roleName: string | null; verticals: string[] | null; labels: string[] | null } | null>(null);

  // Restore UI preferences after mount (avoids SSR/CSR mismatch).
  useEffect(() => {
    const c = readLS('kenex.country', 'VE');
    const b = readLS('kenex.brand', 'all') as BrandFilter;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate from localStorage once after mount
    setCountryState(c);
    setBrandState(b === 'cubitt' || b === 'casio' ? b : 'all');
  }, []);

  useEffect(() => {
    if (!SUPABASE_CONFIGURED) return;
    let cancelled = false;
    (async () => {
      try {
        const sb = supabase();
        const { data: u, error: ue } = await sb.auth.getUser();
        if (ue || !u.user) throw ue ?? new Error('Sin sesión');
        const uid = u.user.id;
        const [p, m, c] = await Promise.all([
          sb.from('profiles').select('id, full_name, email, avatar_url, is_platform_admin, active').eq('id', uid).maybeSingle(),
          sb.from('memberships').select('id, user_id, country, role, max_concurrent, active, brands').eq('user_id', uid).eq('active', true),
          sb.from('countries').select('code, name, timezone, currency, locale, ai_enabled, marketing_enabled, active').order('active', { ascending: false }).order('code'),
        ]);
        if (p.error) throw p.error;
        if (m.error) throw m.error;
        if (c.error) throw c.error;
        if (cancelled) return;
        setUserId(uid);
        setEmail(u.user.email ?? null);
        setProfile((p.data as Profile | null) ?? null);
        setMemberships((m.data as Membership[]) ?? []);
        setAllCountries((c.data as Country[]) ?? []);
        setStatus('ready');
        setError(null);
      } catch (e) {
        if (cancelled) return;
        setError(errMsg(e));
        setStatus('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tick]);

  const countries = useMemo(() => {
    if (status === 'preview') return PREVIEW_COUNTRIES;
    if (profile?.is_platform_admin || memberships.some((m) => m.country === null)) return allCountries;
    const allowed = new Set(memberships.map((m) => m.country));
    return allCountries.filter((c) => allowed.has(c.code));
  }, [status, profile, memberships, allCountries]);

  // Keep the selected country valid for this user.
  useEffect(() => {
    if (!countries.length) return;
    if (!countries.some((c) => c.code === country && c.active)) {
      const first = countries.find((c) => c.active) ?? countries[0];
      // eslint-disable-next-line react-hooks/set-state-in-effect -- correct an invalid persisted country
      setCountryState(first.code);
    }
  }, [countries, country]);

  const role: Role | null = status === 'preview' ? 'admin' : effectiveRole(profile, memberships, country);

  // Brand scope (0446, enforced by RLS too): admins and memberships without brands see both; otherwise only theirs.
  const allowedBrands = useMemo<string[] | null>(() => {
    if (status !== 'ready' || profile?.is_platform_admin) return null;
    const ms = memberships.filter((m) => m.active && (m.country === null || m.country === country));
    if (!ms.length || ms.some((m) => m.role === 'admin' || !m.brands?.length)) return null;
    return [...new Set(ms.flatMap((m) => m.brands ?? []))];
  }, [status, profile, memberships, country]);
  // A one-brand user always works in that brand; a stored "all" or the other brand is corrected.
  useEffect(() => {
    if (!allowedBrands) return;
    if (brand === 'all' ? allowedBrands.length === 1 : !allowedBrands.includes(brand)) {
      const b = (allowedBrands.length === 1 ? allowedBrands[0] : 'all') as BrandFilter;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- correct a brand outside the user's scope
      setBrandState(b);
      writeLS('kenex.brand', b);
    }
  }, [allowedBrands, brand]);

  // Permissions of the role in the selected country (0477)
  useEffect(() => {
    if (status !== 'ready') return;
    let cancelled = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- function newer than the generated types
    (supabase() as any)
      .rpc('my_permissions', { p_country: country })
      .then(({ data }: { data: { all?: boolean; perms?: Perms; roles?: string[]; verticals?: string[] | null; labels?: string[] | null } | null }) => {
        if (cancelled) return;
        setPermState({
          country,
          perms: data?.all ? allPerms() : (data?.perms ?? {}),
          roleName: data?.all ? 'Administrador de plataforma' : (data?.roles ?? []).join(' + ') || null,
          verticals: data?.verticals ?? null,
          labels: data?.labels ?? null,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [status, country, tick]);
  const perms: Perms | null = status === 'preview' ? allPerms() : permState?.country === country ? permState.perms : null;
  const can = useCallback((module: string, action: PermAction = 'view') => !!perms?.[module]?.[action], [perms]);

  // Presence heartbeat every 30 s (PLAN §5b.2). 0523: the status lives in the database. The beat only refreshes
  // last_seen_at and reads the stored status back, so «Ausente» survives a reload or a second tab; only setPresence
  // (the advisor's own choice) changes it.
  // A beat already in flight when the advisor changes status would bring back the old one: each change bumps this
  // counter and a beat that started before it is ignored.
  const presenceSeq = useRef(0);
  useEffect(() => {
    if (status !== 'ready' || !userId) return;
    const beat = () => {
      const seq = presenceSeq.current;
      supabase()
        .rpc('presence_beat' as never)
        .then(({ data }) => {
          if (seq !== presenceSeq.current) return;
          if (data === 'online' || data === 'away') setPresenceState(data);
        });
    };
    beat();
    const t = setInterval(beat, 30000);
    return () => clearInterval(t);
  }, [status, userId]);
  const setPresence = useCallback((p: PresenceStatus) => {
    presenceSeq.current += 1;
    setPresenceState(p);
    // supabase-js builders are lazy: the request only leaves on then/await. Until 9-dic-2026 this was
    // `void supabase().rpc(...)`, so «Ausente» never reached the database and a reload brought back «En línea».
    supabase()
      .rpc('presence_set' as never, { p_status: p } as never)
      .then(({ error }) => {
        if (error) console.error('presence_set', error.message);
      });
  }, []);

  const setCountry = useCallback((c: string) => {
    setCountryState(c);
    writeLS('kenex.country', c);
  }, []);
  const setBrand = useCallback((b: BrandFilter) => {
    setBrandState(b);
    writeLS('kenex.brand', b);
  }, []);
  const signOut = useCallback(async () => {
    if (SUPABASE_CONFIGURED) {
      try {
        if (userId) await supabase().rpc('presence_sign_out' as never);
      } catch {
        /* best effort */
      }
      await supabase().auth.signOut();
    }
    // Full reload on purpose: drops every in-memory cache and Realtime channel of the previous user.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = '/login';
  }, [userId]);

  const value: Session = {
    status,
    error,
    userId,
    email,
    profile,
    memberships,
    allowedBrands,
    countries,
    allCountries,
    country,
    setCountry,
    brand,
    setBrand,
    role,
    roleName: status === 'preview' ? 'Administrador' : permState?.country === country ? permState.roleName : null,
    perms,
    can,
    scope: { verticals: permState?.country === country ? permState.verticals : null, labels: permState?.country === country ? permState.labels : null },
    isAdmin: can('configuracion', 'edit'),
    canSupervise: can('conversaciones', 'see_others'),
    presence,
    setPresence,
    signOut,
    reload: () => setTick((t) => t + 1),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
