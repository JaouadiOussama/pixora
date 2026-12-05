#!/usr/bin/env node
// pixora-review: submit a review agent's verdict on a Pixora pull request.
//
// The review is a real GitHub review from the `pixora-review` GitHub App, attached to the PR's
// current head commit, with the reviewer's role as a marker on the first line of the body
// (docs/merge-gate.md section 3). No dependencies: Node's own crypto signs the App's JWT.
//
// Comment mode (PIXORA_REVIEW_MODE=comment): until the App is installed, the verdict is posted as a
// PR comment with the user's GitHub CLI token, naming the reviewed commit; the merge gate
// (tools/pixora-merge) reads it like a review, for that commit only.

import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const ROLES = [
  "code-reviewer",
  "security",
  "dba",
  "architect",
  "tech-lead",
];
export const VERDICTS = {
  approve: "APPROVE",
  "request-changes": "REQUEST_CHANGES",
  comment: "COMMENT",
};
const API = process.env.GITHUB_API_URL ?? "https://api.github.com";
const DEFAULT_OWNER = "JaouadiOussama";

const USAGE = `Usage:
  pixora-review submit --repo <repo> --pr <number> --role <${ROLES.join("|")}>
                       --verdict <${Object.keys(VERDICTS).join("|")}> --body-file <file> [--dry-run]

Environment:
  PIXORA_REVIEW_APP_ID       the App's ID
  PIXORA_REVIEW_KEY_FILE     path to the App's private key (.pem)
  PIXORA_REVIEW_OWNER        repository owner (default ${DEFAULT_OWNER})
  PIXORA_REVIEW_MODE         "app" (default) or "comment" (pilot: post a PR comment, never an approval)`;

export class UsageError extends Error {}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command !== "submit")
    throw new UsageError(
      command ? `Unknown command: ${command}` : "Missing command",
    );
  const opts = { dryRun: false };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--dry-run") {
      opts.dryRun = true;
      continue;
    }
    const key = {
      "--repo": "repo",
      "--pr": "pr",
      "--role": "role",
      "--verdict": "verdict",
      "--body-file": "bodyFile",
    }[flag];
    if (!key) throw new UsageError(`Unknown option: ${flag}`);
    const value = rest[++i];
    if (value === undefined || value.startsWith("--"))
      throw new UsageError(`Missing value for ${flag}`);
    opts[key] = value;
  }
  for (const key of ["repo", "pr", "role", "verdict", "bodyFile"]) {
    if (!opts[key])
      throw new UsageError(
        `Missing --${key === "bodyFile" ? "body-file" : key}`,
      );
  }
  if (!/^[A-Za-z0-9._-]+$/.test(opts.repo))
    throw new UsageError(`Invalid repo name: ${opts.repo}`);
  if (!/^[1-9][0-9]*$/.test(opts.pr))
    throw new UsageError(`Invalid PR number: ${opts.pr}`);
  if (!ROLES.includes(opts.role))
    throw new UsageError(`Invalid role: ${opts.role}`);
  if (!(opts.verdict in VERDICTS))
    throw new UsageError(`Invalid verdict: ${opts.verdict}`);
  opts.pr = Number(opts.pr);
  return opts;
}

/** The first line the merge gate reads: which role gave which verdict. */
export function marker(role, verdict) {
  return `<!-- pixora-review role=${role} verdict=${verdict} -->`;
}

export function buildBody({ role, verdict, text, mode }) {
  const trimmed = text.trim();
  if (!trimmed)
    throw new UsageError(
      "The review body is empty: write the findings (or why it is approved)",
    );
  const title = {
    "code-reviewer": "Code review",
    security: "Security review",
    dba: "Database review",
    architect: "Architecture review",
    "tech-lead": "CI review (Tech Lead)",
  }[role];
  const label = {
    approve: "Approved",
    "request-changes": "Changes requested",
    comment: "Comments",
  }[verdict];
  const lines = [marker(role, verdict), `### ${title}: ${label}`];
  if (mode === "comment") {
    lines.push(
      "",
      "_Posted as a comment because the `pixora-review` App is not installed yet. The merge gate reads this verdict for the commit named below only._",
    );
  }
  lines.push("", trimmed);
  return lines.join("\n");
}

const b64url = (input) => Buffer.from(input).toString("base64url");

/** A GitHub App JWT (RS256), valid 9 minutes, backdated 60 s for clock drift (GitHub docs). */
export function appJwt(
  appId,
  privateKeyPem,
  nowSeconds = Math.floor(Date.now() / 1000),
) {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      iat: nowSeconds - 60,
      exp: nowSeconds + 540,
      iss: String(appId),
    }),
  );
  const signature = createSign("RSA-SHA256")
    .update(`${header}.${payload}`)
    .sign(privateKeyPem)
    .toString("base64url");
  return `${header}.${payload}.${signature}`;
}

export async function github(fetchImpl, method, path, token, body) {
  const response = await fetchImpl(`${API}${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "pixora-review",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(
      `GitHub ${method} ${path} failed: ${response.status} ${text.slice(0, 300)}`,
    );
  return text ? JSON.parse(text) : null;
}

/** An installation token limited to one repository and to what a reviewer needs. */
export async function installationToken(
  fetchImpl,
  { owner, repo, appId, privateKeyPem },
) {
  const jwt = appJwt(appId, privateKeyPem);
  const installation = await github(
    fetchImpl,
    "GET",
    `/repos/${owner}/${repo}/installation`,
    jwt,
  );
  const token = await github(
    fetchImpl,
    "POST",
    `/app/installations/${installation.id}/access_tokens`,
    jwt,
    {
      repositories: [repo],
      permissions: { pull_requests: "write", contents: "read" },
    },
  );
  return token.token;
}

export async function submit(
  opts,
  {
    env = process.env,
    fetchImpl = fetch,
    readFile = readFileSync,
    ghToken = defaultGhToken,
    log = console.log,
  } = {},
) {
  const owner = env.PIXORA_REVIEW_OWNER ?? DEFAULT_OWNER;
  const mode = env.PIXORA_REVIEW_MODE ?? "app";
  if (!["app", "comment"].includes(mode))
    throw new UsageError(`Invalid PIXORA_REVIEW_MODE: ${mode}`);
  const body = buildBody({
    role: opts.role,
    verdict: opts.verdict,
    text: readFile(opts.bodyFile, "utf8"),
    mode,
  });

  let token;
  if (mode === "app") {
    if (!env.PIXORA_REVIEW_APP_ID || !env.PIXORA_REVIEW_KEY_FILE) {
      throw new UsageError(
        "Set PIXORA_REVIEW_APP_ID and PIXORA_REVIEW_KEY_FILE (or PIXORA_REVIEW_MODE=comment during the pilot)",
      );
    }
    if (opts.dryRun) token = "dry-run";
    else
      token = await installationToken(fetchImpl, {
        owner,
        repo: opts.repo,
        appId: env.PIXORA_REVIEW_APP_ID,
        privateKeyPem: readFile(env.PIXORA_REVIEW_KEY_FILE, "utf8"),
      });
  } else {
    token = opts.dryRun ? "dry-run" : ghToken();
  }

  const prPath = `/repos/${owner}/${opts.repo}/pulls/${opts.pr}`;
  if (opts.dryRun) {
    log(
      JSON.stringify(
        { mode, path: prPath, event: VERDICTS[opts.verdict], body },
        null,
        2,
      ),
    );
    return null;
  }
  const pr = await github(fetchImpl, "GET", prPath, token);
  if (pr.state !== "open")
    throw new Error(`PR #${opts.pr} in ${opts.repo} is ${pr.state}, not open`);

  if (mode === "app") {
    const review = await github(fetchImpl, "POST", `${prPath}/reviews`, token, {
      commit_id: pr.head.sha,
      event: VERDICTS[opts.verdict],
      body,
    });
    log(
      `Review submitted (${opts.verdict}, ${opts.role}) on ${pr.head.sha.slice(0, 7)}: ${review.html_url}`,
    );
    return review;
  }
  const comment = await github(
    fetchImpl,
    "POST",
    `/repos/${owner}/${opts.repo}/issues/${opts.pr}/comments`,
    token,
    {
      body: `${body}\n\n<sub>Reviewed commit ${pr.head.sha}</sub>`,
    },
  );
  log(
    `Pilot comment posted (${opts.verdict}, ${opts.role}) on ${pr.head.sha.slice(0, 7)}: ${comment.html_url}`,
  );
  return comment;
}

function defaultGhToken() {
  return execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
}

async function main() {
  try {
    await submit(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`pixora-review: ${error.message}`);
    if (error instanceof UsageError) console.error(`\n${USAGE}`);
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
