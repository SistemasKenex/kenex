import { assert, assertEquals, assertFalse } from "@std/assert";
import { inboxMediaPath, isInboxMediaPath } from "./media.ts";

const CONV = "0b6f3a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const OTHER = "1b6f3a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";

Deno.test("inbox media path: country and conversation scoped", () => {
  const p = inboxMediaPath("VE", CONV, "jpg");
  assert(p.startsWith(`inbox/VE/${CONV}/`));
  assert(isInboxMediaPath(p, "VE", CONV));
  assertFalse(isInboxMediaPath(p, "PA", CONV)); // another country
  assertFalse(isInboxMediaPath(p, "VE", OTHER)); // another conversation
});

Deno.test("inbox media path: rejects lookalikes and non-images", () => {
  const id = "2b6f3a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
  assertFalse(isInboxMediaPath(`webchat/${CONV}/${id}.jpg`, "VE", CONV));
  assertFalse(isInboxMediaPath(`inbox/VE/${CONV}/${id}xjpg`, "VE", CONV)); // the dot is literal
  assertFalse(isInboxMediaPath(`inbox/VE/${CONV}/${id}.webm`, "VE", CONV));
  assertFalse(isInboxMediaPath(`inbox/VE/${CONV}/../${id}.jpg`, "VE", CONV));
  assertFalse(isInboxMediaPath(`inbox/VE/${CONV}/${id}.jpg`, "ve", CONV));
  assertEquals(isInboxMediaPath(`inbox/VE/${CONV}/${id}.png`, "VE", CONV), true);
});
