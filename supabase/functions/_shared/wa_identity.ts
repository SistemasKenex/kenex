// Who wrote on WhatsApp. A customer with a WhatsApp username can hide the number: Meta then sends no `from`/`wa_id`, only a
// business-scoped user id («VE.1579962684038002», BSUID) that also works to answer, in `recipient` instead of `to`.
// https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids/
// contact_identities.external_id is the address to answer to (number when known, user id otherwise) and wa_user_id (0607)
// links both, so the same person stays one contact when the number appears or disappears.

export interface WaSender {
  externalId: string;
  userId: string | null;
  phoneE164: string | null;
  name: string | null;
}

export interface WaIdentity {
  id: string;
  contact_id: string;
  external_id: string;
  wa_user_id: string | null;
}

export function isWaUserId(id: unknown): boolean {
  return /^[A-Z]{2}\.[A-Za-z0-9.]+$/.test(String(id ?? ""));
}

/** E.164 number of a WhatsApp address; null for a user id, whose digits are not a phone. */
export function waPhoneE164(id: unknown): string | null {
  if (id == null || isWaUserId(id)) return null;
  const e164 = `+${String(id).replace(/\D/g, "")}`;
  return /^\+[1-9]\d{6,14}$/.test(e164) ? e164 : null;
}

/** Address fields of a Cloud API send. */
export function waRecipient(id: string): { to: string } | { recipient: string } {
  return isWaUserId(id) ? { recipient: id } : { to: id.replace(/\D/g, "") };
}

export function waSender(m: any, contacts: any[] | null | undefined): WaSender {
  const waId = m.from ? String(m.from) : null;
  const userId = m.from_user_id ? String(m.from_user_id) : null;
  const externalId = waId ?? userId;
  if (!externalId) throw new Error(`mensaje de WhatsApp sin remitente: ${m.id ?? "?"}`);
  const profile = contacts?.find((c) => (waId && c.wa_id === waId) || (userId && c.user_id === userId))?.profile;
  const name = profile?.name || null;
  const user = profile?.username ? `@${profile.username}` : null;
  // without a number the username is how the team recognises the customer (same format as Instagram)
  return { externalId, userId, phoneE164: waPhoneE164(waId), name: waId ? name : name && user ? `${name} (${user})` : name ?? user };
}

/** The identity of a sender among the rows that match the address or the user id. */
export function findIdentity<T extends WaIdentity>(rows: T[], externalId: string, userId: string | null): T | null {
  const same = rows.filter((r) => userId && r.wa_user_id === userId);
  const withNumber = same.find((r) => !isWaUserId(r.external_id));
  const exact = rows.find((r) => r.external_id === externalId) ?? null;
  if (isWaUserId(externalId)) return withNumber ?? exact;
  // the number is visible now: take over the identity that only had the user id, never the one of another number
  return exact ?? same.find((r) => isWaUserId(r.external_id)) ?? null;
}
