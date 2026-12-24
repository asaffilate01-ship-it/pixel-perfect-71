import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import QR from "qrcode";
import jsQR from "jsqr";
import { kioskCode, readKioskCode } from "../src/lib/kiosk-code.ts";
import { kioskQrOptions } from "../src/lib/kiosk-qr.ts";

// Read QR's own PNG output with its installed encoder dependency.
const { PNG } = createRequire(import.meta.resolve("qrcode"))("pngjs");
for (const count of [1, 4, 7, 10, 12]) {
  for (const mode of ["phone", "cash"]) {
    test(mode + " QR round trip with " + count + " choices", async () => {
      const now = 1798142400000;
      const raw = JSON.stringify({
        version: 1,
        picks: Array.from({ length: count }, (_, i) => ({
          brandId: "tavo-chicken",
          itemId: "tavo-chicken-desserts-biscoff-milkcake",
          quantity: i + 1,
          selections: {},
        })),
      });
      const prefix = mode === "phone" ? "https://mealdeck.co.uk/kiosk#" : "";
      const code = prefix + kioskCode(mode, raw, now);
      const image = PNG.sync.read(await QR.toBuffer(code, kioskQrOptions));
      const decoded = jsQR(Uint8ClampedArray.from(image.data), image.width, image.height);
      assert.equal(decoded?.data, code);
      assert.equal(readKioskCode(decoded.data.slice(prefix.length), mode, now), raw);
    });
  }
}
