import {
  expect,
  logIn,
  openForgotPasswordForm,
  openLoginPage,
  openResetLink,
  requestReset,
  submitLogin,
  submitNewPassword,
  test,
} from "../support/fixtures";
import { resetLinkIn, waitForEmailTo } from "../support/mailpit";
import { admin, changeRealm } from "../support/users";

// These tests shorten a realm limit for their own run, so they run one at a time, after the journeys.
test.describe.configure({ mode: "serial" });

test.describe("a reset link that outlives its lifespan", () => {
  const lifespanSeconds = 5;
  let restoreRealm: () => Promise<void>;
  test.beforeAll(async () => {
    restoreRealm = await changeRealm({ resetLinkLifespan: lifespanSeconds });
  });
  test.afterAll(async () => {
    await restoreRealm();
  });

  test("shouldSayTheLinkHasExpiredWhenItIsOpenedAfterItsLifespan", async ({
    browser,
    page,
    user,
  }) => {
    await openForgotPasswordForm(page);
    await requestReset(page, user.username);
    const link = resetLinkIn(await waitForEmailTo(user.email));
    // The link is a token with its expiry in `exp`; wait on the clock, not on a fixed delay.
    const token = new URL(link).searchParams.get("key")!;
    const { exp } = JSON.parse(
      Buffer.from(token.split(".")[1], "base64url").toString(),
    ) as { exp: number };
    await expect
      .poll(() => Date.now() / 1000, {
        message: "the link's expiry",
        timeout: 2 * lifespanSeconds * 1000,
      })
      .toBeGreaterThan(exp + 1);

    const fresh = await browser.newPage();
    await fresh.goto(link);

    await expect(fresh.getByText("This link has expired.")).toBeVisible();
    await fresh.getByRole("link", { name: "Ask for a new link" }).click();
    await expect(fresh.getByLabel("Username or email")).toBeVisible();
    await fresh.close();
    await openLoginPage(page);
    await submitLogin(page, user.username, user.password);
    await expect(page.getByRole("banner")).toContainText(user.username);
  });
});

test.describe("a reset ends the user's other sessions", () => {
  // The access token is the 5 minutes the story sets; here it is 10 seconds, so the second browser's
  // next call reaches Keycloak within the test's time.
  const accessTokenSeconds = 10;
  // The wait for the other browser's next call, and Playwright's default 30 s for the rest of the test.
  const waitMs = 4 * accessTokenSeconds * 1000;
  let restoreRealm: () => Promise<void>;
  test.beforeAll(async () => {
    restoreRealm = await changeRealm({
      accessTokenLifespan: accessTokenSeconds,
    });
  });
  test.afterAll(async () => {
    await restoreRealm();
  });

  // Threat model R10 (PIXO-103): login-update-password.ftl is a copy of Keycloak's page whose hidden
  // logout-sessions=on ends the other sessions. If a Keycloak upgrade drops it, this test fails.
  test("shouldEndTheOtherBrowsersSessionAndKeepTheResettingOneSignedIn_R10", async ({
    browser,
    page,
    user,
  }) => {
    test.setTimeout(30_000 + waitMs);
    const other = await browser.newPage();
    await logIn(other, user.username, user.password);

    await openResetLink(page, user);
    await submitNewPassword(page, `${user.password}-new`);
    await expect(page.getByRole("banner")).toContainText(user.username);

    // Keycloak ended the other browser's session: only the new one is left.
    const sessions = await admin(`/users/${user.id}/sessions`);
    expect(await sessions.json()).toHaveLength(1);
    // Its next call needs a new access token, which Keycloak refuses.
    await expect(async () => {
      await other.reload();
      await expect(other.getByLabel("Password", { exact: true })).toBeVisible({
        timeout: 1_000,
      });
    }).toPass({ timeout: waitMs });
    await expect(other.getByText(user.username)).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole("banner")).toContainText(user.username);
    await other.close();
  });
});
