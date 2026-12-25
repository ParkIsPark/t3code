# Providers settings

Providers settings separates subscription/CLI coding-agent providers from
direct API providers on `/settings/providers`, and uses conditional
`Subscription` and `API` badges to distinguish authentication modes without
cluttering the left provider list.

## Sub-features

- `providers-section-separation` renders subscription/CLI providers inside the
  master-detail `#providers` section and renders `driver: "api"` instances only
  in the separate `API providers` section below it.
- `providers-badge-gating` suppresses `Subscription` and CLI `API` distinction
  badges when no `driver: "api"` provider exists on the environment, and turns
  them on once at least one API provider is configured.
- `providers-subscription-editor-only` shows the `Subscription` badge only in
  the right-hand `[data-provider-detail]` editor header (`mode="editor"`) for
  subscription-authenticated `codex`, `claudeAgent`, and `antigravity`
  instances—never in the left provider list rows (`mode="list"`).
- `providers-cli-api-badge` shows the `API` badge in both list and editor when
  an API provider exists and a CLI provider uses API-key auth
  (`api-key` / `apiKey` / `api_key` / `gemini-api-key`, or Antigravity
  `authMethod: "gemini-api-key"`).
- `providers-master-detail-selection` switches the `[data-provider-detail]`
  editor pane when selecting any provider row (`Select <Provider>`).

## How to get to it (user POV)

- Click **Settings** in the bottom-left sidebar utility menu, then click
  **Providers** in the settings navigation rail.
- Press `/` inside Settings, search `Providers`, and press `Enter`.
- Navigate directly to `/settings/providers` (optionally with
  `?environmentId=<id>&instanceId=<id>`).

## Driving it with Playwright

Preconditions:

- An isolated T3 Code dev instance is running via
  `vp run dev --home-dir <scratchDir> --no-seed` and paired in Playwright.
- To verify `Subscription` / `API` badge placement, at least one `driver: "api"`
  provider must exist (created during `api-provider-crud`).

- **Automated smoke pass.** Run:
  `node .agents/skills/verify/scripts/smoke-capture.mjs --log <scratchDir>/dev-runner.log --out-dir <evidenceDir> --scenarios providers,api-provider-crud`.
  Captures `01-providers-settings.png` (baseline before any API provider) and
  `05-providers-with-api-badges.png` (after an API provider is added).
- **Verify baseline layout.** Navigate to `/settings/providers` and wait for
  headings `Providers` and `API providers` to be visible (and any `Loading…`
  status to hide). Confirm `#providers` and the `API providers` section both
  render as distinct `<section>` landmarks.
- **Verify API providers stay out of `#providers`.** With `Smoke Test OpenAI
  API` created in `API providers`, query `#providers [data-slot="settings-row"]`
  rows that contain `button[aria-label^="Select "]` and assert count matching
  `Smoke Test OpenAI API` is `0`.
- **Verify `Subscription` badge is editor-only.** In the same left-list rows
  locator (`mode="list"`), assert exact text `Subscription` has count `0`.
- **Verify editor header badge.** Click `button[aria-label="Select Codex"]` (or
  `Select Claude` / `Select Antigravity`) inside `#providers`. Inspect
  `#providers [data-provider-detail]` and confirm its header shows the
  `Subscription` badge (or `API` badge if the host environment authenticates
  that CLI with an API key).

## Gotchas

- `Subscription` badges never appear until at least one `driver: "api"`
  provider is saved on the environment. Checking for `Subscription` on an empty
  `--no-seed` database before adding an API provider is a false failure.
- If the test machine has an ambient API key env var or CLI API-key login for
  Codex, Claude Code, or Antigravity, that CLI row legitimately displays `API`
  instead of `Subscription` in both list and editor.
- The Settings page scrolls inside `[data-settings-page-scroll]`, not `window`.
  Use `scrollIntoViewIfNeeded()` on `#providers` or `API providers` rather than
  `window.scrollTo()`.
- If an older server lacks the `apiProviders` capability, `ApiProvidersSettings`
  returns `null` and API instances are not filtered out of `#providers`.
