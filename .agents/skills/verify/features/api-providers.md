# API providers

API providers let a user connect direct API-key-backed OpenAI, Anthropic, or
Gemini endpoints on an environment with optional custom icons, base URLs,
redacted custom headers, model list refresh with per-model notes, and on-demand
balance checks.

## Sub-features

- `api-provider-create` creates a new API provider from the `Add API provider`
  dialog with preset (`OpenAI`, `Anthropic`, `Gemini`), display name, optional
  icon (`<= 64 KB`), API key, and optional `Advanced` overrides.
- `api-provider-secret-redaction` never returns stored API keys or saved custom
  header values to the edit dialog; `#api-provider-key` shows the stored-secret
  placeholder and each header value uses `type="password"` with redacted dots
  (`••••••`).
- `api-provider-destination-change` detects changes to preset, `#api-base-url`,
  `#api-models-url`, or `#api-balance-url`, warns the user to re-enter the API
  key and saved header values, switches redacted header placeholders to
  `Re-enter value`, and blocks saving until secrets are re-entered.
- `api-provider-no-extra-params` omits any `Add param` UI from the `Advanced`
  drawer while retaining custom headers (`Add header`).
- `api-provider-models-and-notes` fetches the live model catalog (`Fetch
  models`), lists models inside a collapsible `<details>` summary (`<N> models`),
  persists per-model notes on blur (`Note for <model>`), and supports adding a
  custom model ID (`Model ID` + `Add model`).
- `api-provider-balance-check` triggers `Check balance`, updates the status
  badge (`Available`, `Depleted`, `Rate limited`, `Invalid key`, or
  `Unchecked`), and renders an `Add credit ↗` link when status is `Depleted`
  with a billing URL.
- `api-provider-toggle-and-delete` toggles enablement via the row `Switch`
  (`Enable <name>`) and deletes a provider through the `Delete API provider?`
  confirmation alert dialog.

## How to get to it (user POV)

- Open **Settings** from the bottom-left sidebar utility menu, select
  **Providers**, and scroll to the **API providers** section.
- Navigate directly to `/settings/providers` and scroll to the **API
  providers** heading.

## Driving it with Playwright

Preconditions:

- An isolated T3 Code dev instance is running via
  `vp run dev --home-dir <scratchDir> --no-seed`, paired in Playwright, with
  `apiProviders` capability enabled on the primary environment.
- The current session has `AuthProvidersManageScope` and
  `AuthSettingsWriteScope` (true for local paired admin sessions).

- **Automated smoke pass.** Run:
  `node .agents/skills/verify/scripts/smoke-capture.mjs --log <scratchDir>/dev-runner.log --out-dir <evidenceDir> --scenarios api-provider-crud`.
  Creates `Smoke Test OpenAI API`, verifies dialog invariants, tests edit
  redaction and destination-change blocking, captures screenshots
  `02-api-provider-add-dialog.png`, `03-api-provider-created.png`, and
  `04-api-provider-destination-change.png`, and deletes the dummy row in
  cleanup.
- **Open Add dialog and verify preset + Advanced invariants.** On
  `/settings/providers`, scroll heading `API providers` into view and click
  button `Add API provider`. In dialog `Add API provider`:
  - Assert the first `[data-slot="select-trigger"]` renders `OpenAI`.
  - Fill `#api-provider-name` with `Smoke Test OpenAI API` and upload a small
    SVG via `#api-provider-icon` (wait for button `Clear` to appear).
  - Fill `#api-provider-key` with a synthetic dummy key.
  - Expand `details > summary` (`Advanced`) and wait for `#api-base-url`.
  - Assert button `Add param` has count `0`.
  - Click `Add header`, assert input `Add header value` has `type="password"`,
    and fill `Add header key` and `Add header value`.
  - Click `Save`. Dialog closes and a `[data-slot="settings-row"]` containing
    `Smoke Test OpenAI API`, badges `API` and `Unchecked`, uploaded `<img>`,
    and buttons `Check balance`, `Fetch models`, `Edit`, `Delete` appears.
- **Verify secret redaction and destination-change guard on Edit.** Click
  `Edit` on the saved row. In dialog `Edit API provider`:
  - Assert `#api-provider-key` has empty `inputValue()` and placeholder
    `Stored secret, enter a new value to replace`.
  - Expand `Advanced`; assert `Add header value` has `type="password"`, empty
    `inputValue()`, and placeholder `••••••`.
  - Fill `#api-base-url` with `https://api.example.invalid/v1`.
  - Assert text `Enter the API key and saved header values again for the new
    provider or endpoint.` becomes visible and `Add header value` placeholder
    changes to `Re-enter value`.
  - Click `Save` without re-entering secrets; assert `role="alert"` displays
    `Check the provider details.` and the dialog remains open. Click `Cancel`.
- **Fetch models and edit per-model notes (real or local-mock endpoint only).**
  With a reachable endpoint and valid key, click `Fetch models` on the row,
  expand the `<N> models` `<details>` summary, fill `Note for <model>`, blur to
  save, or enter a custom ID in placeholder `Model ID` and click `Add model`.
  Reload `/settings/providers` and confirm custom models and notes persist.
- **Check balance (real or local-mock endpoint only).** Click `Check balance`
  on the row and observe the status badge transition from `Unchecked` to
  `Available`, `Depleted`, `Rate limited`, or `Invalid key` (without leaving an
  unexplained alert).
- **Delete cleanup.** Click `Delete` on the row; in `alertdialog`
  `Delete API provider?`, click `Delete`. Confirm the row detaches from the
  `API providers` section.

## Gotchas

- `API providers` sits below the tall `#providers` master-detail card inside
  `[data-settings-page-scroll]`. Scroll the heading or button into view before
  capturing screenshots or clicking.
- `#api-provider-key` uses `SecretInput` (`type="text"` masked with CSS
  `-webkit-text-security: disc` to avoid browser password-manager prompts),
  whereas `Add header value` uses native `type="password"`. Do not assert
  `type="password"` on `#api-provider-key`.
- Do not click `Check balance` or `Fetch models` against real OpenAI/Anthropic/
  Gemini URLs with a fake key during offline smoke runs; it makes real outbound
  requests and surfaces `Balance check failed.` / `Could not fetch models.`
  error alerts.
- Uploaded icons larger than 64 KB (`65536` bytes) are rejected client-side
  with `Icon must be 64 KB or smaller.`.
- In read-only sessions (missing `AuthProvidersManageScope` or
  `AuthSettingsWriteScope`), `Add API provider`, `Edit`, `Delete`, and the
  enable switch are hidden, and `Check balance` / `Fetch models` are disabled.
