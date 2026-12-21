/** Synthetic signed-in staff session. `?signedout=1` simulates an expired sign-in. */
export async function initializeMealDeckOpsClient() {
  const signedOut = new URLSearchParams(window.location.search).has("signedout");
  return {
    auth: {
      getSession: async () => ({
        data: { session: signedOut ? null : { access_token: "fixture-only" } },
      }),
    },
  };
}
