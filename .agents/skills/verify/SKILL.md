---
name: verify
description: Headless Playwright visual smoke verification for T3 Code's web and desktop UI against isolated dev state. Use to prove web/desktop flows (providers, API providers, usage limits, model picker), capture reviewable PNG evidence, and assert zero console or page errors from external agent harnesses without touching live user data. Use test-t3-app when driving T3 Code's built-in Browser panel interactively, and test-t3-mobile for native mobile verification.
---

# Verify T3 Code (Visual Smoke Harness)

This skill drives a real, isolated T3 Code web/desktop instance headlessly with
Playwright, exercises user-visible journeys, asserts DOM and error invariants,
and saves PNG evidence plus a JSON report outside the disposable home directory.

It complements [test-t3-app](../test-t3-app/SKILL.md) without replacing it:

- Use **`test-t3-app`** when working interactively inside T3 Code's built-in
  Browser panel (`preview_open`, `preview_navigate`, `preview_snapshot`).
- Use **`verify`** from any external agent harness (Antigravity, Claude Code,
  Codex, or a local terminal) when you need cold, repeatable visual smoke proof
  with saved PNG artifacts and strict console/page-error checks.
- Use **[test-t3-mobile](../test-t3-mobile/SKILL.md)** for native iOS/Android
  mobile verification.

Read [features/README.md](features/README.md) before driving a feature so you
cover every mapped entry point and gotcha.

## Launch

Start T3 Code from the repository root with a disposable `--home-dir` and
`--no-seed`, redirecting output to a log file **inside** `<scratchDir>` so the
one-time pairing URL is destroyed during cleanup.

Windows PowerShell (source Vite+ when `vp` is not on `PATH`):

```powershell
$runId = Get-Date -Format "yyyyMMdd-HHmmss"
$scratchDir = Join-Path $env:TEMP "t3code-verify-home-$runId"
$evidenceDir = Join-Path $env:TEMP "t3code-verify-evidence-$runId"
New-Item -ItemType Directory -Force -Path $scratchDir, $evidenceDir | Out-Null

. "$env:APPDATA\vite-plus\env.ps1"
vp run dev --home-dir $scratchDir --no-seed *>&1 | Tee-Object -FilePath (Join-Path $scratchDir "dev-runner.log")
```

POSIX / shells where `vp` is already on `PATH`:

```sh
RUN_ID="$(date +%Y%m%d-%H%M%S)"
SCRATCH_DIR="/tmp/t3code-verify-home-$RUN_ID"
EVIDENCE_DIR="/tmp/t3code-verify-evidence-$RUN_ID"
mkdir -p "$SCRATCH_DIR" "$EVIDENCE_DIR"

vp run dev --home-dir "$SCRATCH_DIR" --no-seed > "$SCRATCH_DIR/dev-runner.log" 2>&1
```

### Isolation rules

- **Never touch `~/.t3/userdata`.** It holds the developer's live T3 Code
  SQLite database, sessions, and secrets while they work. Passing
  `--home-dir <scratchDir> --no-seed` guarantees a fresh empty database under
  `<scratchDir>/userdata`, skips seeding from `~/.t3/userdata/statev2.sqlite`,
  and isolates `dev-runner`'s SQLite lock (`<scratchDir>/userdata/dev-runner.sqlite`).
- **Never set `VITE_HTTP_URL` or `VITE_WS_URL`.** Browser dev is single-origin
  through Vite's proxy (`/api`, `/ws`, `/oauth`, `/.well-known`).
- **Watch for Vite command-lock and port `5733` collisions.** `dev:desktop` and
  `dev` share default `BASE_WEB_PORT = 5733` (`http://127.0.0.1:5733`) and
  `BASE_SERVER_PORT = 13773`, plus the checkout's `apps/web/node_modules/.vite`
  cache and Vite+ workspace task lock. Although `dev-runner` auto-bumps port
  offsets if ports are busy, running `vp run dev` in the same checkout while
  `dev:desktop` is active can contend on Vite's command lock or port `5733`.
  Stop the competing `dev:desktop` instance first (only if you started it) or
  run verification from a separate worktree; never double-drive a running user
  session.
- **Process lifecycle:** Run `vp run dev` as a tracked background task in your
  harness (not detached with `nohup`, `setsid`, or `tmux`) and capture its task
  ID or PID so Cleanup stops only what you started.

### Readiness markers

Wait until `<scratchDir>/dev-runner.log` contains **both** lines before driving:

1. Server HTTP listener ready:
   `Listening on http://127.0.0.1:<serverPort>` (alongside
   `[dev-runner] mode=dev ... serverPort=<serverPort> webPort=<webPort> baseDir=<scratchDir>`)
2. One-time pairing link emitted by `announceStartupPairingUrl`:
   `pairingUrl: http://127.0.0.1:<webPort>/pair#token=...`

Also verify `http://127.0.0.1:<webPort>` answers HTTP 200 before invoking
Playwright. The pairing token is **one-time**: if a second browser context
needs to pair against the same server, mint a fresh link with:

```sh
node apps/server/src/bin.ts pair --base-dir <scratchDir>
```

Never print or copy a raw `pairingUrl` token into stdout, replies, commits, or
evidence files.

## Doctor

Run this read-only check before launching (and again after launch if anything
looks off) to confirm the environment and instance are worth driving:

```powershell
# 1. Verify Vite+ (`vp`) availability (Windows PowerShell)
. "$env:APPDATA\vite-plus\env.ps1"
vp --version

# 2. Verify Playwright resolves from apps/web and Chromium is installed
node -e "const { createRequire } = require('node:module'); const fs = require('node:fs'); const req = createRequire(process.cwd() + '/apps/web/package.json'); const pw = req('playwright'); const exe = pw.chromium.executablePath(); console.log({ playwright: req.resolve('playwright'), chromium: exe, installed: fs.existsSync(exe) }); if (!fs.existsSync(exe)) process.exit(1);"

# 3. Check for port 5733 / worktree setup collisions before launch
Get-NetTCPConnection -LocalPort 5733 -State Listen -ErrorAction SilentlyContinue | Select-Object LocalAddress, LocalPort, OwningProcess
Test-Path ".t3/setup-running"
```

If Chromium is missing (`installed: false`), install it once from the repo root:

```sh
pnpm --filter @t3tools/web exec playwright install chromium
```

After launch, run a read-only readiness check against `<scratchDir>/dev-runner.log`
**without** printing the pairing token:

```powershell
$log = Get-Content -Raw (Join-Path $scratchDir "dev-runner.log")
[pscustomobject]@{
  hasDevRunnerLine = ($log -match "\[dev-runner\] mode=dev")
  hasListening     = ($log -match "Listening on http://127\.0\.0\.1:\d+")
  hasPairingUrl    = ($log -match "pairingUrl:\s+http://127\.0\.0\.1:\d+/pair#token=")
  hasLockError     = ($log -match "DevRunnerStateDirInUseError|EADDRINUSE|Another dev runner already uses")
}
```

Require `hasListening: true`, `hasPairingUrl: true`, and `hasLockError: false`
before running `smoke-capture.mjs`.

## Drive

Run the bundled Playwright smoke script against the running instance:

```sh
node .agents/skills/verify/scripts/smoke-capture.mjs \
  --log <scratchDir>/dev-runner.log \
  --out-dir <evidenceDir>
```

Run a subset of scenarios when iterating on a single area:

```sh
node .agents/skills/verify/scripts/smoke-capture.mjs \
  --log <scratchDir>/dev-runner.log \
  --out-dir <evidenceDir> \
  --scenarios providers,api-provider-crud
```

### Real routes and stable handles used in this repo

- **Routes:** `/pair#token=...` (auto-submits and redirects to `/`),
  `/settings/providers`, `/usage`, `/` (redirects to `/welcome` on first run,
  then shows `NoProjectsHero` with `Start without a project` on an empty DB).
- **Providers & API providers (`/settings/providers`):**
  - Top subscription/CLI section: `#providers`, list selection buttons
    `Select <Provider>`, detail pane `[data-provider-detail]` (`Subscription`
    badge renders in editor only; `API` badge renders when a CLI uses API-key
    auth and at least one API provider exists).
  - Separate API providers section: heading `API providers`, header button
    `Add API provider`, row controls `Check balance`, `Fetch models`, `Edit`,
    `Delete`, and confirm dialog `Delete API provider?`.
  - Add/Edit dialog inputs: `#api-provider-name`, `#api-provider-icon`,
    `#api-provider-key` (`SecretSourceInput`, redacted on edit), expandable
    `Advanced` (`<details>`), `#api-base-url`, `#api-models-url`,
    `#api-balance-url`, `Add header` (`Add header key`, `Add header value` with
    `type="password"`), `Save`, `Cancel`. `Add param` must remain absent.
- **Usage & limits (`/usage`):**
  - First-visit consent prompt: heading `Show agent usage?`, buttons
    `Don't allow` and `Allow`.
  - Metric selector: `Usage metric` toggle group / select -> `Limits`.
  - API providers section (`UsageCreditsSection`, `[data-usage-api-providers]`):
    renders below `UsageLimitsPooled` as a full-width card with section heading
    `API providers`, one row per configured API provider
    (`[data-usage-api-provider="<instanceId>"]`), provider name, `API` badge,
    status indicator, and button `Check <name> balance`.
- **Chat model picker (`/`):**
  - Empty-DB entry: dismiss `/welcome` (`Start` or `Start without an agent`),
    then click `Start without a project` to open a scratch draft composer.
  - Trigger: `[data-chat-provider-model-picker="true"]`.
  - Popover: `Choose model`, provider rail `[data-model-picker-sidebar="true"]`
    (`aria-label="Providers"`), provider items
    `[data-model-picker-provider="<instanceId>"]` showing custom `<img>` icon
    and `API` badge.

See [features/README.md](features/README.md) and each feature file for detailed
step-by-step recipes and gotchas.

## Evidence

`smoke-capture.mjs` writes all proof artifacts into `--out-dir <evidenceDir>`,
which **must be outside `<scratchDir>`** so cleanup never deletes evidence.

### Artifacts written to `<evidenceDir>`

- `summary.json` — structured result with redacted origin, scenario statuses,
  named DOM assertions, screenshot paths, `consoleErrors`, `pageErrors`, and
  cleanup verification.
- `01-providers-settings.png` — `/settings/providers` baseline layout.
- `02-api-provider-add-dialog.png` — `Add API provider` dialog with `OpenAI`
  preset, custom icon preview, and `Advanced` password-masked header input.
- `03-api-provider-created.png` — saved dummy API provider row with `API` and
  `Unchecked` badges, `Check balance`, and `Fetch models`.
- `04-api-provider-destination-change.png` — `Edit API provider` dialog showing
  redacted key/header fields, destination-change re-entry notice, and blocked
  save alert.
- `05-providers-with-api-badges.png` — subscription vs API separation and
  `Subscription`/`API` badge placement in list vs editor.
- `06-usage-consent.png` — `/usage` consent screen (when shown on a fresh DB).
- `07-usage-limits.png` — `/usage` `Limits` view with full-width
  `UsageCreditsSection` (`API providers`) card below subscription limits.
- `08-model-picker-open.png` — open chat model picker popover with provider
  sidebar (`API` badge and custom icon).
- `09-model-picker-api-selected.png` — model picker switched to the API
  provider (captured when the delegated CLI is installed on the host).

### Proof standards

- Exercise the real user path (pair via `/pair#token=...`, interact with real
  controls); do not use test-only endpoints or internal state setters.
- Require **0 console errors**, **0 uncaught `pageerror`s**, and **0 failed
  assertions** (`summary.json` -> `ok: true`, exit code `0`).
- **Visually inspect every captured PNG directly** using `read_file` (with
  high resolution on Antigravity) before calling a change verified. Confirm
  layout, hierarchy, contrast, badges, icons, and zero unintended truncation.
- Never commit proof screenshots or `summary.json` to git. Keep tokens and
  secrets out of all artifacts and replies.

## Cleanup

Run Cleanup after every verification run — including failed runs — so no dev
server or scratch home is left stranded.

1. **Stop ONLY the dev server you started.**
   - On Antigravity: call `manage_task` with `Action: "kill"` on the background
     task ID that ran `vp run dev`.
   - From a shell with a captured PID: stop only that PID tree
     (`taskkill /PID <pid> /T /F` on Windows; `kill -TERM -<pgid>` on POSIX).
   - **Never kill by process name** (`pkill`, `Stop-Process -Name node`,
     `taskkill /IM node.exe`). Other dev servers and your own agent runtime run
     on Node.
2. **Delete ONLY `<scratchDir>`** (this removes the disposable SQLite database,
   `dev-runner.sqlite` lock, and `dev-runner.log` with its pairing URL):
   - Windows PowerShell: `Remove-Item -Recurse -Force $scratchDir`
   - POSIX: `rm -rf "$SCRATCH_DIR"`
   - **Never** delete `~/.t3/userdata` or the repo's `.t3` directory.
3. **Verify proof artifacts survived cleanup:**
   - Windows PowerShell: `Get-ChildItem $evidenceDir | Select-Object Name, Length`
   - POSIX: `ls -la "$EVIDENCE_DIR"`
   - Confirm `summary.json` and the expected `*.png` files remain intact.

## Helpers

### `scripts/smoke-capture.mjs`

Self-contained Node ESM driver that resolves `playwright` from
`apps/web/package.json` (no extra install required beyond Playwright Chromium).

```text
Usage:
  node .agents/skills/verify/scripts/smoke-capture.mjs \
    (--log <devRunnerLogPath> | --url <pairingUrl>) \
    --out-dir <evidenceDir> \
    [--scenarios providers,api-provider-crud,usage,model-picker] \
    [--viewport 1440x900] \
    [--timeout-ms 20000] \
    [--keep-dummy]
```

| Flag                 | Required               | Default                                          | Purpose                                                                                                                            |
| -------------------- | ---------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `--log <path>`       | One of `--log`/`--url` | —                                                | Reads the latest `http://127.0.0.1:<port>/pair#token=...` from a dev-runner log without ever printing the token.                   |
| `--url <url>`        | One of `--log`/`--url` | —                                                | Uses an explicit one-time pairing URL directly (never logged).                                                                     |
| `--out-dir <dir>`    | Yes                    | —                                                | Directory for PNG screenshots and `summary.json` (must be outside `<scratchDir>`).                                                 |
| `--scenarios <list>` | No                     | `providers,api-provider-crud,usage,model-picker` | Comma-separated scenarios to run in order.                                                                                         |
| `--viewport <WxH>`   | No                     | `1440x900`                                       | Headless Chromium viewport size.                                                                                                   |
| `--timeout-ms <ms>`  | No                     | `20000`                                          | Per-step wait timeout in milliseconds.                                                                                             |
| `--keep-dummy`       | No                     | `false`                                          | Keeps the synthetic `Smoke Test OpenAI API` provider after the run for manual inspection; default deletes it cleanly in `finally`. |
| `--help`             | No                     | —                                                | Prints CLI usage and exits `0`.                                                                                                    |

**Exit codes:** `0` = all scenarios passed with 0 console/page errors and clean
dummy-provider teardown; `1` = assertion failure, navigation failure, or
non-zero console/page errors; `2` = CLI argument error, missing pairing URL, or
missing Playwright Chromium binary.

## Maintenance

As Phase 2/3 features land (or whenever routes, labels, or badges change), run
`/maintain-verification-skill` to reconcile [features/](features/README.md) and
`scripts/smoke-capture.mjs` against the current source tree and live app.
