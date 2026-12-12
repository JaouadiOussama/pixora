import {
  expect,
  logIn,
  logOut,
  openLoginPage,
  openSignUpPage,
  submitLogin,
  test,
} from "../support/fixtures";

test("shouldShowTheSignedOutStartPageWithLogInAndSignUpAfterLogOut", async ({
  page,
  user,
}) => {
  await logIn(page, user.username, user.password);

  await logOut(page);

  await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign up" })).toBeVisible();
  await expect(page.getByText(user.username)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Log out" })).toHaveCount(0);
});

test("shouldShowNoPrivateContentAndAskToLogInWhenGoingBackAfterLogOut", async ({
  page,
  user,
}) => {
  await logIn(page, user.username, user.password);
  await logOut(page);

  await page.goBack();

  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toHaveCount(
    0,
  );
  await expect(page.getByText(user.username)).toHaveCount(0);
});

test("shouldAskToLogInWhenReloadingAPageThatNeedsAnAccountAfterLogOut", async ({
  page,
  user,
}) => {
  await logIn(page, user.username, user.password);
  await page.getByRole("link", { name: "My account" }).click();
  await expect(page.getByRole("main")).toContainText(user.email);
  await logOut(page);

  await page.goto("/account");

  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(page.getByText(user.email)).toHaveCount(0);
});

test("shouldAskForThePasswordAgainWhenLoggingInAfterLogOut", async ({
  page,
  user,
}) => {
  await logIn(page, user.username, user.password);
  await logOut(page);

  await page.getByRole("button", { name: "Log in" }).click();

  // Keycloak's own session ended too: the form is shown and nobody is signed in until it is filled in.
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toHaveCount(
    0,
  );
  await submitLogin(page, user.username, user.password);
  await expect(page.getByRole("banner")).toContainText(user.username);
});

test("shouldAskToLogInWhenReloadingTheOtherTabAfterLoggingOutInOne", async ({
  page,
  user,
}) => {
  await logIn(page, user.username, user.password);
  const otherTab = await page.context().newPage();
  await otherTab.goto("/");
  await expect(otherTab.getByRole("banner")).toContainText(user.username);

  await logOut(page);
  await otherTab.reload();

  await expect(otherTab.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(otherTab.getByText(user.username)).toHaveCount(0);
  await expect(otherTab.getByText(user.email)).toHaveCount(0);
});

// The app shows "My account" from the user it already holds and sends no request, so the other tab
// still shows the email after logout (PIXO-98). Remove `fixme` when that bug is fixed.
test.fixme("shouldAskToLogInWhenOpeningMyAccountInTheOtherTabAfterLoggingOutInOne", async ({
  page,
  user,
}) => {
  await logIn(page, user.username, user.password);
  const otherTab = await page.context().newPage();
  await otherTab.goto("/");
  await expect(otherTab.getByRole("banner")).toContainText(user.username);

  await logOut(page);
  await otherTab.getByRole("link", { name: "My account" }).click();

  await expect(otherTab.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(otherTab.getByText(user.email)).toHaveCount(0);
});

test("shouldNotShowLogOutToASignedOutVisitor", async ({ page }) => {
  const logOutButton = page.getByRole("button", { name: "Log out" });

  await page.goto("/welcome");
  await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
  await expect(logOutButton).toHaveCount(0);

  await openLoginPage(page);
  await expect(logOutButton).toHaveCount(0);

  await openSignUpPage(page);
  await expect(logOutButton).toHaveCount(0);
});
