import { resolve } from "node:path";

import type { Page } from "@playwright/test";

import { expect, pickSession, sideRow, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

test.use({ seed: boardSeed });

type Mock = {
  centerSessions: Record<string, unknown>[];
  centerLoginUrl: string;
  centerLoginCodeResult: { ok: boolean; auth: string; error: string | null };
  loginCalls: { tool: string; name: string; code?: string; resume?: boolean }[];
  calls: { cmd: string; args: Record<string, unknown> }[];
  invoke: (cmd: string, raw: unknown) => unknown;
  centerAuth: (name: string, auth: string, loginError?: string | null) => void;
};

/** Run `fn(mock, arg)` in the page. `fn` is serialized: it must not capture anything. */
const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) =>
      new Function("m", "a", `return (${src})(m, a)`)(
        (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__,
        a,
      ),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

const CODE = "GeMgGyG13uhJ3IOUwmUsu9AnrSijIU8bNKSQrV46RSYdATxU#e62kJfVlI11dSfkwBwbnSOCrymD9OoiBr_FYy2NODus";

const sideAuth = (page: Page, name: string) => sideRow(page, name).getByTestId("side-auth");
const termAuth = (page: Page) => page.getByTestId("conversation-auth");
const dialog = (page: Page) => page.getByTestId("login-dialog");

test("the center reports login_required: key icon in the side menu, a button in the terminal header; nothing when ok", async ({ page }) => {
  await page.goto("/");
  await pickSession(page, "careery");
  await expect(sideAuth(page, "careery")).toHaveCount(0);
  await expect(termAuth(page)).toHaveCount(0);

  // the center's GET /events says "changed": the list is re-read and the badge appears without any click
  await withMock(page, (m) => m.centerAuth("careery", "login_required"));
  await expect(sideAuth(page, "careery")).toHaveAttribute("data-auth", "login_required");
  await expect(termAuth(page)).toHaveAttribute("data-auth", "login_required");
  await expect(termAuth(page)).toHaveText(/要再ログイン/);
  // other sessions are untouched
  await expect(sideAuth(page, "stroke-board")).toHaveCount(0);

  await withMock(page, (m) => m.centerAuth("careery", "keychain_locked", "Couldn't save your login"));
  await expect(termAuth(page)).toHaveAttribute("data-auth", "keychain_locked");
  await expect(termAuth(page)).toHaveText(/keychain ロック中/);

  await withMock(page, (m) => m.centerAuth("careery", "ok"));
  await expect(sideAuth(page, "careery")).toHaveCount(0);
  await expect(termAuth(page)).toHaveCount(0);
});

test("re-login: get the URL (session_login), paste the code (session_login_code), the dialog closes and the badge goes", async ({ page }) => {
  await page.goto("/");
  await pickSession(page, "careery");
  await withMock(page, (m) => m.centerAuth("careery", "login_required"));
  await termAuth(page).click();
  await expect(dialog(page)).toBeVisible();
  // no code field before the URL
  await expect(page.getByTestId("login-code")).toHaveCount(0);

  await page.getByTestId("login-start").click();
  await expect(page.getByTestId("login-url")).toHaveText(/https:\/\/claude\.com\/cai\/oauth\/authorize\?code=true&client_id=mock&state=mock-state/);
  await page.screenshot({ path: resolve(SHOT_DIR, "login.png") });

  await page.getByTestId("login-code").fill("bad code");
  await expect(page.getByTestId("login-send")).toBeDisabled();
  await page.getByTestId("login-code").fill(CODE);
  await page.getByTestId("login-send").click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await withMock(page, (m) => m.loginCalls)).toEqual([
    { tool: "session_login", name: "careery" },
    { tool: "session_login_code", name: "careery", code: CODE },
  ]);
  // the list is re-read after success: the badge is gone
  await expect(termAuth(page)).toHaveCount(0);
  await expect(sideAuth(page, "careery")).toHaveCount(0);
});

for (const [label, url] of [
  ["the short URL of claude 2.1.346", `https://claude.ai/oauth/authorize?${"a".repeat(43)}`],
  ["no URL, claude waits for a code", null],
] as const) {
  test(`re-login with ${label}: the code field shows`, async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await withMock(page, (m, u) => { m.centerLoginUrl = u; m.centerAuth("careery", "login_required"); }, url);
    await termAuth(page).click();
    await page.getByTestId("login-start").click();
    await expect(page.getByTestId("login-code")).toBeVisible();
    if (url) {
      await expect(page.getByTestId("login-url")).toHaveText(url);
      await expect(page.getByTestId("login-url-missing")).toHaveCount(0);
    } else {
      await expect(page.getByTestId("login-url")).toHaveCount(0);
      await expect(page.getByTestId("login-url-missing")).toContainText("再ログインの dialog に出る URL");
    }
    await page.getByTestId("login-code").fill(CODE);
    await page.getByTestId("login-send").click();
    await expect(dialog(page)).toHaveCount(0);
  });
}

test("re-login failures: Invalid code keeps the code step; a locked keychain says so and goes back to the start", async ({ page }) => {
  await page.goto("/");
  await pickSession(page, "careery");
  await withMock(page, (m) => m.centerAuth("careery", "login_required"));
  await termAuth(page).click();
  await page.getByTestId("login-start").click();
  await expect(page.getByTestId("login-code")).toBeVisible();

  await withMock(page, (m) => {
    m.centerLoginCodeResult = { ok: false, auth: "login_required", error: "Invalid code" };
  });
  await page.getByTestId("login-code").fill(CODE);
  await page.getByTestId("login-send").click();
  await expect(page.getByTestId("login-action-error")).toHaveText(/コードが受け付けられなかった/);
  await expect(page.getByTestId("login-code")).toBeVisible();

  await withMock(page, (m) => {
    m.centerLoginCodeResult = { ok: false, auth: "keychain_locked", error: "Couldn't save your login" };
  });
  await page.getByTestId("login-send").click();
  await expect(page.getByTestId("login-action-error")).toHaveText(/keychain を解錠/);
  await expect(page.getByTestId("login-keychain")).toBeVisible();
  await expect(page.getByTestId("login-code")).toHaveCount(0);
  await page.screenshot({ path: resolve(SHOT_DIR, "login-keychain.png") });
  // the badge now says the keychain is locked (the list was re-read after the failure)
  await expect(termAuth(page)).toHaveAttribute("data-auth", "keychain_locked");
});

test("restart from the dialog: rc_stop then rc_start with resume", async ({ page }) => {
  await page.goto("/");
  await pickSession(page, "careery");
  await withMock(page, (m) => m.centerAuth("careery", "login_required"));
  await termAuth(page).click();
  await page.getByTestId("login-restart").click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await withMock(page, (m) => m.loginCalls)).toEqual([
    { tool: "rc_stop", name: "careery" },
    { tool: "rc_start", name: "careery", resume: true },
  ]);
  await expect(termAuth(page)).toHaveCount(0);
});

test("the login URL opens in this Mac's browser (plugin:shell|open) and can be copied", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await pickSession(page, "careery");
  await withMock(page, (m) => m.centerAuth("careery", "login_required"));
  await termAuth(page).click();
  // no open / copy before the URL
  await expect(page.getByTestId("login-open")).toHaveCount(0);
  await page.getByTestId("login-start").click();
  const url = "https://claude.com/cai/oauth/authorize?code=true&client_id=mock&state=mock-state";
  await expect(page.getByTestId("login-url")).toHaveText(url);

  await page.getByTestId("login-open").click();
  await expect
    .poll(() => withMock(page, (m) => m.calls.filter((c) => c.cmd === "plugin:shell|open").map((c) => c.args)))
    .toEqual([{ path: url }]);
  // opening is local: the center is not asked for anything more than session_login
  expect(await withMock(page, (m) => m.loginCalls)).toEqual([{ tool: "session_login", name: "careery" }]);
  await expect(page.getByTestId("login-action-error")).toHaveCount(0);

  await page.getByTestId("login-copy").click();
  await expect(page.getByTestId("login-copy")).toHaveText(/コピー済/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  // the code step is still there (opening the URL does not change the flow)
  await expect(page.getByTestId("login-code")).toBeVisible();
});

test("opening the URL fails: an error with the copy hint, the dialog keeps working", async ({ page }) => {
  await page.goto("/");
  await pickSession(page, "careery");
  await withMock(page, (m) => m.centerAuth("careery", "login_required"));
  await termAuth(page).click();
  await page.getByTestId("login-start").click();
  await withMock(page, (m) => {
    const orig = m.invoke.bind(m);
    m.invoke = (cmd: string, raw: unknown) => {
      if (cmd === "plugin:shell|open") throw new Error("Not allowed to open url");
      return orig(cmd, raw);
    };
  });
  await page.getByTestId("login-open").click();
  await expect(page.getByTestId("login-action-error")).toHaveText(/ブラウザで開けない.*Not allowed to open url/);
  await expect(page.getByTestId("login-code")).toBeVisible();
});

// The URL comes from the center (another host): refused before it reaches the OS.
for (const [label, bad] of [
  ["userinfo", "https://user:pw@evil.example/x"],
  ["empty host", "https://"],
  ["newline inside", "https://claude.com/a\nb"],
  ["javascript:", "javascript:alert(1)"],
  ["file:", "file:///etc/passwd"],
  ["data:", "data:text/html,<b>x</b>"],
] as const) {
  test(`a bad login URL is not opened: ${label}`, async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await withMock(page, (m, u) => { m.centerLoginUrl = u; }, bad);
    await withMock(page, (m) => m.centerAuth("careery", "login_required"));
    await termAuth(page).click();
    await page.getByTestId("login-start").click();
    await page.getByTestId("login-open").click();
    await expect(page.getByTestId("login-action-error")).toHaveText(/ブラウザで開けない/);
    expect(await withMock(page, (m) => m.calls.filter((c) => c.cmd === "plugin:shell|open").length)).toBe(0);
  });
}

test("the URL is trimmed and normalized before it is opened (uppercase scheme)", async ({ page }) => {
  await page.goto("/");
  await pickSession(page, "careery");
  await withMock(page, (m) => { m.centerLoginUrl = "  HTTPS://claude.com/cai/oauth/authorize?code=true  "; });
  await withMock(page, (m) => m.centerAuth("careery", "login_required"));
  await termAuth(page).click();
  await page.getByTestId("login-start").click();
  await page.getByTestId("login-open").click();
  await expect
    .poll(() => withMock(page, (m) => m.calls.filter((c) => c.cmd === "plugin:shell|open").map((c) => c.args)))
    .toEqual([{ path: "https://claude.com/cai/oauth/authorize?code=true" }]);
});
