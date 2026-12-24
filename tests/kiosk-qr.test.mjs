import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import QR from "qrcode";
import jsQR from "jsqr";
import { kioskQrOptions } from "../src/lib/kiosk-qr.ts";

// Read QR's own PNG output with its installed encoder dependency.
const { PNG } = createRequire(import.meta.resolve("qrcode"))("pngjs");
for (const mode of ["phone", "cash"]) {
  test(mode + " opaque QR round trip", async () => {
    const token = crypto.randomUUID();
    const prefix = mode === "phone" ? "https://mealdeck.co.uk/kiosk#" : "";
    const code = prefix + token;
    const image = PNG.sync.read(await QR.toBuffer(code, kioskQrOptions));
    const decoded = jsQR(Uint8ClampedArray.from(image.data), image.width, image.height);
    assert.equal(decoded?.data, code);
    assert.equal(decoded.data.slice(prefix.length), token);
  });
}
