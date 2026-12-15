import { assertEquals } from "jsr:@std/assert@1";
import { igAttachmentText, igKind, validMetaSignature } from "./meta.ts";

Deno.test("igKind maps Instagram attachments", () => {
  assertEquals(igKind("image"), "image");
  assertEquals(igKind("video"), "video");
  assertEquals(igKind("audio"), "audio");
  assertEquals(igKind("file"), "document");
  assertEquals(igKind("share"), "text");
  assertEquals(igKind(undefined), "text");
});

Deno.test("igAttachmentText reads shares and reels", () => {
  assertEquals(igAttachmentText({ type: "share", payload: { url: "https://x.y/p" } }), "🔗 Compartió una publicación\nhttps://x.y/p");
  assertEquals(igAttachmentText({ type: "ig_reel", payload: { title: "Reloj", url: "u" } }), "🎬 Compartió un reel: Reloj\nu");
  assertEquals(igAttachmentText(null), null);
});

async function sign(secret: string, body: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return "sha256=" + [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.test("signature valid for either app secret", async () => {
  Deno.env.set("META_APP_SECRET", "uno");
  Deno.env.set("META_IG_APP_SECRET", "dos");
  assertEquals(await validMetaSignature("{}", await sign("uno", "{}")), true);
  assertEquals(await validMetaSignature("{}", await sign("dos", "{}")), true);
  assertEquals(await validMetaSignature("{}", await sign("tres", "{}")), false);
  assertEquals(await validMetaSignature("{}", null), false);
});
