import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/ops/hubrise")({
  server: {
    handlers: {
      GET: ({ request }) => {
        const url = new URL(request.url);
        if (url.origin !== "https://mealdeck.co.uk" || !["developer","production"].includes(url.searchParams.get("oauth") ?? ""))
          return new Response(null, { status: 404 });
        // The authenticated opening tab reads this same-origin URL and
        // exchanges the code with its sealed state. No credentials in HTML.
        return new Response("Return to the MealDeck kitchen tab to complete the connection.", {
          headers: {"Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"},
        });
      },
      POST: async ({ request }) => {
        const { handleHubriseDeveloperRequest, handleDeveloperCallback } =
          await import("@/lib/mealdeck-hubrise-developer.server");
        if (new URL(request.url).searchParams.get("callback") === "developer") {
          return handleDeveloperCallback(request, process.env);
        }
        return handleHubriseDeveloperRequest(request, process.env);
      },
    },
  },
});
