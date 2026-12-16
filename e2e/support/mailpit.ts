import { expect } from "@playwright/test";

const mailpit = process.env.MAILPIT_URL ?? "http://localhost:8025";

export interface Email {
  from: { name: string; address: string };
  subject: string;
  text: string;
}

async function get<T>(path: string): Promise<T> {
  const response = await fetch(`${mailpit}${path}`);
  if (!response.ok) {
    throw new Error(`Mailpit ${path} failed: ${response.status}`);
  }
  return response.json() as Promise<T>;
}

/** The emails Mailpit holds for one address, newest first. Every test has an address of its own. */
export async function emailsTo(address: string): Promise<Email[]> {
  const found = await get<{ messages: { ID: string }[] }>(
    `/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`,
  );
  return Promise.all(
    found.messages.map(async ({ ID }) => {
      const message = await get<{
        From: { Name: string; Address: string };
        Subject: string;
        Text: string;
      }>(`/api/v1/message/${ID}`);
      return {
        from: { name: message.From.Name, address: message.From.Address },
        subject: message.Subject,
        text: message.Text,
      };
    }),
  );
}

/** Waits for the one email sent to this address, and fails if there are more. */
export async function waitForEmailTo(address: string): Promise<Email> {
  await expect
    .poll(async () => (await emailsTo(address)).length, {
      message: `emails to ${address}`,
    })
    .toBeGreaterThan(0);
  const emails = await emailsTo(address);
  expect(emails).toHaveLength(1);
  return emails[0];
}

/** The reset link in the email's plain-text part. */
export function resetLinkIn(email: Email): string {
  const link = email.text.match(/https?:\/\/\S+/)?.[0];
  if (!link) {
    throw new Error(`No link in the email "${email.subject}"`);
  }
  return link;
}
