import { test } from "node:test";
import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import {
  appJwt,
  buildBody,
  marker,
  parseArgs,
  submit,
  UsageError,
} from "./pixora-review.mjs";

const args = [
  "submit",
  "--repo",
  "pixora-user-service",
  "--pr",
  "42",
  "--role",
  "code-reviewer",
  "--verdict",
  "approve",
  "--body-file",
  "review.md",
];

test("parses a complete submit command", () => {
  assert.deepEqual(parseArgs(args), {
    dryRun: false,
    repo: "pixora-user-service",
    pr: 42,
    role: "code-reviewer",
    verdict: "approve",
    bodyFile: "review.md",
  });
});

test("rejects unknown roles, verdicts, PR numbers and missing options", () => {
  const withValue = (flag, value) =>
    args.map((a, i) => (args[i - 1] === flag ? value : a));
  assert.throws(() => parseArgs(withValue("--role", "owner")), UsageError);
  assert.throws(() => parseArgs(withValue("--verdict", "merge")), UsageError);
  assert.throws(() => parseArgs(withValue("--pr", "0")), UsageError);
  assert.throws(() => parseArgs(withValue("--repo", "../x")), UsageError);
  assert.throws(() => parseArgs(args.slice(0, -2)), /Missing --body-file/);
  assert.throws(() => parseArgs(["approve"]), UsageError);
});

test("the body starts with the role marker the gate reads", () => {
  const body = buildBody({
    role: "dba",
    verdict: "request-changes",
    text: "\n**[blocking]** x\n",
    mode: "app",
  });
  assert.equal(body.split("\n")[0], marker("dba", "request-changes"));
  assert.match(body, /### Database review: Changes requested/);
  assert.doesNotMatch(body, /Pilot/);
});

test("comment verdicts say which commit they cover", () => {
  const body = buildBody({
    role: "security",
    verdict: "approve",
    text: "ok",
    mode: "comment",
  });
  assert.match(body, /for the commit named below only/);
});

test("an empty body is refused", () => {
  assert.throws(
    () =>
      buildBody({ role: "dba", verdict: "approve", text: "  \n", mode: "app" }),
    UsageError,
  );
});

test("the App JWT is RS256, backdated 60 s and valid 9 minutes", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwt = appJwt(
    123,
    privateKey.export({ type: "pkcs1", format: "pem" }),
    1_000_000,
  );
  const [header, payload, signature] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url")), {
    alg: "RS256",
    typ: "JWT",
  });
  assert.deepEqual(JSON.parse(Buffer.from(payload, "base64url")), {
    iat: 999_940,
    exp: 1_000_540,
    iss: "123",
  });
  assert.ok(
    createVerify("RSA-SHA256")
      .update(`${header}.${payload}`)
      .verify(publicKey, Buffer.from(signature, "base64url")),
  );
});

function fakeGitHub(routes) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const path = url.replace("https://api.github.com", "");
    calls.push({
      method: init.method,
      path,
      auth: init.headers.Authorization,
      body: init.body && JSON.parse(init.body),
    });
    const handler = routes[`${init.method} ${path}`];
    if (!handler) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(handler), { status: 200 });
  };
  return { calls, fetchImpl };
}

test("app mode reviews the head commit with a repo-scoped installation token", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs1", format: "pem" });
  const { calls, fetchImpl } = fakeGitHub({
    "GET /repos/JaouadiOussama/pixora-user-service/installation": { id: 7 },
    "POST /app/installations/7/access_tokens": { token: "inst-token" },
    "GET /repos/JaouadiOussama/pixora-user-service/pulls/42": {
      state: "open",
      head: { sha: "abc1234def" },
    },
    "POST /repos/JaouadiOussama/pixora-user-service/pulls/42/reviews": {
      html_url: "https://example/review",
    },
  });
  const files = { "review.md": "Looks right.", "key.pem": pem };
  await submit(parseArgs(args), {
    env: { PIXORA_REVIEW_APP_ID: "123", PIXORA_REVIEW_KEY_FILE: "key.pem" },
    fetchImpl,
    readFile: (f) => files[f],
    log: () => {},
  });
  assert.deepEqual(calls[1].body, {
    repositories: ["pixora-user-service"],
    permissions: { pull_requests: "write", contents: "read" },
  });
  const review = calls[3];
  assert.equal(review.auth, "Bearer inst-token");
  assert.equal(review.body.commit_id, "abc1234def");
  assert.equal(review.body.event, "APPROVE");
  assert.ok(review.body.body.startsWith(marker("code-reviewer", "approve")));
});

test("app mode without App settings is a usage error", async () => {
  await assert.rejects(
    submit(parseArgs(args), { env: {}, readFile: () => "ok", log: () => {} }),
    UsageError,
  );
});

test("comment mode posts a comment, never a review", async () => {
  const { calls, fetchImpl } = fakeGitHub({
    "GET /repos/JaouadiOussama/pixora-web/pulls/3": {
      state: "open",
      head: { sha: "fff0000" },
    },
    "POST /repos/JaouadiOussama/pixora-web/issues/3/comments": {
      html_url: "https://example/comment",
    },
  });
  const webArgs = parseArgs([
    "submit",
    "--repo",
    "pixora-web",
    "--pr",
    "3",
    "--role",
    "security",
    "--verdict",
    "approve",
    "--body-file",
    "r.md",
  ]);
  await submit(webArgs, {
    env: { PIXORA_REVIEW_MODE: "comment" },
    fetchImpl,
    readFile: () => "ok",
    ghToken: () => "user-token",
    log: () => {},
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].auth, "Bearer user-token");
  assert.match(calls[1].body.body, /Reviewed commit fff0000/);
});

test("a closed PR is not reviewed", async () => {
  const { fetchImpl } = fakeGitHub({
    "GET /repos/JaouadiOussama/pixora-web/pulls/3": {
      state: "closed",
      head: { sha: "x" },
    },
  });
  const webArgs = parseArgs([
    "submit",
    "--repo",
    "pixora-web",
    "--pr",
    "3",
    "--role",
    "dba",
    "--verdict",
    "approve",
    "--body-file",
    "r.md",
  ]);
  await assert.rejects(
    submit(webArgs, {
      env: { PIXORA_REVIEW_MODE: "comment" },
      fetchImpl,
      readFile: () => "ok",
      ghToken: () => "t",
      log: () => {},
    }),
    /is closed/,
  );
});
