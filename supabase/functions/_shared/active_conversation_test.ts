import { assert, assertFalse } from "@std/assert";
import { isActiveConversationConflict } from "./active_conversation.ts";

Deno.test("0559: a simultaneous insert of the same customer is recognised as the active-conversation conflict", () => {
  assert(isActiveConversationConflict({ code: "23505", message: "active conversation already exists for this contact and inbox" }));
  assertFalse(isActiveConversationConflict({ code: "23505", message: "duplicate key value violates unique constraint \"conversations_number_key\"" }));
  assertFalse(isActiveConversationConflict({ code: "42501", message: "active conversation" }));
  assertFalse(isActiveConversationConflict(null));
});
