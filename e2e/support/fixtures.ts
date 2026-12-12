import { expect, test as base, type Page } from "@playwright/test";
import {
  createUser,
  deleteUser,
  deleteUsersOf,
  newCredentials,
  type Credentials,
  type TestUser,
} from "./users";

interface Fixtures {
  /** A registered user made for this test and removed after it. */
  user: TestUser;
  /** Credentials for someone who signs up in this test; any account made with them is removed after it. */
  visitor: Credentials;
}

export const test = base.extend<Fixtures>({
  user: async ({}, use) => {
    const user = await createUser();
    await use(user);
    await deleteUser(user);
  },
  visitor: async ({}, use) => {
    const visitor = newCredentials();
    await use(visitor);
    await deleteUsersOf(visitor);
  },
});

export { expect };

/** Opens Pixora signed out and follows "Log in" to Keycloak's login page. */
export async function openLoginPage(page: Page): Promise<void> {
  await page.goto("/welcome");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
}

/** Fills in the login form and submits it. */
export async function submitLogin(
  page: Page,
  login: string,
  password: string,
): Promise<void> {
  await page.getByLabel("Username or email").fill(login);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
}

/** The whole login journey for a user who is signed out. */
export async function logIn(
  page: Page,
  login: string,
  password: string,
): Promise<void> {
  await openLoginPage(page);
  await submitLogin(page, login, password);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Welcome, ",
  );
}

/** Opens Pixora signed out and follows "Sign up" to Keycloak's registration form. */
export async function openSignUpPage(page: Page): Promise<void> {
  await page.goto("/welcome");
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(
    page.getByRole("textbox", { name: "Confirm password" }),
  ).toBeVisible();
}

export interface SignUpForm {
  username: string;
  email: string;
  password: string;
  /** What goes in the second password field; the password itself when left out. */
  confirmation?: string;
}

/** Fills in the registration form and submits it. */
export async function submitSignUp(
  page: Page,
  form: SignUpForm,
): Promise<void> {
  await page.getByLabel("Username").fill(form.username);
  await page.getByLabel("Email").fill(form.email);
  await page
    .getByRole("textbox", { name: "Password", exact: true })
    .fill(form.password);
  await page
    .getByRole("textbox", { name: "Confirm password" })
    .fill(form.confirmation ?? form.password);
  await page.getByRole("button", { name: "Sign up" }).click();
}

/** The whole sign-up journey for a visitor with a free username and email. */
export async function signUp(page: Page, form: SignUpForm): Promise<void> {
  await openSignUpPage(page);
  await submitSignUp(page, form);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Welcome, ",
  );
}

/** Chooses "Log out" in the header and waits for the signed-out start page. */
export async function logOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL("/welcome");
  await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
}
