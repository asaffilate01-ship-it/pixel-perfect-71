import { createServerFn } from "@tanstack/react-start";
import { operation } from "./st-albans-contract";
export const stAlbansOrder = createServerFn({ method: "POST" })
  .validator((input: unknown) => operation.parse(input))
  .handler(async ({ data }) => {
    const { requestKitchen } = await import("./st-albans-entry.server");
    return requestKitchen(data, process.env);
  });
