import {
  expect,
  logIn,
  openLoginPage,
  submitLogin,
  test,
} from "../support/fixtures";

const invalidCredentials = "Invalid username or password.";

test("shouldSignInWithUsernameAndPassword", async ({ page, user }) => {
  await logIn(page, user.username, user.password);

  await expect(page).toHaveURL("/");
  await expect(page.getByRole("banner")).toContainText(user.username);
});

test("shouldSignInWithEmailAndPassword", async ({ page, user }) => {
  await logIn(page, user.email, user.password);

  await expect(page).toHaveURL("/");
  await expect(page.getByRole("banner")).toContainText(user.username);
});

test("shouldSignInWhenTheUsernameHasDifferentCapitals", async ({
  page,
  user,
}) => {
  await logIn(page, user.username.toUpperCase(), user.password);

  await expect(page.getByRole("banner")).toContainText(user.username);
});

test("shouldStaySignedOutAndEmptyThePasswordWhenThePasswordIsWrong", async ({
  page,
  user,
}) => {
  await openLoginPage(page);
  await submitLogin(page, user.username, `${user.password}-wrong`);

  await expect(page.getByText(invalidCredentials)).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toHaveCount(
    0,
  );
});

test("shouldShowTheSameMessageWhenTheAccountDoesNotExist", async ({
  page,
  user,
}) => {
  await openLoginPage(page);
  await submitLogin(page, `nobody.${user.username}`, user.password);

  await expect(page.getByText(invalidCredentials)).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
});

test("shouldSendASignedOutVisitorToTheLoginPageWithoutPrivateContent", async ({
  page,
}) => {
  await page.goto("/");

  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toHaveCount(
    0,
  );
});

test("shouldStaySignedInAfterAReload", async ({ page, user }) => {
  await logIn(page, user.username, user.password);

  await page.reload();

  await expect(page.getByRole("banner")).toContainText(user.username);
  await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
});

test("shouldBeSignedInInASecondTabOfTheSameBrowser", async ({ page, user }) => {
  await logIn(page, user.username, user.password);

  const secondTab = await page.context().newPage();
  await secondTab.goto("/");

  await expect(secondTab.getByRole("banner")).toContainText(user.username);
  await expect(secondTab.getByLabel("Password", { exact: true })).toHaveCount(
    0,
  );
});
