# Usage and limits

The Usage page displays agent cost, token totals, and current subscription rate
limits on `/usage`, gating local agent log inspection behind an explicit
first-visit consent screen and showing a full-width `API providers` status
card below subscription limits in the `Limits` view.

## Sub-features

- `usage-consent-gate` presents the inline `Show agent usage?` consent screen
  (`UsageAccessQuestion`) with per-agent toggles and `Don't allow` / `Allow`
  buttons when any agent on the selected environment has not yet answered usage
  access.
- `usage-metric-switch` switches between `Cost`, `Tokens`, and `Limits` via the
  `Usage metric` segmented `ToggleGroup` on wide viewports (`@4xl/usage-header`)
  or the compact `Usage metric` `Select` on narrow viewports.
- `usage-credits-section` renders `UsageCreditsSection`
  (`[data-usage-api-providers]`) below `UsageLimitsPooled` on the `Limits` tab
  when the environment supports `apiProviders`, the session has
  `AuthDiagnosticsReadScope`, and at least one `driver: "api"` provider is
  configured.
- `usage-credits-refresh` shows each API provider row
  (`[data-usage-api-provider="<instanceId>"]`) with icon, display name, `API`
  badge, preset/last-checked metadata, semantic colored status dot + label
  (`Available`, `Depleted`, `Rate limited`, `Invalid key`, or `Unchecked`), and
  refresh trigger (`Check <name> balance`, disabled without
  `AuthSettingsWriteScope`).

## How to get to it (user POV)

- Click the **Usage** icon button in the bottom-left sidebar utility menu.
- Open the command palette and choose **Usage**.
- Click a usage summary row in thread details.
- Navigate directly to `/usage`.

## Driving it with Playwright

Preconditions:

- An isolated T3 Code dev instance is running via
  `vp run dev --home-dir <scratchDir> --no-seed` and paired in Playwright.
- To observe `UsageCreditsSection` rows, at least one `driver: "api"` provider
  exists (for example `Smoke Test OpenAI API` created by `api-provider-crud`).

- **Automated smoke pass.** Run:
  `node .agents/skills/verify/scripts/smoke-capture.mjs --log <scratchDir>/dev-runner.log --out-dir <evidenceDir> --scenarios api-provider-crud,usage`.
  Handles the consent screen if shown (`06-usage-consent.png`), switches to
  `Limits`, verifies the full-width `API providers` card sits below limits, and
  captures `07-usage-limits.png`.
- **Handle first-visit consent screen.** Navigate to `/usage` and wait for
  heading `Usage`. Race visibility of heading `Show agent usage?` against
  `[aria-label="Usage metric"]`.
  - If `Show agent usage?` is visible, capture `06-usage-consent.png`, click
    button `Don't allow` (avoids scanning the developer's local CLI usage
    files during smoke testing), and wait for `Show agent usage?` to hide.
- **Switch to `Limits`.** On a `1440x900` viewport, click button `Limits`
  inside `[aria-label="Usage metric"]`. On narrow viewports (`< 896px` header
  container), click `[data-slot="select-trigger"][aria-label="Usage metric"]`
  and pick option `Limits`.
- **Verify full-width API providers card below limits.** Locate button
  `Check Smoke Test OpenAI API balance`, resolve its ancestor
  `[data-usage-api-provider]` row, and assert it renders `Smoke Test OpenAI API`,
  badge `API`, and status text (`Unchecked` before probing). Confirm the
  `[data-usage-api-providers]` section renders below `UsageLimitsPooled` inside
  `UsageLimitsSection`.
- **Capture settled state.** Save `07-usage-limits.png` and verify `0` console
  and `0` page errors.

## Gotchas

- Fresh `--no-seed` runs commonly land on `Show agent usage?` instead of charts
  or limits; always handle the consent prompt before trying to click `Limits`.
  Note that clicking `Allow` scans system-wide agent usage files on the host,
  so smoke runs should click `Don't allow` unless specifically testing usage
  ingestion.
- `UsageCreditsSection` returns `null` when zero `driver: "api"` providers are
  configured or when the session lacks `AuthDiagnosticsReadScope`. Running
  `--scenarios usage` alone against a clean empty DB will not show the API
  providers card. Without `AuthSettingsWriteScope`, rows still render but the
  `Check balance` button is disabled.
- Clicking `Check <name> balance` invokes a live balance probe against the
  provider's endpoint; do not click it with a fake dummy key during offline
  smoke tests.
- The `Usage period` selector (`Past 24h`, `7 days`, `30 days`, `90 days`) is
  intentionally hidden while `Limits` is active because limits are always
  current.
