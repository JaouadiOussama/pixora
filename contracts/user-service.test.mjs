import { test } from "node:test";
import {
  assertFileMatches,
  at,
  contentTooLarge,
  object,
  requiredExactly,
  sizeCheckedBeforeContentType,
} from "./contract-assert.mjs";
import { fileURLToPath } from "node:url";

const userService = fileURLToPath(
  new URL("openapi/user-service.yaml", import.meta.url),
);
const assertContractMatches = (schema) =>
  assertFileMatches(userService, schema);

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

test("shouldDescribeContentTooLargeAsTheGatewayAnswersIt", async () => {
  await assertContractMatches(
    at(["components", "responses", "ContentTooLarge"], contentTooLarge),
  );
});

test("shouldCheckTheSizeBetweenTheCsrfTokenAndTheContentType", async () => {
  const description = sizeCheckedBeforeContentType;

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
