import { createServerFn } from "@tanstack/react-start";
export const openStAlbans = createServerFn({ method: "POST" }).handler(
  async () => {
    const { kitchenEntry } = await import("./st-albans-entry.server");
    return kitchenEntry(process.env.ST_ALBANS_HANDOFF_KEY ?? "");
  },
);
