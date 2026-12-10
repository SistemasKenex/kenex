// One active conversation per customer and inbox (0559): the database refuses a second one with unique_violation when two
// messages arrive together; the caller then reads back the conversation the other request just created.

// deno-lint-ignore no-explicit-any
type Db = any;

/** The customer's active (not resolved) conversation in this inbox, newest first; null when there is none. */
export async function activeConversationId(db: Db, contactId: string, inboxId: string): Promise<string | null> {
  const { data } = await db.from("conversations").select("id").eq("contact_id", contactId).eq("inbox_id", inboxId)
    .neq("status", "resolved").order("created_at", { ascending: false }).limit(1).maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

/** The insert lost the race against a simultaneous message of the same customer (trigger of 0559). */
export function isActiveConversationConflict(error: { code?: string; message?: string } | null | undefined): boolean {
  return error?.code === "23505" && /active conversation/i.test(error?.message ?? "");
}
