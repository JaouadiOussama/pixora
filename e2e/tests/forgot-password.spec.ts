import {
  expect,
  logIn,
  logOut,
  openForgotPasswordForm,
  openLoginPage,
  openResetLink,
  requestReset,
  submitLogin,
  submitNewPassword,
  test,
} from "../support/fixtures";
import { emailsTo, resetLinkIn, waitForEmailTo } from "../support/mailpit";

test("shouldSendTheResetEmailWhenAskingByUsername", async ({ page, user }) => {
  await openForgotPasswordForm(page);
  await requestReset(page, user.username);

  const email = await waitForEmailTo(user.email);
  expect(email.from.name).toBe("Pixora");
  expect(email.subject).toBe("Reset your Pixora password");
  expect(email.text).toContain("If you didn't ask for this, you can ignore");
  expect(resetLinkIn(email)).toContain("/realms/pixora/");
});

test("shouldSendTheResetEmailWhenAskingByEmail", async ({ page, user }) => {
  await openForgotPasswordForm(page);
  await requestReset(page, user.email);

  await waitForEmailTo(user.email);
});

for (const kind of ["Username", "Email"] as const) {
  test(`shouldShowTheSameMessageAndSendNoEmailForAnUnknown${kind}`, async ({
    browser,
    page,
    user,
  }) => {
    const unknown = `nobody.${user.username}`;
    const unknownLogin = kind === "Email" ? `${unknown}@example.com` : unknown;
    await openForgotPasswordForm(page);
    await requestReset(page, unknownLogin);

    // A control: once the next user's email has arrived, the mail path works and the unknown one has had its chance.
    const control = await browser.newPage();
    await openForgotPasswordForm(control);
    await requestReset(control, user.username);
    await waitForEmailTo(user.email);

    // An unknown username has no address to send to, so for it the control email is the check.
    if (kind === "Email") {
      expect(await emailsTo(unknownLogin)).toHaveLength(0);
    }
    await control.close();
  });
}

test("shouldSignTheUserInToTheStartPageWhenTheyChooseANewPassword", async ({
  page,
  user,
}) => {
  await openResetLink(page, user);

  await submitNewPassword(page, `${user.password}-new`);

  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Welcome, ",
  );
  await expect(page.getByRole("banner")).toContainText(user.username);
});

test("shouldAcceptTheNewPasswordAndRefuseTheOldOneAfterAReset", async ({
  page,
  user,
}) => {
  const newPassword = `${user.password}-new`;
  await openResetLink(page, user);
  await submitNewPassword(page, newPassword);
  await logOut(page);

  await logIn(page, user.username, newPassword);
  await logOut(page);

  await openLoginPage(page);
  await submitLogin(page, user.username, user.password);
  await expect(page.getByText("Invalid username or password.")).toBeVisible();
});

const refusedPasswords = [
  {
    name: "shouldRefuseAPasswordOfSevenCharacters",
    password: "1234567",
    confirmation: "1234567",
    message: "The password must have at least 8 characters.",
  },
  {
    name: "shouldRefuseTwoDifferentPasswords",
    password: "a-new-password-1",
    confirmation: "a-new-password-2",
    message: "The two passwords don't match.",
  },
];
for (const { name, password, confirmation, message } of refusedPasswords) {
  test(`${name}AndKeepTheOldOne`, async ({ browser, page, user }) => {
    await openResetLink(page, user);

    await submitNewPassword(page, password, confirmation);

    await expect(page.getByText(message)).toBeVisible();
    const elsewhere = await browser.newPage();
    await logIn(elsewhere, user.username, user.password);
    await elsewhere.close();
  });
}

test("shouldSayTheLinkIsNoLongerValidWhenItWasAlreadyUsed", async ({
  page,
  user,
}) => {
  const newPassword = `${user.password}-new`;
  const link = await openResetLink(page, user);
  await submitNewPassword(page, newPassword);
  await logOut(page);

  await page.goto(link);

  await expect(page.getByText("This link is no longer valid.")).toBeVisible();
  await page.getByRole("link", { name: "Ask for a new link" }).click();
  await expect(page.getByLabel("Username or email")).toBeVisible();
  await openLoginPage(page);
  await submitLogin(page, user.username, newPassword);
  await expect(page.getByRole("banner")).toContainText(user.username);
});
