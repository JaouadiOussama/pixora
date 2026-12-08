import { expect, test as base, type Page } from "@playwright/test";
import { createUser, deleteUser, type TestUser } from "./users";

interface Fixtures {
  /** A registered user made for this test and removed after it. */
  user: TestUser;
}

export const test = base.extend<Fixtures>({
  user: async ({}, use) => {
    const user = await createUser();
    await use(user);
    await deleteUser(user);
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
    `Welcome, `,
  );
}
