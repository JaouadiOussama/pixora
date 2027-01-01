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

const onUsersByIds = (operation) =>
  at(["paths"], object({ "/api/v1/users": object({ get: operation }) }));

test("shouldRequireOneToFiftyUuidsSeparatedByCommas", async () => {
  await assertContractMatches(
    onUsersByIds(
      object({
        parameters: {
          type: "array",
          contains: object({
            name: { const: "ids" },
            in: { const: "query" },
            required: { const: true },
            style: { const: "form" },
            explode: { const: false },
            schema: object({
              type: { const: "array" },
              minItems: { const: 1 },
              maxItems: { const: 50 },
              items: object({ format: { const: "uuid" } }),
            }),
          }),
        },
      }),
    ),
  );
});

test("shouldAnswerItemsOfUserSummaryWithoutACursor", async () => {
  // Spectral resolves each `$ref` before the check, so these are the fields of UserSummary.
  const userSummary = object({
    required: requiredExactly("id", "username"),
    properties: object({ id: {}, username: {}, displayName: {}, photo: {} }),
  });

  await assertContractMatches(
    onUsersByIds(
      object({
        responses: object({
          200: at(
            ["content", "application/json", "schema"],
            object({
              required: requiredExactly("items"),
              properties: {
                type: "object",
                required: ["items"],
                propertyNames: { const: "items" },
                properties: {
                  items: object({
                    maxItems: { const: 50 },
                    items: userSummary,
                  }),
                },
              },
            }),
          ),
        }),
      }),
    ),
  );
});

test("shouldSayHowUnknownRepeatedAndOrderedIdsAreAnswered", async () => {
  const says = (pattern) => ({ type: "string", pattern });

  await assertContractMatches(
    onUsersByIds(
      object({
        description: {
          allOf: [
            says("left\\s+out"),
            says("comes\\s+back\\s+once"),
            says("order\\s+isn't\\s+promised"),
          ],
        },
        responses: object({
          200: at(
            ["content", "application/json", "examples", "nobody", "value"],
            { const: { items: [] } },
          ),
        }),
      }),
    ),
  );
});

test("shouldAnswerBadRequestWithoutFieldErrorsForBadIds", async () => {
  const badRequest = object({
    value: {
      ...object({ status: { const: 400 }, code: { const: "BAD_REQUEST" } }),
      not: { required: ["errors"] },
    },
  });

  await assertContractMatches(
    onUsersByIds(
      object({
        responses: object({
          400: at(["content", "application/problem+json", "examples"], {
            ...object({
              missing: badRequest,
              tooMany: badRequest,
              notAUuid: badRequest,
            }),
            additionalProperties: badRequest,
          }),
        }),
      }),
    ),
  );
});
