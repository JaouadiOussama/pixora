import { randomUUID } from "node:crypto";

const keycloak = process.env.KEYCLOAK_URL ?? "http://keycloak.localhost:8180";

/** Calls Keycloak's admin API for realm `pixora` as the admin account. */
export async function admin(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const adminPassword = process.env.KEYCLOAK_ADMIN_PASSWORD;
  if (!adminPassword) {
    throw new Error("Set KEYCLOAK_ADMIN_PASSWORD (the value in compose/.env)");
  }
  const login = await fetch(
    `${keycloak}/realms/master/protocol/openid-connect/token`,
    {
      method: "POST",
      body: new URLSearchParams({
        client_id: "admin-cli",
        grant_type: "password",
        username: process.env.KEYCLOAK_ADMIN_USER ?? "admin",
        password: adminPassword,
      }),
    },
  );
  if (!login.ok) {
    throw new Error(`Keycloak admin login failed: ${login.status}`);
  }
  const { access_token } = (await login.json()) as { access_token: string };
  return fetch(`${keycloak}/admin/realms/pixora${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${access_token}`,
      "Content-Type": "application/json",
    },
  });
}

export interface Credentials {
  username: string;
  email: string;
  password: string;
}

export interface TestUser extends Credentials {
  id: string;
}

/** A name, an email and a password that no other test uses. Nothing is created yet. */
export function newCredentials(): Credentials {
  const id = randomUUID().replaceAll("-", "").slice(0, 12);
  return {
    username: `e2e.${id}`,
    email: `e2e.${id}@example.com`,
    password: randomUUID(),
  };
}

/** Creates a verified user whose name, email and password exist for one test only. */
export async function createUser(): Promise<TestUser> {
  const credentials = newCredentials();
  const response = await admin("/users", {
    method: "POST",
    body: JSON.stringify({
      username: credentials.username,
      email: credentials.email,
      enabled: true,
      emailVerified: true,
      credentials: [
        { type: "password", value: credentials.password, temporary: false },
      ],
    }),
  });
  if (response.status !== 201) {
    throw new Error(
      `Creating ${credentials.username} failed: ${response.status}`,
    );
  }
  // Keycloak answers 201 with the new user's URL in Location: .../users/<id>
  return {
    ...credentials,
    id: response.headers.get("Location")!.split("/").pop()!,
  };
}

/** The accounts with exactly this username or this email (Keycloak keeps both in lower case). */
export async function findUsers(
  query: { username: string } | { email: string },
): Promise<{ id: string; username: string; email: string }[]> {
  const [field, value] = Object.entries(query)[0];
  const response = await admin(
    `/users?${field}=${encodeURIComponent(value.toLowerCase())}&exact=true`,
  );
  if (!response.ok) {
    throw new Error(`Looking for ${field} ${value} failed: ${response.status}`);
  }
  return response.json();
}

/** Removes the accounts a test signed up, whichever of its names they ended up with. */
export async function deleteUsersOf(credentials: Credentials): Promise<void> {
  const found = [
    ...(await findUsers({ username: credentials.username })),
    ...(await findUsers({ email: credentials.email })),
  ];
  for (const id of new Set(found.map((user) => user.id))) {
    const response = await admin(`/users/${id}`, { method: "DELETE" });
    if (response.status !== 204) {
      throw new Error(`Deleting ${id} failed: ${response.status}`);
    }
  }
}

export async function deleteUser(user: TestUser): Promise<void> {
  const response = await admin(`/users/${user.id}`, { method: "DELETE" });
  if (response.status !== 204) {
    throw new Error(`Deleting ${user.username} failed: ${response.status}`);
  }
}
