# Model picker

The chat model picker lets a user inspect available coding-agent and API
providers in a vertical sidebar rail, recognize API-backed providers via an
`API` badge and custom icon, switch provider tabs, search models, and select a
model for the current thread.

## Sub-features

- `model-picker-open` opens the `Choose model` popover from the chat composer's
  `[data-chat-provider-model-picker="true"]` trigger button.
- `model-picker-sidebar-api-badge` overlays an `API` badge on every
  `driver: "api"` provider rail button (and on CLI providers authenticated via
  API key whenever at least one `driver: "api"` provider is present) inside
  `[data-model-picker-sidebar="true"]`.
- `model-picker-custom-icon` renders an API provider's uploaded `iconDataUrl` as
  an `<img>` inside both the sidebar rail button and the model picker trigger
  (falling back to a server icon when no custom icon is uploaded).
- `model-picker-provider-switch` switches the active provider tab in the
  `Providers` vertical toolbar (`aria-pressed="true"`), updates the model list,
  and moves focus cleanly without resizing the popup.
- `model-picker-trigger-api-badge` displays an `API` badge next to the selected
  model name in the composer trigger when an API-backed provider is active.

## How to get to it (user POV)

- Open any project or draft thread from `/` (on a fresh empty workspace, finish
  or skip `/welcome` and click **Start without a project** on `NoProjectsHero`).
- Click the model picker button in the chat composer footer (or press the
  `modelPicker.toggle` keybinding).
- Settings pages such as **Settings → Chat** (text generation model) also embed
  `ProviderModelPicker` with the same trigger attribute.

## Driving it with Playwright

Preconditions:

- An isolated T3 Code dev instance is running via
  `vp run dev --home-dir <scratchDir> --no-seed` and paired in Playwright.
- To verify the `API` badge and custom SVG icon, an enabled `driver: "api"`
  provider with a custom icon exists (for example `Smoke Test OpenAI API`
  created by `api-provider-crud`).

- **Automated smoke pass.** Run:
  `node .agents/skills/verify/scripts/smoke-capture.mjs --log <scratchDir>/dev-runner.log --out-dir <evidenceDir> --scenarios api-provider-crud,model-picker`.
  Reaches the scratch composer from `/`, opens the picker, verifies the
  sidebar `API` badge and custom SVG icon, exercises provider switching, and
  captures `08-model-picker-open.png` (plus `09-model-picker-api-selected.png`
  when selectable).
- **Reach a chat composer on an empty `--no-seed` DB.** Navigate to `/`:
  - If `FirstRunGate` redirects `/` to `/welcome`, click `Start` (when enabled)
    or `Start without an agent` and wait to return to `/`.
  - If `NoProjectsHero` renders (`What should we work on?`), click button
    `Start without a project` and wait for
    `[data-chat-provider-model-picker="true"]`.
- **Open the model picker and inspect the sidebar.** Click
  `[data-chat-provider-model-picker="true"]`. Wait for
  `[data-model-picker-sidebar="true"]` (`aria-label="Providers"`). Capture
  `08-model-picker-open.png`.
- **Verify API provider rail item (`API` badge + custom icon).** Inside
  `[data-model-picker-sidebar="true"]`, locate the rail button matching
  `/^Smoke Test OpenAI API/` (inside `[data-model-picker-provider^="api-"]`).
  Assert:
  - Exact text `API` is visible on the button.
  - An `<img>` child has `src` starting with `data:image/svg+xml`.
- **Exercise provider switching.**
  - If the API rail button is enabled (its delegated CLI is installed on the
    host), click it, assert `aria-pressed="true"`, and capture
    `09-model-picker-api-selected.png`.
  - Click another enabled unselected rail button (`button:not(:disabled)[aria-pressed="false"]`,
    such as `Favorites` or `Replay (dev)`) and assert `aria-pressed="true"`.
  - Press `Escape` to close the popover.

## Gotchas

- Navigating to `/` on a fresh `--no-seed` DB triggers `FirstRunGate` ->
  `/welcome`, and finishing `/welcome` lands on `NoProjectsHero` until you
  click `Start without a project`. Direct navigation to `/settings/providers` or
  `/usage` skips `/welcome`, so `/` is the first route that hits it.
- An `OpenAI` API provider delegates runtime execution to `CodexDriver`
  (`Anthropic` -> `ClaudeDriver`, `Gemini` -> `AntigravityDriver`). If the
  delegated CLI is not installed on the test machine, the API provider still
  appears in `[data-model-picker-sidebar="true"]` with its custom icon and
  `API` badge, but its button is disabled (`opacity-50`, tooltip
  `<Name>: Unavailable...`). Report that precondition rather than treating the
  disabled state as a broken badge.
- Typing in the picker search input hides `[data-model-picker-sidebar="true"]`
  (`showSidebar = !isSearching`). Clear the search box before asserting sidebar
  rail items.
- Existing threads can lock the picker to their starting provider driver
  (`lockedProvider`); always verify cross-provider switching from a fresh
  draft thread (such as `Start without a project`).
