import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/components/play/food-ludo.tsx", import.meta.url), "utf8");
test("manual Food Ludo retry uses the guarded read, not a roll or move", () => {
  expect(source).toContain("refreshRoom.current = () => void refresh();");
  expect(source).toContain("if (stopped || request || document.hidden || !navigator.onLine || lock.current) return;");
  expect(source).toContain("refreshRoom.current = null;");
  expect(source).toContain('board.winner === null && syncState === "checking"');
  expect(source).toContain("onClick={() => refreshRoom.current?.()}");
});
