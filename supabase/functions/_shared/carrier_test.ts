import { assert, assertEquals, assertFalse } from "@std/assert";
import { carrierOf, normalizeCarrier } from "./dispatch_label.ts";
import { labelIsNotMrw } from "./order_notify.ts";
import { agencyFromLabel } from "./agent/tools.ts";

// PEN-15630: SCU30087 changed from MRW to a Zoom office; Odoo kept «MRW» and the MRW notice went out with a Zoom guide.
Deno.test("label carrier: a read MRW number means MRW", () => {
  assertEquals(carrierOf("303101702001145", "303101702001145", ""), "MRW");
  assertEquals(carrierOf("", "", "ZOOM"), "ZOOM");
  assertEquals(carrierOf("1731199702", "", "ZOOM"), "ZOOM"); // numbers disagree → not an MRW read
});

Deno.test("label carrier: only known carriers, case-insensitive; anything else is unknown", () => {
  assertEquals(normalizeCarrier("zoom"), "ZOOM");
  assertEquals(normalizeCarrier(" MRW "), "MRW");
  assertEquals(normalizeCarrier("OTRA"), "OTRA");
  assertEquals(normalizeCarrier(""), null);
  assertEquals(normalizeCarrier("Liberty"), null);
  assertEquals(normalizeCarrier(undefined), null);
});

Deno.test("MRW notice: not sent when the label is another carrier; sent as before when MRW or unknown", () => {
  assert(labelIsNotMrw("ZOOM"));
  assert(labelIsNotMrw("TEALCA"));
  assert(labelIsNotMrw("DOMESA"));
  assertFalse(labelIsNotMrw("OTRA")); // MRW labels print no «MRW»: an unsure read never holds the notice
  assertFalse(labelIsNotMrw("MRW"));
  assertFalse(labelIsNotMrw(null));
});

Deno.test("agency for the customer: label wins only when it names another carrier", () => {
  assertEquals(agencyFromLabel("MRW", "ZOOM"), { agency: "ZOOM", fromLabel: true });
  assertEquals(agencyFromLabel("MRW CASHEA", "MRW"), { agency: "MRW CASHEA", fromLabel: false });
  assertEquals(agencyFromLabel("ZOOM", "ZOOM"), { agency: "ZOOM", fromLabel: false });
  assertEquals(agencyFromLabel("MRW", null), { agency: "MRW", fromLabel: false });
  assertEquals(agencyFromLabel("MRW", "OTRA"), { agency: "MRW", fromLabel: false });
  assertEquals(agencyFromLabel("ZOOM", "MRW"), { agency: "ZOOM", fromLabel: false }); // MRW is inferred, never overrides
  assertEquals(agencyFromLabel(null, "TEALCA"), { agency: "TEALCA", fromLabel: true });
});
