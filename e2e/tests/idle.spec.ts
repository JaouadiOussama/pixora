import { expect, logIn, test } from "../support/fixtures";

// Needs a gateway started with a short SESSION_IDLE_TIMEOUT (e2e/README.md): this test is the
// `idle` project, run after the `journeys` project.
const idleTimeoutSeconds = Number(
  process.env.SESSION_IDLE_TIMEOUT_SECONDS ?? 10,
);

test("shouldAskToLogInAgainAfterTheIdleTimeout", async ({ page, user }) => {
  await logIn(page, user.username, user.password);

  // The idle limit counts server time from the last request, and every reload is a request. So the
  // retry interval is longer than the limit: the first attempt may still find the session, the next
  // one comes after the session has been idle for longer than the limit.
  await expect(async () => {
    await page.reload();
    await expect(page.getByLabel("Password", { exact: true })).toBeVisible({
      timeout: 1000,
    });
  }).toPass({
    intervals: [(idleTimeoutSeconds + 2) * 1000],
    timeout: (idleTimeoutSeconds + 10) * 1000,
  });

  await expect(page.getByRole("heading", { name: /^Welcome, / })).toHaveCount(
    0,
  );
});
