import test from "node:test";
import assert from "node:assert/strict";
import { cleanCode } from "./code-input.mjs";

test("clean only incidental formatting while preserving case and punctuation", () => {
  assert.equal(cleanCode(" \n\u00a0Ab\u200BC-1_2+/=\uFEFF\r"), "AbC-1_2+/=");
  assert.equal(cleanCode("x".repeat(512)).length, 512);
});
test("reject ambiguous input without extracting credentials", () => {
  for (const text of ["", "  ", "abc def", "abc\ndef", "abc\tdef", "abc\u202edef",
    "https://example.invalid/?code=abc", "code=abc", "Code:abc", "x".repeat(513)]) {
    assert.equal(cleanCode(text), "");
  }
});
