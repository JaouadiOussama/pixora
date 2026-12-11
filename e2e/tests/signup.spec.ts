import {
  expect,
  logIn,
  openSignUpPage,
  signUp,
  submitSignUp,
  test,
} from "../support/fixtures";
import { findUsers } from "../support/users";

const messages = {
  usernameLength: "The username must be between 3 and 30 characters long.",
  usernameCharacters:
    "The username can only contain letters, digits, dots and underscores.",
  usernameTaken: "This username is already taken.",
  emailUsed: "This email is already used.",
  emailInvalid: "Enter a valid email address, like name@example.com.",
  passwordLength: "The password must have at least 8 characters.",
  passwordMismatch: "The two passwords don't match.",
};

test("shouldSignUpAndLandOnTheStartPageSignedInWithoutLoggingIn", async ({
  page,
  visitor,
}) => {
  await signUp(page, visitor);

  await expect(page).toHaveURL("/");
  await expect(page.getByRole("banner")).toContainText(visitor.username);
  await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
});

test("shouldShowTheUsernameAndEmailSignedUpWithAndNoProfileStep", async ({
  page,
  visitor,
}) => {
  await signUp(page, visitor);
  await expect(page.getByText(/create your profile/i)).toHaveCount(0);

  await page.getByRole("link", { name: "My account" }).click();

  const account = page.getByRole("main");
  await expect(
    account.getByRole("heading", { name: "My account" }),
  ).toBeVisible();
  await expect(
    account.getByText(visitor.username, { exact: true }),
  ).toBeVisible();
  await expect(account.getByText(visitor.email, { exact: true })).toBeVisible();
  await expect(page.getByText(/create your profile/i)).toHaveCount(0);
});

for (const { name, username, message } of [
  { name: "TooShort", username: "ab", message: messages.usernameLength },
  {
    name: "TooLong",
    username: `e2e.${"a".repeat(27)}`,
    message: messages.usernameLength,
  },
  {
    name: "WithAForbiddenCharacter",
    username: "e2e-with-a-dash",
    message: messages.usernameCharacters,
  },
]) {
  test(`shouldRefuseAUsername${name}AndNameTheRule`, async ({
    page,
    visitor,
  }) => {
    await openSignUpPage(page);
    await submitSignUp(page, { ...visitor, username });

    await expect(page.getByText(message)).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveValue(visitor.email);
    expect(await findUsers({ email: visitor.email })).toEqual([]);
    expect(await findUsers({ username })).toEqual([]);
  });
}

for (const { name, spelling } of [
  { name: "AsItIs", spelling: (username: string) => username },
  { name: "WithDifferentCapitals", spelling: (u: string) => u.toUpperCase() },
]) {
  test(`shouldRefuseAUsernameThatIsTaken${name}AndKeepWhatWasTyped`, async ({
    page,
    user,
    visitor,
  }) => {
    await openSignUpPage(page);
    const typed = { ...visitor, username: spelling(user.username) };
    await submitSignUp(page, typed);

    await expect(page.getByText(messages.usernameTaken)).toBeVisible();
    await expect(page.getByLabel("Username")).toHaveValue(typed.username);
    await expect(page.getByLabel("Email")).toHaveValue(visitor.email);
    await expect(
      page.getByRole("textbox", { name: "Password", exact: true }),
    ).toHaveValue("");
    await expect(
      page.getByRole("textbox", { name: "Confirm password" }),
    ).toHaveValue("");
    expect(await findUsers({ username: user.username })).toHaveLength(1);
    expect(await findUsers({ email: visitor.email })).toEqual([]);
  });
}

test("shouldRefuseAnEmailThatIsUsedWithDifferentCapitalsAndPointToLogIn", async ({
  page,
  user,
  visitor,
}) => {
  await openSignUpPage(page);
  await submitSignUp(page, { ...visitor, email: user.email.toUpperCase() });

  await expect(page.getByText(messages.emailUsed)).toBeVisible();
  // The footer's "Already have an account? Log in" is always there: the way out is the help under the email.
  await expect(
    page.locator("#email-used-help").getByRole("link", { name: "Log in" }),
  ).toBeVisible();
  expect(await findUsers({ email: user.email })).toHaveLength(1);
  expect(await findUsers({ username: visitor.username })).toEqual([]);
});

for (const email of ["sara@", "sara.example.com"]) {
  test(`shouldRefuseTheEmail_${email}_AsNotValid`, async ({
    page,
    visitor,
  }) => {
    await openSignUpPage(page);
    await submitSignUp(page, { ...visitor, email });

    await expect(page.getByText(messages.emailInvalid)).toBeVisible();
    expect(await findUsers({ username: visitor.username })).toEqual([]);
  });
}

test("shouldRefuseAPasswordOfSevenCharactersAndNameTheRule", async ({
  page,
  visitor,
}) => {
  await openSignUpPage(page);
  await submitSignUp(page, { ...visitor, password: "x7Kq2Zp" });

  await expect(page.getByText(messages.passwordLength)).toBeVisible();
  expect(await findUsers({ username: visitor.username })).toEqual([]);
});

test("shouldRefuseTwoPasswordsThatDoNotMatchAndNameTheRule", async ({
  page,
  visitor,
}) => {
  await openSignUpPage(page);
  await submitSignUp(page, {
    ...visitor,
    confirmation: `${visitor.password}-other`,
  });

  await expect(page.getByText(messages.passwordMismatch)).toBeVisible();
  expect(await findUsers({ username: visitor.username })).toEqual([]);
});

test("shouldLogInWithTheNewUsernameAndWithTheEmailAfterSigningUp", async ({
  browser,
  baseURL,
  page,
  visitor,
}) => {
  await signUp(page, visitor);
  const accountId = (await findUsers({ username: visitor.username }))[0].id;

  // "Log out" arrives with its own story: a new browser context has no session, as after logging out.
  for (const login of [visitor.username, visitor.email]) {
    const context = await browser.newContext({ baseURL });
    const loggedOutPage = await context.newPage();
    await logIn(loggedOutPage, login, visitor.password);

    await expect(loggedOutPage.getByRole("banner")).toContainText(
      visitor.username,
    );
    const me = await loggedOutPage.request.get("/api/v1/me");
    expect((await me.json()).id).toBe(accountId);
    await context.close();
  }
});
