import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const here = fileURLToPath(new URL(".", import.meta.url));
const spectral = join(here, "../node_modules/.bin/spectral");
const userService = join(here, "openapi/user-service.yaml");

// Checks the user-service contract against a JSON Schema, with a Spectral rule written for this
// call. Spectral exits non-zero when the contract doesn't match, and `run` rejects with its report.
async function assertContractMatches(schema) {
  const dir = await mkdtemp(join(tmpdir(), "pixora-contract-"));
  try {
    const ruleset = join(dir, "ruleset.json");
    await writeFile(
      ruleset,
      JSON.stringify({
        rules: {
          contract: {
            severity: "error",
            given: "$",
            then: { function: "schema", functionOptions: { schema } },
          },
        },
      }),
    );
    await run(spectral, ["lint", "--ruleset", ruleset, userService]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// A JSON Schema that requires the value at this path to exist and to match `schema`.
const at = (path, schema) =>
  path.reduceRight(
    (inner, key) => ({
      type: "object",
      required: [key],
      properties: { [key]: inner },
    }),
    schema,
  );

test("shouldRequireBothFollowCountsOnUserProfile", async () => {
  const counts = ["followerCount", "followingCount"];
  const count = {
    type: "object",
    required: ["type", "minimum"],
    properties: { type: { const: "integer" }, minimum: { const: 0 } },
  };

  await assertContractMatches(
    at(["components", "schemas", "UserProfile"], {
      type: "object",
      required: ["required", "properties"],
      properties: {
        required: {
          type: "array",
          allOf: counts.map((name) => ({ contains: { const: name } })),
        },
        properties: {
          type: "object",
          required: counts,
          properties: Object.fromEntries(counts.map((name) => [name, count])),
        },
      },
    }),
  );
});

const followLists = [
  "/api/v1/users/{username}/followers",
  "/api/v1/users/{username}/following",
];

// A JSON Schema for an object that has all of these properties, each matching its own schema.
const object = (properties) => ({
  type: "object",
  required: Object.keys(properties),
  properties,
});

const requiredExactly = (...names) => ({
  type: "array",
  items: { enum: names },
  minItems: names.length,
  uniqueItems: true,
});

// The same expectation for the GET of both follow lists.
const onBothFollowLists = (operation) =>
  at(
    ["paths"],
    object(
      Object.fromEntries(
        followLists.map((path) => [path, object({ get: operation })]),
      ),
    ),
  );

test("shouldRequireItemsAndNotNextCursorOnAUserPage", async () => {
  await assertContractMatches(
    at(
      ["components", "schemas", "UserPage"],
      object({
        required: requiredExactly("items"),
        properties: object({
          items: object({ type: { const: "array" } }),
          nextCursor: object({ type: { const: "string" } }),
        }),
      }),
    ),
  );
});

test("shouldRequireOnlyIdAndUsernameOnAUserSummary", async () => {
  const fields = ["id", "username", "displayName", "photo"];

  await assertContractMatches(
    at(
      ["components", "schemas", "UserSummary"],
      object({
        required: requiredExactly("id", "username"),
        properties: {
          type: "object",
          required: fields,
          propertyNames: { enum: fields },
        },
      }),
    ),
  );
});

test("shouldPageBothFollowListsWithTheSharedParameters", async () => {
  const parameter = (name, schema) => ({
    contains: object({
      name: { const: name },
      in: { const: "query" },
      schema: object(schema),
    }),
  });

  await assertContractMatches(
    onBothFollowLists(
      object({
        parameters: {
          type: "array",
          allOf: [
            parameter("limit", {
              type: { const: "integer" },
              minimum: { const: 1 },
              maximum: { const: 100 },
              default: { const: 20 },
            }),
            parameter("cursor", { type: { const: "string" } }),
          ],
        },
        responses: object({ 400: {}, 404: {} }),
      }),
    ),
  );
  await assertContractMatches(
    at(["components", "parameters"], object({ Limit: {}, Cursor: {} })),
  );
});

test("shouldShowAnEmptyPageAndTheOrderOnBothFollowLists", async () => {
  await assertContractMatches(
    onBothFollowLists(
      object({
        description: { type: "string", pattern: "most recent follow first" },
        responses: object({
          200: at(
            ["content", "application/json", "examples", "empty", "value"],
            { const: { items: [] } },
          ),
        }),
      }),
    ),
  );
});

// ADR-0037: the gateway refuses the body, so the answer is the same on every operation.
test("shouldDescribeContentTooLargeAsTheGatewayAnswersIt", async () => {
  await assertContractMatches(
    at(
      ["components", "responses", "ContentTooLarge"],
      object({
        description: { type: "string", pattern: "32,768 bytes" },
        content: at(
          ["application/problem+json", "example"],
          object({
            type: { const: "about:blank" },
            status: { const: 413 },
            code: { const: "CONTENT_TOO_LARGE" },
          }),
        ),
      }),
    ),
  );
  // No headers at all, so no Retry-After: sending the same body again can't work.
  await assertContractMatches(
    at(["components", "responses", "ContentTooLarge"], {
      not: { required: ["headers"] },
    }),
  );
});

test("shouldCheckTheSizeBetweenTheCsrfTokenAndTheContentType", async () => {
  const description = {
    type: "string",
    pattern:
      "\\(`401`\\),\\s+the\\s+CSRF\\s+token\\s+\\(`403`\\),\\s+the\\s+size\\s+of\\s+the\\s+body\\s+\\(`413`\\),\\s+the\\s+content\\s+type",
  };

  await assertContractMatches(
    at(
      ["paths"],
      object({
        "/api/v1/me": object({ patch: object({ description }) }),
        "/api/v1/me/photo": object({ put: object({ description }) }),
      }),
    ),
  );
});
