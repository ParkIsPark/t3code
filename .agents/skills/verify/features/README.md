# T3 Code verification map

This directory is the maintained verification map for T3 Code's web and desktop
UI. Read this index before driving the app, then follow the matching feature
file as the recipe.

## Baseline preconditions

- Launch T3 Code from the repository root against a disposable state directory:
  `vp run dev --home-dir <scratchDir> --no-seed` (on Windows PowerShell, source
  Vite+ first with `. "$env:APPDATA\vite-plus\env.ps1"`).
- Never point a verification server at `~/.t3/userdata` and never set
  `VITE_HTTP_URL` or `VITE_WS_URL`.
- Confirm the dev-runner log contains both
  `Listening on http://127.0.0.1:<serverPort>` and
  `pairingUrl: http://127.0.0.1:<webPort>/pair#token=...` with zero lock or
  port collisions.
- Confirm Playwright resolves from `apps/web/package.json` and Chromium is
  installed (`pnpm --filter @t3tools/web exec playwright install chromium`).
- Write proof screenshots and `summary.json` to an `--out-dir <evidenceDir>`
  outside `<scratchDir>` so cleanup preserves the evidence.
- Never drive an instance started by the developer (`dev:desktop` or live
  install).

## Driving conventions

- Pair once per browser context by opening the one-time `/pair#token=...` URL
  and waiting for it to redirect away from `/pair`.
- Prefer ARIA roles, accessible names, form labels, and `data-*` attributes
  over layout coordinates or CSS classes.
- Never print or persist pairing tokens or API keys in stdout, logs stored in
  `<evidenceDir>`, screenshots, or reports.
- Clean up any synthetic provider or test state created during the run unless
  `--keep-dummy` is explicitly passed.

## Proof and skip reporting

- Capture both the action state (such as open dialogs, validation notices, or
  consent prompts) and the settled end state.
- Every UI proof requires `0` browser console errors, `0` uncaught `pageerror`s,
  and direct visual inspection of the captured PNGs via `read_file`.
- If a host lacks an optional local CLI (for example, `codex` CLI is not
  installed, leaving an `OpenAI` API provider visible in the model picker rail
  but disabled), report that precondition explicitly rather than silently
  skipping or weakening the check.

## Feature entry contract

Each feature file starts with an H1 title and one summary paragraph, followed by
exactly four H2 sections in order:

1. `## Sub-features` — short IDs with one line per user-visible behavior.
2. `## How to get to it (user POV)` — every user entry point to the feature.
3. `## Driving it with Playwright` — starts with `Preconditions:` followed by
   labeled bullets pairing each user action with exact Playwright/script steps
   and observable proof.
4. `## Gotchas` — traps that waste or invalidate a verification run.

## Features

| Feature                                       | Route                 | Smoke Scenario                   | Coverage                                                                                                                                |
| --------------------------------------------- | --------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| [API providers](./api-providers.md)           | `/settings/providers` | `api-provider-crud`              | Phase 1 `ApiProvider` create/edit/delete, secret redaction, destination-change re-entry, model fetch/notes, balance check               |
| [Providers settings](./providers-settings.md) | `/settings/providers` | `providers`, `api-provider-crud` | Subscription/CLI vs API provider section separation and `Subscription`/`API` badge placement in editor vs list                          |
| [Usage and limits](./usage-limits.md)         | `/usage`              | `usage`                          | First-visit `/usage` consent screen (`Show agent usage?`) and `UsageCreditsSection` API status chips rendered above subscription limits |
| [Model picker](./model-picker.md)             | `/`                   | `model-picker`                   | Chat composer model picker sidebar `API` badge, custom uploaded SVG icon, and provider tab switching                                    |
