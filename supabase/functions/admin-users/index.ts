// User administration from the admin panel: invite, resend, copy link, revoke, deactivate/reactivate, update
// role/country/queues, password reset, list invitations, accept. Deployed WITH JWT verification.
// Permissions (checked here with the service role, mirrored by RLS on user_invitations):
//   platform admin → everything · country admin / supervisor → only their country, never admin roles,
//   never people with admin rights or with access to other countries.
// Email goes through Resend (_shared/email). If the sender is not verified yet, the invitation is still created
// with status email_pending and the admin can copy the link and share it by another channel.
import { json, preflight } from "../_shared/http.ts";
import { serviceClient, userClient } from "../_shared/supa.ts";
import { inviteEmail, resetEmail, ROLE_LABEL_ES } from "../_shared/email/templates.ts";
import { sendEmail } from "../_shared/email/resend.ts";

type Role = "admin" | "supervisor" | "agent" | "campaigns";
const ROLES: Role[] = ["admin", "supervisor", "agent", "campaigns"];
const RANK: Record<Role, number> = { admin: 4, supervisor: 3, agent: 2, campaigns: 1 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ACCEPT_PATH = "/login/bienvenida";
const APP_ORIGINS = [/^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/, /^https:\/\/kenex\.vercel\.app$/, /^https:\/\/kenex-[a-z0-9-]+-kenextrading\.vercel\.app$/];

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

interface Membership {
  id: string;
  user_id: string;
  country: string | null;
  role: Role;
  max_concurrent: number;
  active: boolean;
}
type Perms = Record<string, Record<string, boolean>>;
interface Caller {
  id: string;
  name: string | null;
  platformAdmin: boolean;
  memberships: Membership[];
  /** 0477: permissions of the caller's role per country (my_permissions with the caller's JWT). */
  perms: Record<string, Perms>;
}
interface RoleRow {
  id: string;
  key: string | null;
  name: string;
  base_role: Role;
  permissions: Perms;
}
interface Target {
  id: string;
  email: string | null;
  full_name: string | null;
  active: boolean;
  is_platform_admin: boolean;
  memberships: Membership[];
}

const svc = () => serviceClient();

// ---------- config ----------
function ttlMinutes(): number {
  // Supabase Auth mailer_otp_exp of this project = 3600 s (verified 5-dic-2026 via Management API).
  const n = Number(Deno.env.get("KENEX_AUTH_LINK_TTL_MIN") ?? "60");
  return Number.isFinite(n) && n > 0 ? n : 60;
}
function ttlLabel(): string {
  const m = ttlMinutes();
  if (m % 60 === 0) {
    const h = m / 60;
    return h === 1 ? "1 hora" : h === 24 ? "24 horas" : `${h} horas`;
  }
  return `${m} minutos`;
}
function appBase(requested: unknown): string {
  const r = typeof requested === "string" ? requested.trim().replace(/\/+$/, "") : "";
  if (r && APP_ORIGINS.some((re) => re.test(r))) return r;
  return (Deno.env.get("KENEX_APP_URL") ?? "https://kenex.vercel.app").replace(/\/+$/, "");
}

// ---------- caller / permissions ----------
async function loadCaller(uid: string, db: NonNullable<ReturnType<typeof userClient>>): Promise<Caller> {
  const [p, m] = await Promise.all([
    svc().from("profiles").select("id,full_name,email,active,is_platform_admin").eq("id", uid).maybeSingle(),
    svc().from("memberships").select("id,user_id,country,role,max_concurrent,active").eq("user_id", uid).eq("active", true),
  ]);
  if (!p.data || !p.data.active) throw new HttpError(403, "Tu usuario no está activo en Kenex.");
  const ms = (m.data ?? []) as Membership[];
  const countries = [...new Set(ms.map((x) => x.country).filter((x): x is string => !!x))];
  const perms: Record<string, Perms> = {};
  for (const co of countries) {
    const { data } = await db.rpc("my_permissions", { p_country: co });
    perms[co] = ((data as { perms?: Perms } | null)?.perms ?? {}) as Perms;
  }
  return {
    id: uid,
    name: p.data.full_name ?? p.data.email ?? null,
    platformAdmin: Boolean(p.data.is_platform_admin) || ms.some((x) => x.role === "admin" && x.country === null),
    memberships: ms,
    perms,
  };
}
function can(c: Caller, country: string | null, module: string, action: string): boolean {
  if (c.platformAdmin) return true;
  return !!country && c.perms[country]?.[module]?.[action] === true;
}
/** every permission of the role is one the caller has in that country */
function assertCanGrantRole(c: Caller, country: string | null, r: RoleRow, action: "create" | "edit") {
  if (c.platformAdmin) return;
  if (country === null) throw new HttpError(403, "Solo un administrador de plataforma puede dar acceso a todos los países.");
  if (!can(c, country, "usuarios", action)) throw new HttpError(403, `No administras usuarios en ${country}.`);
  for (const [mod, acts] of Object.entries(r.permissions ?? {})) {
    for (const [a, v] of Object.entries(acts ?? {})) {
      if (v === true && c.perms[country]?.[mod]?.[a] !== true) throw new HttpError(403, `No puedes dar el rol «${r.name}»: tiene permisos que tú no tienes.`);
    }
  }
}
async function loadRole(v: unknown): Promise<RoleRow> {
  if (typeof v !== "string" || !UUID.test(v)) throw new HttpError(400, "Rol inválido.");
  const { data } = await svc().from("roles").select("id,key,name,base_role,permissions").eq("id", v).maybeSingle();
  if (!data) throw new HttpError(400, "Ese rol ya no existe.");
  return data as RoleRow;
}
const VERTICALS = ["ventas", "pedidos", "garantias", "garantias_mayor", "info"];
function parseList(v: unknown, allowed: string[] | null, label: string): string[] | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (!Array.isArray(v)) throw new HttpError(400, `${label}: lista inválida.`);
  const out = [...new Set(v.map((x) => String(x).trim()).filter(Boolean))];
  if (allowed && out.some((x) => !allowed.includes(x))) throw new HttpError(400, `${label}: valor no válido.`);
  return out.length ? out : null;
}
/** 0477: role and scope (brands, funnels, labels) of the membership of `country`. */
async function setAccess(userId: string, country: string, b: any, role: RoleRow | null) {
  const patch: Record<string, unknown> = {};
  if (role) patch.role_id = role.id;
  const brands = parseList(b.brands, ["cubitt", "casio"], "Marcas");
  const verticals = parseList(b.verticals, VERTICALS, "Embudos");
  const labels = parseList(b.labels, null, "Etiquetas");
  if (brands !== undefined) patch.brands = brands;
  if (verticals !== undefined) patch.verticals = verticals;
  if (labels !== undefined) patch.labels = labels;
  if (!Object.keys(patch).length) return;
  const { error } = await svc().from("memberships").update(patch).eq("user_id", userId).eq("country", country).eq("active", true);
  if (error) throw new HttpError(500, `No se pudo guardar el acceso: ${error.message}`);
}

function roleIn(c: Caller, country: string | null): Role | null {
  if (c.platformAdmin) return "admin";
  if (country === null) return null;
  let best: Role | null = null;
  for (const m of c.memberships) {
    if (m.country !== null && m.country !== country) continue;
    if (!best || RANK[m.role] > RANK[best]) best = m.role;
  }
  return best;
}
function canManageCountry(c: Caller, country: string | null): boolean {
  return can(c, country, "usuarios", "edit");
}
/** Can the caller grant `role` in `country`? */
function assertCanGrant(c: Caller, country: string | null, role: Role) {
  if (c.platformAdmin) {
    if (country === null && role !== "admin") throw new HttpError(400, "Sin país solo se puede dar el rol de administrador de plataforma.");
    return;
  }
  if (country === null) throw new HttpError(403, "Solo un administrador de plataforma puede dar acceso a todos los países.");
  if (!canManageCountry(c, country)) throw new HttpError(403, `No administras usuarios en ${country}.`);
  if (role === "admin") throw new HttpError(403, "Solo un administrador de plataforma puede crear administradores.");
}
async function loadTarget(userId: string): Promise<Target> {
  if (!UUID.test(userId)) throw new HttpError(400, "Usuario inválido.");
  const [p, m] = await Promise.all([
    svc().from("profiles").select("id,email,full_name,active,is_platform_admin").eq("id", userId).maybeSingle(),
    svc().from("memberships").select("id,user_id,country,role,max_concurrent,active").eq("user_id", userId),
  ]);
  if (!p.data) throw new HttpError(404, "No existe ese usuario.");
  return { ...(p.data as Omit<Target, "memberships">), memberships: (m.data ?? []) as Membership[] };
}
function isAdminLike(t: Target): boolean {
  return t.is_platform_admin || t.memberships.some((m) => m.active && m.role === "admin");
}
/** Full control over the account (deactivate, reset, copy a login link): every access of the person must be in
 *  countries the caller manages, and the person cannot hold admin rights. Platform admins always pass. */
function assertFullControl(c: Caller, t: Target) {
  if (c.platformAdmin) return;
  if (isAdminLike(t)) throw new HttpError(403, "Esta persona es administradora: solo un administrador de plataforma puede cambiar su cuenta.");
  const active = t.memberships.filter((m) => m.active);
  if (active.some((m) => m.country === null || !canManageCountry(c, m.country))) {
    throw new HttpError(403, "Esta persona tiene acceso en otros países: pídele el cambio a un administrador de plataforma.");
  }
}

// ---------- helpers ----------
async function audit(actor: string, action: string, entityId: string, detail: Record<string, unknown>) {
  const { error } = await svc().from("audit_log").insert({ actor_id: actor, action, entity: "user", entity_id: entityId, detail });
  if (error) console.error("audit_log insert failed:", error.message);
}
async function countryLabel(country: string | null): Promise<string> {
  if (country === null) return "Todos los países";
  const { data } = await svc().from("countries").select("name").eq("code", country).maybeSingle();
  return data?.name ?? country;
}
function parseRole(v: unknown): Role {
  if (typeof v !== "string" || !ROLES.includes(v as Role)) throw new HttpError(400, "Rol inválido (admin, supervisor, agent o campaigns).");
  return v as Role;
}
function parseCountry(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !/^[A-Z]{2}$/.test(v)) throw new HttpError(400, "País inválido.");
  return v;
}
function parseMax(v: unknown, fallback: number): number {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 50) throw new HttpError(400, "El tope de conversaciones debe ser un número entero entre 0 y 50.");
  return n;
}
async function parseQueues(v: unknown, country: string | null): Promise<string[]> {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !UUID.test(x))) throw new HttpError(400, "Colas inválidas.");
  const ids = [...new Set(v as string[])];
  if (!ids.length) return [];
  if (country === null) throw new HttpError(400, "Las colas son de un país: elige el país.");
  const { data, error } = await svc().from("queues").select("id").eq("country", country).eq("active", true).in("id", ids);
  if (error) throw new HttpError(500, `No se pudieron validar las colas: ${error.message}`);
  if ((data ?? []).length !== ids.length) throw new HttpError(400, `Alguna cola no existe, está inactiva o no es de ${country}.`);
  return ids;
}

/** One membership per (user, country): reuse the existing row (any role), else insert. */
async function upsertMembership(userId: string, country: string | null, role: Role, max: number) {
  let q = svc().from("memberships").select("id,role").eq("user_id", userId);
  q = country === null ? q.is("country", null) : q.eq("country", country);
  const { data: rows, error } = await q;
  if (error) throw new HttpError(500, `No se pudo leer la membresía: ${error.message}`);
  const keep = (rows ?? []).find((r) => r.role === role) ?? (rows ?? [])[0];
  if (keep) {
    const { error: e } = await svc().from("memberships").update({ role, max_concurrent: max, active: true }).eq("id", keep.id);
    if (e) throw new HttpError(500, `No se pudo actualizar la membresía: ${e.message}`);
    const others = (rows ?? []).filter((r) => r.id !== keep.id).map((r) => r.id);
    if (others.length) await svc().from("memberships").update({ active: false }).in("id", others);
  } else {
    const { error: e } = await svc().from("memberships").insert({ user_id: userId, country, role, max_concurrent: max, active: true });
    if (e) throw new HttpError(500, `No se pudo crear la membresía: ${e.message}`);
  }
}
/** Sets the active queues of the user within `country` to exactly `queueIds`. */
async function setQueues(userId: string, country: string, queueIds: string[]) {
  const { data: cq } = await svc().from("queues").select("id").eq("country", country);
  const countryQueues = (cq ?? []).map((x) => x.id as string);
  if (queueIds.length) {
    const { error } = await svc().from("queue_members").upsert(
      queueIds.map((queue_id) => ({ queue_id, user_id: userId, active: true })),
      { onConflict: "queue_id,user_id" },
    );
    if (error) throw new HttpError(500, `No se pudieron asignar las colas: ${error.message}`);
  }
  const off = countryQueues.filter((id) => !queueIds.includes(id));
  if (off.length) await svc().from("queue_members").update({ active: false }).eq("user_id", userId).in("queue_id", off);
}

interface IssuedLink {
  url: string;
  type: "invite" | "recovery";
  userId: string;
  created: boolean;
}
/** Generates a one-time link. New email → 'invite' (creates the Auth user). Existing → 'invite' while unconfirmed,
 *  else 'recovery'. The email/button points to our page with token_hash (verifyOtp), not to the Supabase verify
 *  endpoint, so it works with @supabase/ssr and survives link scanners that only GET the page. */
async function issueLink(email: string, fullName: string | null, base: string, prefer: "invite" | "recovery"): Promise<IssuedLink> {
  const redirectTo = `${base}${ACCEPT_PATH}`;
  const tryType = async (type: "invite" | "recovery") => {
    const opts = type === "invite" ? { data: fullName ? { full_name: fullName } : {}, redirectTo } : { redirectTo };
    return await svc().auth.admin.generateLink({ type, email, options: opts } as any);
  };
  let type = prefer;
  let r = await tryType(type);
  if (r.error && type === "invite" && /already.*registered|already exists|email_exists/i.test(r.error.message)) {
    type = "recovery";
    r = await tryType(type);
  }
  if (r.error || !r.data?.properties?.hashed_token || !r.data.user) {
    throw new HttpError(502, `Supabase Auth no generó el enlace: ${r.error?.message ?? "respuesta vacía"}`);
  }
  const url = `${base}${ACCEPT_PATH}?token_hash=${encodeURIComponent(r.data.properties.hashed_token)}&type=${type}`;
  const created = type === "invite" && Date.now() - new Date(r.data.user.created_at).getTime() < 60_000;
  return { url, type, userId: r.data.user.id, created };
}

type EmailStatus = "sent" | "email_pending" | "failed";
async function deliver(kind: "invite" | "reset", to: string, idem: string, content: { subject: string; html: string; text: string }, dryRun: boolean) {
  if (dryRun) return { status: "email_pending" as EmailStatus, id: null, message: "Modo prueba (dry_run): el correo no se envió." };
  const r = await sendEmail({ to, ...content, idempotencyKey: idem, tags: { app: "kenex", kind } });
  if (r.ok) return { status: "sent" as EmailStatus, id: r.id, message: null };
  return { status: (r.reason === "error" ? "failed" : "email_pending") as EmailStatus, id: null, message: r.message };
}

// ---------- actions ----------
async function invite(c: Caller, b: any) {
  const email = String(b.email ?? "").trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 200) throw new HttpError(400, "Escribe un correo válido.");
  const fullName = String(b.full_name ?? "").trim().replace(/\s+/g, " ");
  if (fullName.length < 2 || fullName.length > 120) throw new HttpError(400, "Escribe el nombre completo (2 a 120 caracteres).");
  const country = parseCountry(b.country);
  const roleRow = b.role_id ? await loadRole(b.role_id) : null;
  const role = roleRow ? roleRow.base_role : parseRole(b.role);
  if (roleRow) assertCanGrantRole(c, country, roleRow, "create");
  else assertCanGrant(c, country, role);
  if (country) {
    const { data: co } = await svc().from("countries").select("code").eq("code", country).maybeSingle();
    if (!co) throw new HttpError(400, `El país ${country} no existe.`);
  }
  const queues = await parseQueues(b.queue_ids, country);
  const max = parseMax(b.max_concurrent, 8);
  const dryRun = b.dry_run === true;
  const base = appBase(b.app_url);
  const password = b.password == null || b.password === "" ? null : String(b.password);
  if (password !== null) assertPassword(password);

  // Existing account?
  const { data: existing } = await svc().from("profiles").select("id").eq("email", email).maybeSingle();
  if (existing && password !== null) {
    // Setting the password of an existing account = taking it over: not allowed from here.
    throw new HttpError(409, "Ese correo ya tiene cuenta en Kenex: no se le puede poner contraseña desde aquí. Invítalo sin contraseña o usa «Restablecer contraseña».");
  }
  if (password !== null) {
    const r = await createWithPassword(c, { email, fullName, country, role, queues, max, password });
    if (country) await setAccess((r as { user_id: string }).user_id, country, b, roleRow);
    return r;
  }
  if (existing) {
    const t = await loadTarget(existing.id);
    if (!t.active) throw new HttpError(409, "Esa cuenta está desactivada. Reactívala desde la lista de usuarios.");
    if (t.memberships.some((m) => m.active && (m.country === country || m.country === null))) {
      throw new HttpError(409, `Esta persona ya tiene acceso${country ? ` en ${await countryLabel(country)}` : ""}. Edítala desde la lista.`);
    }
    assertFullControl(c, { ...t, memberships: t.memberships.filter((m) => m.active) });
  }

  const link = await issueLink(email, fullName, base, "invite");
  const userId = link.userId;
  // Profile (the auth trigger creates it; make sure name/email/active are right).
  const { data: prof } = await svc().from("profiles").select("full_name").eq("id", userId).maybeSingle();
  if (!prof) {
    const { error } = await svc().from("profiles").insert({ id: userId, email, full_name: fullName });
    if (error) throw new HttpError(500, `No se pudo crear el perfil: ${error.message}`);
  } else if (!prof.full_name || link.created) {
    await svc().from("profiles").update({ full_name: fullName, email }).eq("id", userId);
  }
  await upsertMembership(userId, country, role, max);
  if (country) await setAccess(userId, country, b, roleRow);
  if (country) await setQueues(userId, country, queues);

  const { data: inv, error: ie } = await svc().from("user_invitations").insert({
    email, full_name: fullName, user_id: userId, invited_by: c.id, country, role, queues, max_concurrent: max,
    link_type: link.type, status: "email_pending", link_issued_at: new Date().toISOString(), attempts: 1,
  }).select("*").single();
  if (ie) throw new HttpError(500, `Usuario creado, pero no se pudo registrar la invitación: ${ie.message}`);

  const content = inviteEmail({
    fullName, email, inviterName: c.name, roleLabel: roleRow?.name ?? ROLE_LABEL_ES[role], countryLabel: await countryLabel(country),
    actionUrl: link.url, ttlLabel: ttlLabel(), existingAccount: link.type === "recovery",
  });
  const d = await deliver("invite", email, `invite:${inv.id}:1`, content, dryRun);
  const patch = { status: d.status, sent_at: d.status === "sent" ? new Date().toISOString() : null, resend_id: d.id, error: d.message };
  await svc().from("user_invitations").update(patch).eq("id", inv.id);
  await audit(c.id, "user.invite", userId, { invitation_id: inv.id, email, country, role, queues, max_concurrent: max, link_type: link.type, email_status: d.status, dry_run: dryRun, new_account: link.created });

  return {
    invitation: { ...inv, ...patch },
    user_id: userId,
    email_status: d.status,
    email_message: d.message,
    // The link is returned only when the email did not go out (to copy and share it another way) or in dry_run.
    ...(d.status !== "sent" ? { invite_url: link.url, link_ttl: ttlLabel() } : {}),
    ...(dryRun ? { email_preview: content } : {}),
  };
}

/** Same rule as the acceptance page: 10+ characters with letters and digits (Auth itself only asks for 6). */
function assertPassword(pw: string) {
  if (pw.length < 10 || pw.length > 72 || !/[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(pw) || !/\d/.test(pw)) {
    throw new HttpError(400, "La contraseña debe tener al menos 10 caracteres, con letras y números.");
  }
}

/** "Ponerle contraseña ahora": creates the account already confirmed, with the password chosen by the admin.
 *  No email and no link; the person signs in at /login and can change it from «Cambiar mi contraseña». */
async function createWithPassword(
  c: Caller,
  a: { email: string; fullName: string; country: string | null; role: Role; queues: string[]; max: number; password: string },
) {
  const { data, error } = await svc().auth.admin.createUser({
    email: a.email, password: a.password, email_confirm: true, user_metadata: { full_name: a.fullName },
  });
  if (error || !data?.user) {
    if (/already.*registered|already exists|email_exists/i.test(error?.message ?? "")) {
      throw new HttpError(409, "Ese correo ya tiene cuenta en Kenex: invítalo sin contraseña o usa «Restablecer contraseña».");
    }
    if (/weak|pwned/i.test(error?.message ?? "")) throw new HttpError(400, "Esa contraseña es muy débil o aparece en filtraciones conocidas. Elige otra.");
    throw new HttpError(502, `Supabase Auth no creó la cuenta: ${error?.message ?? "respuesta vacía"}`);
  }
  const userId = data.user.id;
  const { data: prof } = await svc().from("profiles").select("id").eq("id", userId).maybeSingle();
  if (!prof) {
    const { error: pe } = await svc().from("profiles").insert({ id: userId, email: a.email, full_name: a.fullName });
    if (pe) throw new HttpError(500, `Cuenta creada, pero no se pudo crear el perfil: ${pe.message}`);
  } else {
    await svc().from("profiles").update({ full_name: a.fullName, email: a.email, active: true }).eq("id", userId);
  }
  await upsertMembership(userId, a.country, a.role, a.max);
  if (a.country) await setQueues(userId, a.country, a.queues);
  await audit(c.id, "user.create_with_password", userId, {
    email: a.email, country: a.country, role: a.role, queues: a.queues, max_concurrent: a.max,
  });
  return { user_id: userId, created_with_password: true, email_status: "none" as const, email_message: null };
}

async function loadInvitation(c: Caller, id: unknown) {
  if (typeof id !== "string" || !UUID.test(id)) throw new HttpError(400, "Invitación inválida.");
  const { data: inv } = await svc().from("user_invitations").select("*").eq("id", id).maybeSingle();
  if (!inv) throw new HttpError(404, "No existe esa invitación.");
  if (!canManageCountry(c, inv.country)) throw new HttpError(403, "No administras usuarios de ese país.");
  if (inv.status === "revoked") throw new HttpError(409, "Esa invitación fue cancelada.");
  if (!inv.user_id) throw new HttpError(409, "La cuenta de esa invitación ya no existe.");
  return inv;
}

/** Resend the invitation email (new link; the previous one stops working). With deliver=false it only returns
 *  a fresh link to copy ("Copiar enlace de invitación"). */
async function resendInvite(c: Caller, b: any, deliverEmail: boolean) {
  const inv = await loadInvitation(c, b.invitation_id);
  if (inv.status === "accepted") throw new HttpError(409, "Esta persona ya aceptó la invitación. Si no puede entrar, usa «Restablecer contraseña».");
  const t = await loadTarget(inv.user_id);
  if (!t.active) throw new HttpError(409, "La cuenta está desactivada.");
  if (inv.link_type === "recovery") assertFullControl(c, t); // existing account: a link = full login
  const { data: au } = await svc().auth.admin.getUserById(inv.user_id);
  const confirmed = Boolean(au?.user?.email_confirmed_at) && Boolean(au?.user?.last_sign_in_at);
  if (confirmed && inv.link_type === "invite") {
    await svc().from("user_invitations").update({ status: "accepted", accepted_at: au!.user!.last_sign_in_at }).eq("id", inv.id);
    throw new HttpError(409, "Esta persona ya entró a Kenex. Si no puede entrar, usa «Restablecer contraseña».");
  }
  const base = appBase(b.app_url);
  const link = await issueLink(inv.email, inv.full_name, base, inv.link_type);
  const attempts = (inv.attempts ?? 0) + 1;
  const now = new Date().toISOString();
  if (!deliverEmail) {
    await svc().from("user_invitations").update({ link_issued_at: now, link_type: link.type, attempts }).eq("id", inv.id);
    await audit(c.id, "user.invite_link_copied", inv.user_id, { invitation_id: inv.id });
    return { invitation_id: inv.id, invite_url: link.url, link_ttl: ttlLabel() };
  }
  const content = inviteEmail({
    fullName: inv.full_name, email: inv.email, inviterName: c.name, roleLabel: ROLE_LABEL_ES[inv.role],
    countryLabel: await countryLabel(inv.country), actionUrl: link.url, ttlLabel: ttlLabel(), existingAccount: link.type === "recovery",
  });
  const d = await deliver("invite", inv.email, `invite:${inv.id}:${attempts}`, content, b.dry_run === true);
  const patch = {
    status: d.status, link_type: link.type, link_issued_at: now, attempts, resend_id: d.id ?? inv.resend_id, error: d.message,
    sent_at: d.status === "sent" ? now : inv.sent_at,
  };
  await svc().from("user_invitations").update(patch).eq("id", inv.id);
  await audit(c.id, "user.invite_resent", inv.user_id, { invitation_id: inv.id, email_status: d.status });
  return {
    invitation_id: inv.id, email_status: d.status, email_message: d.message,
    ...(d.status !== "sent" ? { invite_url: link.url, link_ttl: ttlLabel() } : {}),
  };
}

async function revokeInvite(c: Caller, b: any) {
  const inv = await loadInvitation(c, b.invitation_id);
  if (inv.status === "accepted") throw new HttpError(409, "Ya fue aceptada: para quitar el acceso, desactiva al usuario o edita su rol.");
  await svc().from("user_invitations").update({ status: "revoked" }).eq("id", inv.id);
  // Remove the access this invitation granted.
  let q = svc().from("memberships").update({ active: false }).eq("user_id", inv.user_id);
  q = inv.country === null ? q.is("country", null) : q.eq("country", inv.country);
  await q;
  if (inv.country) await setQueues(inv.user_id, inv.country, []);
  // A brand-new account that never signed in is blocked so the old link is useless.
  const { data: au } = await svc().auth.admin.getUserById(inv.user_id);
  if (au?.user && !au.user.last_sign_in_at && inv.link_type === "invite") {
    await svc().auth.admin.updateUserById(inv.user_id, { ban_duration: "876000h" } as any);
    await svc().from("profiles").update({ active: false }).eq("id", inv.user_id);
  }
  await audit(c.id, "user.invite_revoked", inv.user_id, { invitation_id: inv.id });
  return { invitation_id: inv.id, status: "revoked" };
}

async function setActive(c: Caller, b: any, active: boolean) {
  const t = await loadTarget(String(b.user_id ?? ""));
  if (t.id === c.id) throw new HttpError(400, "No puedes desactivar ni reactivar tu propia cuenta.");
  assertFullControl(c, t);
  // Reactivating from a country also gives back the access in that country (a cancelled invitation turns it off).
  const country = active && b.country !== undefined ? parseCountry(b.country) : undefined;
  if (country !== undefined && !canManageCountry(c, country)) throw new HttpError(403, "No administras usuarios de ese país.");
  if (country !== undefined && t.memberships.some((m) => m.country === country && m.role === "admin") && !c.platformAdmin) {
    throw new HttpError(403, "Esta persona era administradora: solo un administrador de plataforma puede devolverle el acceso.");
  }
  const { error } = await svc().auth.admin.updateUserById(t.id, { ban_duration: active ? "none" : "876000h" } as any);
  if (error) throw new HttpError(502, `Supabase Auth no aplicó el cambio: ${error.message}`);
  await svc().from("profiles").update({ active }).eq("id", t.id);
  let restored = 0;
  if (country !== undefined) {
    let q = svc().from("memberships").update({ active: true }).eq("user_id", t.id).eq("active", false);
    q = country === null ? q.is("country", null) : q.eq("country", country);
    const { data } = await q.select("id");
    restored = (data ?? []).length;
  }
  await audit(c.id, active ? "user.reactivate" : "user.deactivate", t.id, { email: t.email, ...(restored ? { memberships_restored: restored, country } : {}) });
  return { user_id: t.id, active, memberships_restored: restored };
}

async function update(c: Caller, b: any) {
  const t = await loadTarget(String(b.user_id ?? ""));
  const country = parseCountry(b.country);
  if (!canManageCountry(c, country)) throw new HttpError(403, "No administras usuarios de ese país.");
  if (!c.platformAdmin && isAdminLike(t)) throw new HttpError(403, "Esta persona es administradora: solo un administrador de plataforma puede editarla.");
  const cur = t.memberships.find((m) => m.active && m.country === country) ?? t.memberships.find((m) => m.country === country);
  const roleRow = b.role_id ? await loadRole(b.role_id) : null;
  const role = roleRow ? roleRow.base_role : b.role === undefined ? cur?.role : parseRole(b.role);
  if (!role) throw new HttpError(400, "Indica el rol para este país.");
  const scopeChange = b.role_id !== undefined || b.brands !== undefined || b.verticals !== undefined || b.labels !== undefined;
  if (t.id === c.id && (role !== cur?.role || scopeChange)) throw new HttpError(400, "No puedes cambiar tu propio acceso: pídeselo a otro administrador.");
  if (roleRow) assertCanGrantRole(c, country, roleRow, "edit");
  else if (role !== cur?.role || !cur) assertCanGrant(c, country, role);
  const max = parseMax(b.max_concurrent, cur?.max_concurrent ?? 8);
  await upsertMembership(t.id, country, role, max);
  if (country) await setAccess(t.id, country, b, roleRow);
  let queues: string[] | undefined;
  if (b.queue_ids !== undefined) {
    if (country === null) throw new HttpError(400, "Las colas son de un país: elige el país.");
    queues = await parseQueues(b.queue_ids, country);
    await setQueues(t.id, country, queues);
  }
  await audit(c.id, "user.update", t.id, {
    country, role, max_concurrent: max, ...(queues ? { queues } : {}),
    ...(roleRow ? { role_id: roleRow.id, role_name: roleRow.name } : {}),
    ...(b.brands !== undefined ? { brands: b.brands } : {}), ...(b.verticals !== undefined ? { verticals: b.verticals } : {}), ...(b.labels !== undefined ? { labels: b.labels } : {}),
  });
  return { user_id: t.id, country, role, max_concurrent: max, ...(queues ? { queue_ids: queues } : {}) };
}

/** Accounts that never signed in can be fixed or removed by whoever manages every country they belong to
 *  (also the inactive memberships: a cancelled invitation leaves them off). Platform admins always can. */
async function assertUnusedAndOwned(c: Caller, t: Target): Promise<void> {
  if (t.id === c.id) throw new HttpError(400, "No puedes hacer esto con tu propia cuenta.");
  if (!c.platformAdmin) {
    if (isAdminLike(t) || t.memberships.some((m) => m.role === "admin")) throw new HttpError(403, "Esta persona es administradora: solo un administrador de plataforma puede cambiar su cuenta.");
    if (!t.memberships.length || t.memberships.some((m) => m.country === null || !canManageCountry(c, m.country))) {
      throw new HttpError(403, "Esta persona tiene acceso en otros países: pídele el cambio a un administrador de plataforma.");
    }
  }
  const { data: au, error } = await svc().auth.admin.getUserById(t.id);
  if (error || !au?.user) throw new HttpError(404, "No existe esa cuenta en Supabase Auth.");
  if (au.user.last_sign_in_at && !c.platformAdmin) {
    throw new HttpError(409, "Esta persona ya entró a Kenex: solo un administrador de plataforma puede cambiar su correo o eliminar la cuenta.");
  }
}

/** Fix a mistyped email (Gabriel, 6-dic-2026): the account keeps its password, role and queues. */
async function changeEmail(c: Caller, b: any) {
  const t = await loadTarget(String(b.user_id ?? ""));
  const email = String(b.email ?? "").trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 200) throw new HttpError(400, "Escribe un correo válido.");
  if (email === (t.email ?? "").toLowerCase()) return { user_id: t.id, email };
  await assertUnusedAndOwned(c, t);
  const { data: other } = await svc().from("profiles").select("id").ilike("email", email).neq("id", t.id).limit(1);
  if ((other ?? []).length) throw new HttpError(409, "Ese correo ya tiene otra cuenta en Kenex. Si esa cuenta sobra y nunca se usó, elimínala primero desde la lista (Desactivados).");
  const { error } = await svc().auth.admin.updateUserById(t.id, { email, email_confirm: true } as any);
  if (error) throw new HttpError(/already|exists|registered/i.test(error.message) ? 409 : 502, /already|exists|registered/i.test(error.message) ? "Ese correo ya tiene otra cuenta en Kenex." : `Supabase Auth no aplicó el cambio: ${error.message}`);
  await svc().from("profiles").update({ email }).eq("id", t.id);
  await svc().from("user_invitations").update({ email }).eq("user_id", t.id).in("status", ["sent", "email_pending", "failed"]);
  await audit(c.id, "user.email_changed", t.id, { from: t.email, to: email });
  return { user_id: t.id, email };
}

/** Delete an account that never signed in (a mistake or a duplicate), so it can be created again. An account with
 *  history (conversations, events) cannot be deleted: it stays deactivated. */
async function deleteUnused(c: Caller, b: any) {
  const t = await loadTarget(String(b.user_id ?? ""));
  await assertUnusedAndOwned(c, t);
  // 0477: deleting an account is the «Eliminar» permission of Usuarios in every country the person belongs to
  if (!c.platformAdmin && t.memberships.some((m) => !can(c, m.country, "usuarios", "delete"))) throw new HttpError(403, "Tu rol no puede eliminar cuentas.");
  if (t.active && t.memberships.some((m) => m.active)) throw new HttpError(409, "Desactiva la cuenta antes de eliminarla.");
  const { error } = await svc().auth.admin.deleteUser(t.id);
  if (error) {
    const fk = /foreign key|violates|referenced/i.test(error.message);
    throw new HttpError(fk ? 409 : 502, fk ? "Esta cuenta ya tiene historial en Kenex (conversaciones o registros): no se puede eliminar; queda desactivada." : `Supabase Auth no la eliminó: ${error.message}`);
  }
  await audit(c.id, "user.deleted", t.id, { email: t.email, full_name: t.full_name });
  return { user_id: t.id, deleted: true };
}

/** "Reenviar acceso": password reset email. The link is returned (to copy) only to platform admins when the email
 *  could not be sent; for anyone else a login link would allow impersonation. */
async function sendReset(c: Caller, b: any) {
  const t = await loadTarget(String(b.user_id ?? ""));
  if (t.id !== c.id) assertFullControl(c, t);
  if (!t.active) throw new HttpError(409, "La cuenta está desactivada. Reactívala primero.");
  if (!t.email) throw new HttpError(409, "La cuenta no tiene correo.");
  const link = await issueLink(t.email, null, appBase(b.app_url), "recovery");
  const content = resetEmail({ fullName: t.full_name, requestedBy: t.id === c.id ? null : c.name, actionUrl: link.url, ttlLabel: ttlLabel() });
  const d = await deliver("reset", t.email, `reset:${t.id}:${crypto.randomUUID()}`, content, b.dry_run === true);
  await audit(c.id, "user.password_reset_sent", t.id, { email_status: d.status });
  return {
    user_id: t.id, email_status: d.status, email_message: d.message,
    ...(d.status !== "sent" && c.platformAdmin ? { reset_url: link.url, link_ttl: ttlLabel() } : {}),
    ...(b.dry_run === true ? { email_preview: content } : {}),
  };
}

async function listInvitations(c: Caller, b: any) {
  const country = parseCountry(b.country);
  if (!canManageCountry(c, country)) throw new HttpError(403, "No administras usuarios de ese país.");
  let q = svc().from("user_invitations").select("*").order("created_at", { ascending: false }).limit(100);
  q = country === null ? q.is("country", null) : (c.platformAdmin ? q.or(`country.eq.${country},country.is.null`) : q.eq("country", country));
  if (b.include_closed !== true) q = q.in("status", ["sent", "email_pending", "failed"]);
  const { data, error } = await q;
  if (error) throw new HttpError(500, `No se pudieron leer las invitaciones: ${error.message}`);
  const rows = data ?? [];
  const ids = [...new Set(rows.map((r) => r.invited_by).filter(Boolean))] as string[];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data: ps } = await svc().from("profiles").select("id,full_name,email").in("id", ids);
    for (const p of ps ?? []) names.set(p.id, p.full_name ?? p.email ?? "");
  }
  // Mark as accepted the ones whose person already signed in (in case the page could not report it).
  const out = [];
  for (const r of rows) {
    if (r.user_id && r.status !== "accepted" && r.status !== "revoked" && r.link_type === "invite") {
      const { data: au } = await svc().auth.admin.getUserById(r.user_id);
      if (au?.user?.last_sign_in_at && au.user.email_confirmed_at) {
        await svc().from("user_invitations").update({ status: "accepted", accepted_at: au.user.last_sign_in_at }).eq("id", r.id);
        if (b.include_closed !== true) continue;
        r.status = "accepted";
        r.accepted_at = au.user.last_sign_in_at;
      }
    }
    const issued = r.link_issued_at ? new Date(r.link_issued_at).getTime() : 0;
    out.push({ ...r, invited_by_name: r.invited_by ? names.get(r.invited_by) ?? null : null, link_expired: issued > 0 && Date.now() - issued > ttlMinutes() * 60_000 });
  }
  return { invitations: out, link_ttl: ttlLabel(), link_ttl_minutes: ttlMinutes() };
}

/** Called by the acceptance page once the person set a password. Only touches the caller's own invitations. */
async function accept(uid: string) {
  const { data } = await svc().from("user_invitations").update({ status: "accepted", accepted_at: new Date().toISOString() })
    .eq("user_id", uid).in("status", ["sent", "email_pending", "failed"]).select("id");
  if ((data ?? []).length) await audit(uid, "user.invite_accepted", uid, { invitations: (data ?? []).map((x) => x.id) });
  return { accepted: (data ?? []).length };
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  const db = userClient(req);
  if (!db) return json(req, { error: "Inicia sesión" }, 401);
  const { data: auth } = await db.auth.getUser();
  if (!auth?.user) return json(req, { error: "Sesión inválida o vencida: vuelve a iniciar sesión." }, 401);
  const body = await req.json().catch(() => ({}));
  const action = String(body.action ?? "");
  try {
    if (action === "accept") return json(req, await accept(auth.user.id));
    const caller = await loadCaller(auth.user.id, db);
    switch (action) {
      case "invite":
        return json(req, await invite(caller, body));
      case "resend_invite":
        return json(req, await resendInvite(caller, body, true));
      case "invite_link":
        return json(req, await resendInvite(caller, body, false));
      case "revoke_invite":
        return json(req, await revokeInvite(caller, body));
      case "deactivate":
        return json(req, await setActive(caller, body, false));
      case "reactivate":
        return json(req, await setActive(caller, body, true));
      case "update":
        return json(req, await update(caller, body));
      case "change_email":
        return json(req, await changeEmail(caller, body));
      case "delete_unused":
        return json(req, await deleteUnused(caller, body));
      case "send_reset":
        return json(req, await sendReset(caller, body));
      case "list_invitations":
        return json(req, await listInvitations(caller, body));
      default:
        return json(req, { error: "Acción desconocida." }, 400);
    }
  } catch (e) {
    if (e instanceof HttpError) return json(req, { error: e.message }, e.status);
    console.error("admin-users error:", e instanceof Error ? e.message : e);
    return json(req, { error: "Error interno al administrar usuarios. Intenta de nuevo." }, 500);
  }
});
