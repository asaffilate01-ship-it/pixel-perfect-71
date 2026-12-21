# Luton marketplace panel fixture

`tests/fixtures/luton-market/vite.config.ts` serves the real Luton marketplace panel with the
production CSS on a disposable server. The staff client is a stub and there is no backend: the
browser script `scripts/audit-mealdeck-luton-market.py` answers every `/api/ops/hubrise` request
itself. It checks setup pending, temporary errors, automatic and manual recovery, return to the
screen, no duplicate alerts or overlapping reads, the stale-version notice without a reload,
expired sign-in, owner-only settings, wording and phone layout. Nothing here reaches a provider.

    bunx vite --config tests/fixtures/luton-market/vite.config.ts &
    python3 scripts/audit-mealdeck-luton-market.py
