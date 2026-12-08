import { randomUUID } from "node:crypto";

const keycloak = process.env.KEYCLOAK_URL ?? "http://keycloak.localhost:8180";

export interface TestUser {
  username: string;
  email: string;
  password: string;
}

async function admin(path: string, init: RequestInit = {}): Promise<Response> {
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

/** Creates a verified user whose name, email and password exist for one test only. */
export async function createUser(): Promise<TestUser> {
  const id = randomUUID().replaceAll("-", "").slice(0, 12);
  const user: TestUser = {
    username: `e2e.${id}`,
    email: `e2e.${id}@example.com`,
    password: randomUUID(),
  };
  const response = await admin("/users", {
    method: "POST",
    body: JSON.stringify({
      username: user.username,
      email: user.email,
      enabled: true,
      emailVerified: true,
      credentials: [
        { type: "password", value: user.password, temporary: false },
      ],
    }),
  });
  if (response.status !== 201) {
    throw new Error(`Creating ${user.username} failed: ${response.status}`);
  }
  return user;
}

export async function deleteUser(user: TestUser): Promise<void> {
  const found = await admin(
    `/users?username=${encodeURIComponent(user.username)}&exact=true`,
  );
  const [match] = (await found.json()) as { id: string }[];
  if (match) {
    await admin(`/users/${match.id}`, { method: "DELETE" });
  }
}
