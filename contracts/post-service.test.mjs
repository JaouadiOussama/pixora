import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertFileMatches,
  at,
  contentTooLarge,
  object,
  requiredExactly,
  sizeCheckedBeforeContentType,
} from "./contract-assert.mjs";

const postService = fileURLToPath(
  new URL("openapi/post-service.yaml", import.meta.url),
);
const assertContractMatches = (schema) =>
  assertFileMatches(postService, schema);

const onTheUploadRequest = (operation) =>
  at(["paths", "/api/v1/posts/uploads", "post"], operation);

const jsonBody = (schema) =>
  at(["content", "application/json", "schema"], schema);

test("shouldRequireOnlyContentTypeAndSizeOnAPhotoUploadRequest", async () => {
  const fields = ["contentType", "size"];

  await assertContractMatches(
    onTheUploadRequest(
      object({
        requestBody: object({
          required: { const: true },
          content: at(
            ["application/json", "schema"],
            object({
              required: requiredExactly(...fields),
              additionalProperties: { const: false },
              properties: {
                type: "object",
                required: fields,
                propertyNames: { enum: fields },
              },
            }),
          ),
        }),
      }),
    ),
  );
});

test("shouldAnswerAnUploadWithItsIdAndAPresignedUrlValidFor5Minutes", async () => {
  await assertContractMatches(
    onTheUploadRequest(
      object({
        description: { type: "string", pattern: "within\\s+\\*\\*5 minutes" },
        responses: at(
          ["200"],
          jsonBody(
            object({
              required: requiredExactly("uploadId", "url"),
              properties: object({
                uploadId: object({ format: { const: "uuid" } }),
                url: object({ format: { const: "uri" } }),
              }),
            }),
          ),
        ),
      }),
    ),
  );
});

// A real presigned URL names the headers it signs (media.md section 4).
test("shouldShowTheSignedContentTypeAndLengthInTheExampleUrl", async () => {
  await assertContractMatches(
    onTheUploadRequest(
      at(
        ["responses", "200", "content", "application/json", "example", "url"],
        {
          type: "string",
          pattern:
            "[?&]X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost&",
        },
      ),
    ),
  );
});

test("shouldRefuseAWrongTypeAndAFileOver10MbWithTheProfilePhotoCodes", async () => {
  const refusal = (field, code) =>
    object({
      value: object({
        code: { const: "VALIDATION_FAILED" },
        errors: {
          type: "array",
          items: object({ field: { const: field }, code: { const: code } }),
          minItems: 1,
        },
      }),
    });

  await assertContractMatches(
    onTheUploadRequest(
      at(
        ["responses", "400", "content", "application/problem+json", "examples"],
        object({
          unsupportedType: refusal("contentType", "UNSUPPORTED_TYPE"),
          tooLarge: refusal("size", "TOO_LARGE"),
        }),
      ),
    ),
  );
});

test("shouldLimitUploadsTo150InAnyHourWithRetryAfter", async () => {
  await assertContractMatches(
    onTheUploadRequest(
      object({
        description: {
          type: "string",
          pattern: "\\*\\*150\\s+uploads\\s+in\\s+any\\s+hour\\*\\*",
        },
        responses: at(
          ["429"],
          object({
            headers: object({
              "Retry-After": object({ required: { const: true } }),
            }),
            content: at(
              ["application/problem+json", "example"],
              object({
                status: { const: 429 },
                code: { const: "RATE_LIMITED" },
              }),
            ),
          }),
        ),
      }),
    ),
  );
});

test("shouldListEveryAnswerOfAnUploadRequest", async () => {
  const statuses = "200 400 401 403 413 415 429 500 503".split(" ");

  await assertContractMatches(
    onTheUploadRequest(
      object({
        responses: {
          type: "object",
          required: statuses,
          propertyNames: { enum: statuses },
        },
      }),
    ),
  );
});

test("shouldDescribeContentTooLargeAsTheGatewayAnswersIt", async () => {
  await assertContractMatches(
    onTheUploadRequest(at(["responses", "413"], contentTooLarge)),
  );
});

test("shouldCheckTheSizeBetweenTheCsrfTokenAndTheContentType", async () => {
  await assertContractMatches(
    onTheUploadRequest(object({ description: sizeCheckedBeforeContentType })),
  );
});
