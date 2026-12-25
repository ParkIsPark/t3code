#!/usr/bin/env node

import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

const fs = NodeFS;
const { createRequire } = NodeModule;
const path = NodePath;
const process = NodeProcess;

const ALL_SCENARIOS = ["providers", "api-provider-crud", "usage", "model-picker"];
const DUMMY_PROVIDER_NAME = "Smoke Test OpenAI API";
const DUMMY_API_KEY = "sk-smoke-dummy-0000000000000000";
const DUMMY_HEADER_KEY = "X-Smoke-Verify";
const DUMMY_HEADER_VALUE = "smoke-header-secret-value";
const DUMMY_REDIRECT_BASE_URL = "https://api.example.invalid/v1";
const REDACTED_DOTS = "\u2022\u2022\u2022\u2022\u2022\u2022";
const DUMMY_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
  '<rect width="24" height="24" rx="6" fill="#0ea5e9"/>' +
  '<circle cx="12" cy="12" r="6" fill="#ffffff"/>' +
  "</svg>";

function printUsage() {
  const lines = [
    "Usage:",
    "  node .agents/skills/verify/scripts/smoke-capture.mjs \\",
    "    (--log <devRunnerLogPath> | --url <pairingUrl>) \\",
    "    --out-dir <evidenceDir> \\",
    "    [--scenarios providers,api-provider-crud,usage,model-picker] \\",
    "    [--viewport 1440x900] \\",
    "    [--timeout-ms 20000] \\",
    "    [--keep-dummy]",
    "",
    "Scenarios:",
    `  ${ALL_SCENARIOS.join(", ")}`,
    "",
    "Exit codes:",
    "  0  All scenarios passed with zero console and page errors.",
    "  1  One or more assertions, navigations, console errors, or page errors failed.",
    "  2  Invalid CLI arguments, missing pairing URL, or Playwright Chromium unavailable.",
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

function parseArgs(argv) {
  const opts = {
    logPath: null,
    pairingUrl: null,
    outDir: null,
    scenarios: [...ALL_SCENARIOS],
    viewport: { width: 1440, height: 900 },
    timeoutMs: 20_000,
    keepDummy: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
      continue;
    }
    if (arg === "--keep-dummy") {
      opts.keepDummy = true;
      continue;
    }
    const nextValue = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${arg}`);
      }
      i += 1;
      return argv[i];
    };
    if (arg === "--log") {
      opts.logPath = nextValue();
    } else if (arg === "--url") {
      opts.pairingUrl = nextValue();
    } else if (arg === "--out-dir") {
      opts.outDir = nextValue();
    } else if (arg === "--scenarios") {
      const raw = nextValue();
      const parsed = raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (parsed.length === 0) {
        throw new Error("--scenarios must list at least one scenario.");
      }
      const invalid = parsed.filter((s) => !ALL_SCENARIOS.includes(s));
      if (invalid.length > 0) {
        throw new Error(
          `Unknown scenario(s): ${invalid.join(", ")}. Valid scenarios: ${ALL_SCENARIOS.join(", ")}`,
        );
      }
      opts.scenarios = [...new Set(parsed)];
    } else if (arg === "--viewport") {
      const raw = nextValue();
      const match = /^(\d+)x(\d+)$/i.exec(raw);
      if (!match) {
        throw new Error(`Invalid --viewport "${raw}". Expected WxH (for example 1440x900).`);
      }
      const width = Number(match[1]);
      const height = Number(match[2]);
      if (width < 320 || height < 320 || width > 7680 || height > 4320) {
        throw new Error(`Viewport ${width}x${height} is outside supported bounds (320..7680).`);
      }
      opts.viewport = { width, height };
    } else if (arg === "--timeout-ms") {
      const raw = Number(nextValue());
      if (!Number.isFinite(raw) || raw < 1000) {
        throw new Error("--timeout-ms must be a number >= 1000.");
      }
      opts.timeoutMs = Math.floor(raw);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function stripAnsi(text) {
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

function redactSecrets(text) {
  return String(text)
    .replace(/(#token=)[^\s"'<>]+/gi, "$1[REDACTED]")
    .replaceAll(DUMMY_API_KEY, "[REDACTED_DUMMY_KEY]")
    .replaceAll(DUMMY_HEADER_VALUE, "[REDACTED_DUMMY_HEADER]");
}

function extractPairingUrlFromLog(logPath) {
  const resolved = path.resolve(logPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Log file not found: ${resolved}`);
  }
  const buf = fs.readFileSync(resolved);
  const text =
    buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe
      ? buf.subarray(2).toString("utf16le")
      : buf.toString("utf8");
  const raw = stripAnsi(text);
  const preferredMatches = [
    ...raw.matchAll(
      /(?:pairingUrl|Pairing URL):\s*(https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/pair#token=[^\s"'<>]+)/gi,
    ),
  ];
  if (preferredMatches.length > 0) {
    return preferredMatches[preferredMatches.length - 1][1];
  }
  const fallbackMatches = [
    ...raw.matchAll(/https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/pair#token=[^\s"'<>]+/gi),
  ];
  if (fallbackMatches.length > 0) {
    return fallbackMatches[fallbackMatches.length - 1][0];
  }
  throw new Error(
    `No one-time pairingUrl found in ${resolved}. Wait for 'Listening on http://127.0.0.1:<port>' and 'pairingUrl: http://127.0.0.1:<webPort>/pair#token=...' before running smoke-capture.`,
  );
}

function loadPlaywright() {
  const repoRoot = path.resolve(import.meta.dirname, "../../../..");
  const webPkgPath = path.join(repoRoot, "apps", "web", "package.json");
  if (!fs.existsSync(webPkgPath)) {
    throw new Error(`Could not locate apps/web/package.json at ${webPkgPath}`);
  }
  const webRequire = createRequire(webPkgPath);
  let pw;
  try {
    pw = webRequire("playwright");
  } catch (error) {
    throw new Error(
      `Could not resolve 'playwright' from ${webPkgPath}. Run 'vp i' from the repo root. Cause: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const executablePath = pw.chromium.executablePath();
  if (!executablePath || !fs.existsSync(executablePath)) {
    throw new Error(
      `Playwright Chromium is not installed at ${executablePath || "(unknown)"}. Run 'pnpm --filter @t3tools/web exec playwright install chromium'.`,
    );
  }
  return pw;
}

function assertCondition(condition, message, assertions) {
  assertions.push({ check: message, passed: Boolean(condition) });
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function captureShot(page, outDir, filename, screenshots) {
  const target = path.join(outDir, filename);
  await page.screenshot({ path: target });
  screenshots.push(target);
  return target;
}

async function waitForProvidersPageReady(page, timeoutMs) {
  const providersHeading = page.getByRole("heading", { name: "Providers", exact: true });
  await providersHeading.waitFor({ state: "visible", timeout: timeoutMs });
  const loadingNotice = page.getByRole("status").filter({ hasText: "Loading" });
  if ((await loadingNotice.count()) > 0) {
    await loadingNotice.first().waitFor({ state: "hidden", timeout: timeoutMs });
  }
  const apiHeading = page.getByRole("heading", { name: "API providers", exact: true });
  await apiHeading.waitFor({ state: "visible", timeout: timeoutMs });
}

async function scrollElementIntoView(locator) {
  await locator.scrollIntoViewIfNeeded();
}

async function pairBrowser(page, pairingUrl, timeoutMs) {
  await page.goto(pairingUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs });

  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const currentUrl = new URL(page.url());
    if (!currentUrl.pathname.startsWith("/pair")) {
      return currentUrl.origin;
    }
    const alert = page.locator('[role="alert"]').first();
    if (await alert.isVisible().catch(() => false)) {
      const alertText = ((await alert.textContent().catch(() => "")) || "").trim();
      throw new Error(
        `Pairing failed on /pair (${alertText || "unknown error"}). One-time tokens cannot be reused; mint a fresh link with 'node apps/server/src/bin.ts pair --base-dir <scratchDir>'.`,
      );
    }
    await page.waitForTimeout(150);
  }

  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for /pair to redirect to the authenticated app.`,
  );
}

async function runProvidersScenario(page, origin, outDir, timeoutMs, screenshots, assertions) {
  await page.goto(`${origin}/settings/providers`, {
    waitUntil: "domcontentloaded",
    timeout: timeoutMs,
  });
  await waitForProvidersPageReady(page, timeoutMs);

  const providersSection = page.locator("#providers");
  const apiSection = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "API providers", exact: true }) });
  const addApiBtn = apiSection.getByRole("button", { name: "Add API provider", exact: true });

  assertCondition(
    await providersSection.isVisible(),
    "Providers subscription/CLI section (#providers) is visible",
    assertions,
  );
  assertCondition(
    await apiSection.isVisible(),
    "Dedicated API providers section is visible separately from Providers",
    assertions,
  );
  assertCondition(await addApiBtn.isVisible(), "'Add API provider' button is visible", assertions);

  await captureShot(page, outDir, "01-providers-settings.png", screenshots);
}

async function runApiProviderCrudScenario(
  page,
  origin,
  outDir,
  timeoutMs,
  screenshots,
  assertions,
  state,
) {
  if (!new URL(page.url()).pathname.startsWith("/settings/providers")) {
    await page.goto(`${origin}/settings/providers`, {
      waitUntil: "domcontentloaded",
      timeout: timeoutMs,
    });
  }
  await waitForProvidersPageReady(page, timeoutMs);

  const apiSection = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "API providers", exact: true }) });
  const addApiBtn = apiSection.getByRole("button", { name: "Add API provider", exact: true });
  await scrollElementIntoView(addApiBtn);
  await addApiBtn.click();

  const dialog = page.getByRole("dialog", { name: "Add API provider" });
  await dialog.waitFor({ state: "visible", timeout: timeoutMs });

  const presetTrigger = dialog.locator('[data-slot="select-trigger"]').first();
  const presetText = ((await presetTrigger.textContent()) || "").trim();
  assertCondition(
    presetText.includes("OpenAI"),
    `Preset trigger renders 'OpenAI' label (got '${presetText}')`,
    assertions,
  );

  await dialog.locator("#api-provider-name").fill(DUMMY_PROVIDER_NAME);
  await dialog.locator("#api-provider-icon").setInputFiles({
    name: "smoke-icon.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(DUMMY_ICON_SVG, "utf8"),
  });
  await dialog.getByRole("button", { name: "Clear", exact: true }).waitFor({
    state: "visible",
    timeout: timeoutMs,
  });
  await dialog.locator("#api-provider-key").fill(DUMMY_API_KEY);

  const advancedSummary = dialog.locator("details > summary", { hasText: "Advanced" });
  await advancedSummary.click();
  await dialog.locator("#api-base-url").waitFor({ state: "visible", timeout: timeoutMs });

  const addParamCount = await dialog.getByRole("button", { name: "Add param" }).count();
  assertCondition(
    addParamCount === 0,
    "'Add param' button is absent from API provider dialog",
    assertions,
  );

  await dialog.getByRole("button", { name: "Add header", exact: true }).click();
  const headerKeyInput = dialog.getByLabel("Add header key");
  const headerValueInput = dialog.getByLabel("Add header value");
  await headerKeyInput.waitFor({ state: "visible", timeout: timeoutMs });

  const headerValueType = await headerValueInput.getAttribute("type");
  assertCondition(
    headerValueType === "password",
    `Header value input uses type="password" (got '${String(headerValueType)}')`,
    assertions,
  );

  await headerKeyInput.fill(DUMMY_HEADER_KEY);
  await headerValueInput.fill(DUMMY_HEADER_VALUE);

  await captureShot(page, outDir, "02-api-provider-add-dialog.png", screenshots);

  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.waitFor({ state: "hidden", timeout: timeoutMs });

  const dummyRow = apiSection
    .locator('[data-slot="settings-row"]')
    .filter({ hasText: DUMMY_PROVIDER_NAME });
  await dummyRow.waitFor({ state: "visible", timeout: timeoutMs });
  state.dummyCreated = true;

  assertCondition(
    await dummyRow.getByText("API", { exact: true }).isVisible(),
    "Saved API provider row renders 'API' badge",
    assertions,
  );
  assertCondition(
    await dummyRow.getByText("Unchecked", { exact: true }).isVisible(),
    "Saved API provider row starts with 'Unchecked' balance status",
    assertions,
  );
  assertCondition(
    await dummyRow.getByRole("button", { name: "Check balance", exact: true }).isVisible(),
    "Saved API provider row exposes 'Check balance' button",
    assertions,
  );
  assertCondition(
    await dummyRow.getByRole("button", { name: "Fetch models", exact: true }).isVisible(),
    "Saved API provider row exposes 'Fetch models' button",
    assertions,
  );
  const rowIconSrc = await dummyRow.locator("img").first().getAttribute("src");
  assertCondition(
    typeof rowIconSrc === "string" && rowIconSrc.startsWith("data:image/svg+xml"),
    "Saved API provider row renders uploaded custom SVG icon",
    assertions,
  );

  await scrollElementIntoView(dummyRow);
  await captureShot(page, outDir, "03-api-provider-created.png", screenshots);

  // Edit dialog: verify secret redaction and destination-change re-entry guard.
  await dummyRow.getByRole("button", { name: "Edit", exact: true }).click();
  const editDialog = page.getByRole("dialog", { name: "Edit API provider" });
  await editDialog.waitFor({ state: "visible", timeout: timeoutMs });

  const editKeyValue = await editDialog.locator("#api-provider-key").inputValue();
  const editKeyPlaceholder = await editDialog
    .locator("#api-provider-key")
    .getAttribute("placeholder");
  assertCondition(
    editKeyValue === "",
    "Edit dialog never pre-fills raw stored API key",
    assertions,
  );
  assertCondition(
    typeof editKeyPlaceholder === "string" &&
      editKeyPlaceholder.includes("Stored secret, enter a new value to replace"),
    `Edit dialog shows redacted key placeholder (got '${String(editKeyPlaceholder)}')`,
    assertions,
  );

  await editDialog.locator("details > summary", { hasText: "Advanced" }).click();
  await editDialog.locator("#api-base-url").waitFor({ state: "visible", timeout: timeoutMs });

  const editHeaderValueInput = editDialog.getByLabel("Add header value");
  const editHeaderType = await editHeaderValueInput.getAttribute("type");
  const editHeaderValue = await editHeaderValueInput.inputValue();
  const editHeaderPlaceholder = await editHeaderValueInput.getAttribute("placeholder");
  assertCondition(
    editHeaderType === "password",
    `Edit dialog header value input keeps type="password" (got '${String(editHeaderType)}')`,
    assertions,
  );
  assertCondition(
    editHeaderValue === "",
    "Edit dialog never pre-fills raw stored header value",
    assertions,
  );
  assertCondition(
    editHeaderPlaceholder === REDACTED_DOTS,
    "Edit dialog shows redacted dots placeholder for unchanged header value",
    assertions,
  );

  await editDialog.locator("#api-base-url").fill(DUMMY_REDIRECT_BASE_URL);
  const destinationNotice = editDialog.getByText(
    "Enter the API key and saved header values again for the new provider or endpoint.",
  );
  await destinationNotice.waitFor({ state: "visible", timeout: timeoutMs });
  assertCondition(
    await destinationNotice.isVisible(),
    "Destination-change re-entry notice appears when Base URL changes",
    assertions,
  );

  const reenterPlaceholder = await editHeaderValueInput.getAttribute("placeholder");
  assertCondition(
    reenterPlaceholder === "Re-enter value",
    `Header value placeholder switches to 'Re-enter value' on destination change (got '${String(reenterPlaceholder)}')`,
    assertions,
  );

  // Saving without re-entering secrets must be blocked client-side with an alert.
  await editDialog.getByRole("button", { name: "Save", exact: true }).click();
  const validationAlert = editDialog.getByRole("alert");
  await validationAlert.waitFor({ state: "visible", timeout: timeoutMs });
  assertCondition(
    ((await validationAlert.textContent()) || "").includes("Check the provider details."),
    "Saving after destination change without re-entering secrets is blocked with validation alert",
    assertions,
  );

  await captureShot(page, outDir, "04-api-provider-destination-change.png", screenshots);

  await editDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await editDialog.waitFor({ state: "hidden", timeout: timeoutMs });

  // With an API provider present, verify Subscription vs API separation and badge placement.
  const providersSection = page.locator("#providers");
  await scrollElementIntoView(providersSection);
  const listRows = providersSection
    .locator('[data-slot="settings-row"]')
    .filter({ has: page.locator('button[aria-label^="Select "]') });

  const dummyInSubscriptionList = await listRows.filter({ hasText: DUMMY_PROVIDER_NAME }).count();
  assertCondition(
    dummyInSubscriptionList === 0,
    "API provider does not appear inside the top subscription/CLI Providers list",
    assertions,
  );

  const listSubscriptionBadgeCount = await listRows
    .getByText("Subscription", { exact: true })
    .count();
  assertCondition(
    listSubscriptionBadgeCount === 0,
    "'Subscription' badge is absent from left provider list rows (editor-only invariant)",
    assertions,
  );

  const candidateSelectors = [
    'button[aria-label="Select Codex"]',
    'button[aria-label="Select Claude"]',
    'button[aria-label="Select Antigravity"]',
  ];
  let checkedEditorBadge = false;
  for (const selector of candidateSelectors) {
    const candidateBtn = providersSection.locator(selector).first();
    if ((await candidateBtn.count()) > 0 && (await candidateBtn.isVisible())) {
      await candidateBtn.click();
      const detailPane = providersSection.locator("[data-provider-detail]");
      await detailPane.waitFor({ state: "visible", timeout: timeoutMs });
      const hasSubBadge = (await detailPane.getByText("Subscription", { exact: true }).count()) > 0;
      const hasApiBadge = (await detailPane.getByText("API", { exact: true }).count()) > 0;
      assertCondition(
        hasSubBadge || hasApiBadge,
        "Selected provider editor shows 'Subscription' badge (or 'API' if CLI uses API-key auth) when an API provider exists",
        assertions,
      );
      checkedEditorBadge = true;
      break;
    }
  }
  assertCondition(
    checkedEditorBadge,
    "At least one subscription-capable provider (Codex, Claude, or Antigravity) was inspected in editor pane",
    assertions,
  );

  await captureShot(page, outDir, "05-providers-with-api-badges.png", screenshots);
}

async function selectUsageLimitsMetric(page) {
  const wideLimitsToggle = page
    .locator('[aria-label="Usage metric"]')
    .getByRole("button", { name: "Limits", exact: true });
  if (await wideLimitsToggle.isVisible().catch(() => false)) {
    await wideLimitsToggle.click();
    return;
  }
  const compactMetricSelect = page
    .locator('[data-slot="select-trigger"][aria-label="Usage metric"]')
    .first();
  await compactMetricSelect.click();
  await page.getByRole("option", { name: "Limits", exact: true }).click();
}

async function runUsageScenario(page, origin, outDir, timeoutMs, screenshots, assertions, state) {
  await page.goto(`${origin}/usage`, { waitUntil: "domcontentloaded", timeout: timeoutMs });

  const usageHeading = page.getByRole("heading", { name: "Usage", exact: true });
  await usageHeading.waitFor({ state: "visible", timeout: timeoutMs });

  const consentHeading = page.getByRole("heading", { name: "Show agent usage?", exact: true });
  let consentCaptured = false;
  const dismissConsentIfVisible = async () => {
    if (!(await consentHeading.isVisible().catch(() => false))) {
      return false;
    }
    if (!consentCaptured) {
      await captureShot(page, outDir, "06-usage-consent.png", screenshots);
      consentCaptured = true;
    }
    await page.getByRole("button", { name: "Don't allow", exact: true }).click();
    await consentHeading.waitFor({ state: "hidden", timeout: timeoutMs });
    return true;
  };

  await page.locator('[aria-label="Usage metric"]').first().waitFor({
    state: "visible",
    timeout: timeoutMs,
  });
  await dismissConsentIfVisible();
  await selectUsageLimitsMetric(page);

  if (state.dummyCreated) {
    const checkChipButton = page.getByRole("button", {
      name: `Check ${DUMMY_PROVIDER_NAME} balance`,
      exact: true,
    });
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await dismissConsentIfVisible()) {
        await selectUsageLimitsMetric(page);
      }
      if (await checkChipButton.isVisible().catch(() => false)) {
        break;
      }
      await page.waitForTimeout(150);
    }
    await checkChipButton.waitFor({ state: "visible", timeout: 2000 });
    const row = checkChipButton.locator("xpath=ancestor::*[@data-usage-api-provider][1]");
    assertCondition(
      await row.getByText(DUMMY_PROVIDER_NAME, { exact: true }).isVisible(),
      "Usage Limits page renders UsageCreditsSection row for API provider",
      assertions,
    );
    assertCondition(
      await row.getByText("API", { exact: true }).isVisible(),
      "UsageCreditsSection row renders 'API' badge",
      assertions,
    );

    const creditsBelowLimits = await row.evaluate((rowEl) => {
      const section = rowEl.closest('[data-usage-api-providers="true"]');
      const container = section?.parentElement;
      return Boolean(
        section &&
        container &&
        container.children.length >= 2 &&
        container.firstElementChild !== section,
      );
    });
    assertCondition(
      creditsBelowLimits,
      "UsageCreditsSection API providers card renders below subscription limits inside UsageLimitsSection",
      assertions,
    );
  } else {
    // Allow late-arriving consent prompts or limits cards to settle when running standalone.
    const settleUntil = Date.now() + 1500;
    while (Date.now() < settleUntil) {
      if (await dismissConsentIfVisible()) {
        await selectUsageLimitsMetric(page);
      }
      await page.waitForTimeout(150);
    }
  }

  await captureShot(page, outDir, "07-usage-limits.png", screenshots);
}

async function openChatComposer(page, origin, timeoutMs) {
  await page.goto(`${origin}/`, { waitUntil: "domcontentloaded", timeout: timeoutMs });

  const pickerTrigger = page.locator('[data-chat-provider-model-picker="true"]').first();
  const startWithoutProjectBtn = page.getByRole("button", {
    name: "Start without a project",
    exact: true,
  });
  const welcomeStartBtn = page.getByRole("button", { name: "Start", exact: true });
  const welcomeNoAgentBtn = page.getByRole("button", {
    name: "Start without an agent",
    exact: true,
  });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pickerTrigger.isVisible().catch(() => false)) {
      return pickerTrigger;
    }
    if (await startWithoutProjectBtn.isVisible().catch(() => false)) {
      await startWithoutProjectBtn.click();
      await pickerTrigger.waitFor({
        state: "visible",
        timeout: Math.max(2000, deadline - Date.now()),
      });
      return pickerTrigger;
    }
    const pathname = new URL(page.url()).pathname;
    if (pathname.startsWith("/welcome")) {
      if (
        (await welcomeStartBtn.isVisible().catch(() => false)) &&
        (await welcomeStartBtn.isEnabled().catch(() => false))
      ) {
        await welcomeStartBtn.click();
      } else if (
        (await welcomeNoAgentBtn.isVisible().catch(() => false)) &&
        (await welcomeNoAgentBtn.isEnabled().catch(() => false))
      ) {
        await welcomeNoAgentBtn.click();
      }
    }
    await page.waitForTimeout(200);
  }

  throw new Error(
    `Timed out after ${timeoutMs}ms reaching a chat composer with [data-chat-provider-model-picker="true"] from '/' (last URL: ${new URL(page.url()).pathname}).`,
  );
}

async function runModelPickerScenario(
  page,
  origin,
  outDir,
  timeoutMs,
  screenshots,
  assertions,
  state,
) {
  const pickerTrigger = await openChatComposer(page, origin, timeoutMs);
  await pickerTrigger.click();

  const sidebar = page.locator('[data-model-picker-sidebar="true"]');
  await sidebar.waitFor({ state: "visible", timeout: timeoutMs });
  assertCondition(
    await sidebar.isVisible(),
    "Model picker provider sidebar ([data-model-picker-sidebar='true']) opens",
    assertions,
  );

  await captureShot(page, outDir, "08-model-picker-open.png", screenshots);

  if (state.dummyCreated) {
    const apiRailButton = sidebar
      .locator('[data-model-picker-provider^="api-"] button')
      .filter({ hasText: "API" })
      .first();
    const namedRailButton = sidebar
      .getByRole("button", { name: new RegExp(`^${DUMMY_PROVIDER_NAME}`) })
      .first();
    const targetButton = (await namedRailButton.count()) > 0 ? namedRailButton : apiRailButton;
    await targetButton.waitFor({ state: "visible", timeout: timeoutMs });

    assertCondition(
      await targetButton.getByText("API", { exact: true }).isVisible(),
      "Model picker sidebar API provider button shows 'API' badge",
      assertions,
    );
    const sidebarIconSrc = await targetButton.locator("img").first().getAttribute("src");
    assertCondition(
      typeof sidebarIconSrc === "string" && sidebarIconSrc.startsWith("data:image/svg+xml"),
      "Model picker sidebar API provider button renders uploaded custom SVG icon",
      assertions,
    );

    if (await targetButton.isEnabled()) {
      await targetButton.click();
      const pressed = await targetButton.getAttribute("aria-pressed");
      assertCondition(
        pressed === "true",
        "Clicking API provider in model picker sidebar selects it (aria-pressed='true')",
        assertions,
      );
      await captureShot(page, outDir, "09-model-picker-api-selected.png", screenshots);
      state.apiProviderSelectableInPicker = true;
    } else {
      state.apiProviderSelectableInPicker = false;
    }
  }

  // Exercise provider switching across enabled sidebar tabs (e.g. Favorites or another provider).
  const enabledRailButtons = sidebar.locator("button:not(:disabled)");
  const enabledCount = await enabledRailButtons.count();
  if (enabledCount >= 2) {
    const firstUnselected = sidebar.locator('button:not(:disabled)[aria-pressed="false"]').first();
    if ((await firstUnselected.count()) > 0) {
      await firstUnselected.click();
      const nowPressed = await firstUnselected.getAttribute("aria-pressed");
      assertCondition(
        nowPressed === "true",
        "Switching to another enabled provider tab in model picker sidebar updates selection",
        assertions,
      );
    }
  }

  await page.keyboard.press("Escape");
}

async function cleanupDummyApiProvider(page, origin, timeoutMs) {
  await page.goto(`${origin}/settings/providers`, {
    waitUntil: "domcontentloaded",
    timeout: timeoutMs,
  });
  await waitForProvidersPageReady(page, timeoutMs);

  const apiSection = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "API providers", exact: true }) });
  const dummyRow = apiSection
    .locator('[data-slot="settings-row"]')
    .filter({ hasText: DUMMY_PROVIDER_NAME });

  if ((await dummyRow.count()) === 0) {
    return { attempted: true, removed: true, note: "Dummy provider already absent." };
  }

  await scrollElementIntoView(dummyRow);
  await dummyRow.getByRole("button", { name: "Delete", exact: true }).click();

  const alertDialog = page.getByRole("alertdialog", { name: "Delete API provider?" });
  await alertDialog.waitFor({ state: "visible", timeout: timeoutMs });
  await alertDialog.getByRole("button", { name: "Delete", exact: true }).click();
  await dummyRow.waitFor({ state: "detached", timeout: timeoutMs });

  const remaining = await dummyRow.count();
  if (remaining !== 0) {
    throw new Error(`Expected 0 '${DUMMY_PROVIDER_NAME}' rows after delete, found ${remaining}.`);
  }
  return { attempted: true, removed: true };
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `Argument error: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    printUsage();
    process.exit(2);
  }

  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  if (!opts.outDir) {
    process.stderr.write("Argument error: --out-dir <dir> is required.\n");
    printUsage();
    process.exit(2);
  }
  if (Boolean(opts.logPath) === Boolean(opts.pairingUrl)) {
    process.stderr.write(
      "Argument error: pass exactly one of --log <path> or --url <pairingUrl>.\n",
    );
    printUsage();
    process.exit(2);
  }

  let pairingUrl;
  let pw;
  try {
    pairingUrl = opts.logPath ? extractPairingUrlFromLog(opts.logPath) : opts.pairingUrl;
    const parsedUrl = new URL(pairingUrl);
    if (!parsedUrl.pathname.startsWith("/pair") || !parsedUrl.hash.includes("token=")) {
      throw new Error("Pairing URL must point to /pair with a #token hash fragment.");
    }
    pw = loadPlaywright();
  } catch (error) {
    process.stderr.write(
      `Setup error: ${redactSecrets(error instanceof Error ? error.message : String(error))}\n`,
    );
    process.exit(2);
  }

  const outDir = path.resolve(opts.outDir);
  fs.mkdirSync(outDir, { recursive: true });

  const summary = {
    ok: false,
    origin: new URL(pairingUrl).origin,
    viewport: `${opts.viewport.width}x${opts.viewport.height}`,
    scenariosRequested: opts.scenarios,
    scenarios: {},
    screenshots: [],
    assertions: [],
    consoleErrors: [],
    pageErrors: [],
    cleanup: { attempted: false, removed: null },
    apiProviderSelectableInPicker: null,
  };

  const state = {
    dummyCreated: false,
    apiProviderSelectableInPicker: null,
  };

  let browser;
  try {
    browser = await pw.chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: opts.viewport });
    const page = await context.newPage();
    page.setDefaultTimeout(opts.timeoutMs);

    page.on("console", (message) => {
      if (message.type() === "error") {
        summary.consoleErrors.push(redactSecrets(message.text()));
      }
    });
    page.on("pageerror", (error) => {
      summary.pageErrors.push(
        redactSecrets(error instanceof Error ? error.message : String(error)),
      );
    });

    const origin = await pairBrowser(page, pairingUrl, opts.timeoutMs);
    summary.origin = origin;

    const runners = {
      providers: () =>
        runProvidersScenario(
          page,
          origin,
          outDir,
          opts.timeoutMs,
          summary.screenshots,
          summary.assertions,
        ),
      "api-provider-crud": () =>
        runApiProviderCrudScenario(
          page,
          origin,
          outDir,
          opts.timeoutMs,
          summary.screenshots,
          summary.assertions,
          state,
        ),
      usage: () =>
        runUsageScenario(
          page,
          origin,
          outDir,
          opts.timeoutMs,
          summary.screenshots,
          summary.assertions,
          state,
        ),
      "model-picker": () =>
        runModelPickerScenario(
          page,
          origin,
          outDir,
          opts.timeoutMs,
          summary.screenshots,
          summary.assertions,
          state,
        ),
    };

    try {
      for (const scenario of opts.scenarios) {
        try {
          await runners[scenario]();
          summary.scenarios[scenario] = { status: "passed" };
        } catch (error) {
          summary.scenarios[scenario] = {
            status: "failed",
            error: redactSecrets(error instanceof Error ? error.message : String(error)),
          };
        }
      }
    } finally {
      summary.apiProviderSelectableInPicker = state.apiProviderSelectableInPicker;
      if (state.dummyCreated && !opts.keepDummy) {
        try {
          summary.cleanup = await cleanupDummyApiProvider(page, origin, opts.timeoutMs);
        } catch (error) {
          summary.cleanup = {
            attempted: true,
            removed: false,
            error: redactSecrets(error instanceof Error ? error.message : String(error)),
          };
        }
      } else if (state.dummyCreated && opts.keepDummy) {
        summary.cleanup = { attempted: false, removed: false, note: "Retained via --keep-dummy." };
      }
    }
  } catch (error) {
    summary.fatalError = redactSecrets(error instanceof Error ? error.message : String(error));
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
  }

  const allScenariosPassed =
    opts.scenarios.every((name) => summary.scenarios[name]?.status === "passed") &&
    !summary.fatalError;
  const allAssertionsPassed = summary.assertions.every((a) => a.passed);
  const cleanupOk = !summary.cleanup.attempted || summary.cleanup.removed === true;
  const zeroRuntimeErrors = summary.consoleErrors.length === 0 && summary.pageErrors.length === 0;

  summary.ok = allScenariosPassed && allAssertionsPassed && cleanupOk && zeroRuntimeErrors;

  const summaryPath = path.join(outDir, "summary.json");
  fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  process.stdout.write(`${JSON.stringify({ ...summary, summaryPath }, null, 2)}\n`);
  process.exit(summary.ok ? 0 : 1);
}

await main();
