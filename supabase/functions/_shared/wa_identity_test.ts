import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { findIdentity, isWaUserId, waPhoneE164, waRecipient, waSender } from "./wa_identity.ts";

const BSUID = "VE.1579962684038002";
const hidden = { id: "wamid.A", type: "text", from_user_id: BSUID };
const hiddenContacts = [{ user_id: BSUID, profile: { name: "Ana Pérez", username: "anap" } }];

Deno.test("PEN-15885: a customer without a visible number is identified by the WhatsApp user id", () => {
  assertEquals(waSender(hidden, hiddenContacts), { externalId: BSUID, userId: BSUID, phoneE164: null, name: "Ana Pérez (@anap)" });
});

Deno.test("two customers without a number never share an identity", () => {
  const other = waSender({ from_user_id: "CO.42" }, hiddenContacts);
  assertEquals(other.externalId, "CO.42");
  assertEquals(other.name, null); // the profile of somebody else is never used
});

Deno.test("username alone names the contact; a message without any sender id is an error, not «undefined»", () => {
  assertEquals(waSender(hidden, [{ user_id: BSUID, profile: { username: "anap" } }]).name, "@anap");
  assertThrows(() => waSender({ id: "x" }, []), Error, "sin remitente");
});

Deno.test("a customer with a visible number keeps the phone identity and the plain name", () => {
  assertEquals(
    waSender({ from: "584121234567", from_user_id: BSUID }, [{ wa_id: "584121234567", user_id: BSUID, profile: { name: "Ana", username: "anap" } }]),
    { externalId: "584121234567", userId: BSUID, phoneE164: "+584121234567", name: "Ana" },
  );
  assertEquals(waSender({ from: "584121234567" }, undefined), { externalId: "584121234567", userId: null, phoneE164: "+584121234567", name: null });
});

Deno.test("sends go to `recipient` for a user id and to `to` for a number", () => {
  assertEquals(waRecipient(BSUID), { recipient: BSUID });
  assertEquals(waRecipient("US.ENT.11815799212886844830"), { recipient: "US.ENT.11815799212886844830" });
  assertEquals(waRecipient("584121234567"), { to: "584121234567" });
  assertEquals(waRecipient("+58 412-1234567"), { to: "584121234567" });
});

Deno.test("a user id is never read as a phone number (Nova looked up its digits)", () => {
  assertEquals(isWaUserId(BSUID), true);
  assertEquals(isWaUserId("584121234567"), false);
  assertEquals(waPhoneE164(BSUID), null);
  assertEquals(waPhoneE164("584121234567"), "+584121234567");
  assertEquals(waPhoneE164(null), null);
});

const byPhone = { id: "p", contact_id: "P", external_id: "584121234567", wa_user_id: BSUID };
const byUser = { id: "u", contact_id: "U", external_id: BSUID, wa_user_id: BSUID };

Deno.test("identity lookup: exact id first, then the user id", () => {
  assertEquals(findIdentity([byUser, byPhone], "584121234567", BSUID), byPhone);
  assertEquals(findIdentity([byUser], "584121234567", BSUID), byUser); // hid the number before, shows it now: same contact
  assertEquals(findIdentity([byPhone], BSUID, BSUID), byPhone); // showed the number before, hides it now: same contact
  assertEquals(findIdentity([byUser, byPhone], BSUID, BSUID), byPhone); // the contact with the number wins
  assertEquals(findIdentity([], BSUID, BSUID), null);
});

Deno.test("identity lookup: a different number is not taken over", () => {
  // same user id, other number: that identity belongs to the other number
  assertEquals(findIdentity([{ ...byPhone, external_id: "584149999999" }], "584121234567", BSUID), null);
});
