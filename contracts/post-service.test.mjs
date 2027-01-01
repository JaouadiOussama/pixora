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
const onPostCreation = (operation) =>
  at(["paths", "/api/v1/posts", "post"], operation);
const onPostRead = (operation) =>
  at(["paths", "/api/v1/posts/{postId}", "get"], operation);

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

const onEveryWrite = [onTheUploadRequest, onPostCreation];

test("shouldDescribeContentTooLargeAsTheGatewayAnswersIt", async () => {
  for (const onTheWrite of onEveryWrite) {
    await assertContractMatches(
      onTheWrite(at(["responses", "413"], contentTooLarge)),
    );
  }
});

test("shouldCheckTheSizeBetweenTheCsrfTokenAndTheContentType", async () => {
  for (const onTheWrite of onEveryWrite) {
    await assertContractMatches(
      onTheWrite(object({ description: sizeCheckedBeforeContentType })),
    );
  }
});

const problem = "application/problem+json";
const problemType = (anchor) =>
  `https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#${anchor}`;
const retryAfter = object({
  "Retry-After": object({ required: { const: true } }),
});
const mentions = (...patterns) => ({
  type: "string",
  allOf: patterns.map((pattern) => ({ pattern })),
});
const onlyFields = (required) => ({
  required: requiredExactly(...required),
  properties: {
    type: "object",
    required,
    propertyNames: { enum: required },
  },
});

test("shouldRequireOneToTenDistinctUploadIdsToCreateAPost", async () => {
  const { properties, required } = onlyFields(["uploadIds"]);

  await assertContractMatches(
    onPostCreation(
      object({
        requestBody: object({
          required: { const: true },
          content: at(
            ["application/json", "schema"],
            object({
              required,
              additionalProperties: { const: false },
              properties: {
                ...properties,
                properties: {
                  uploadIds: object({
                    type: { const: "array" },
                    minItems: { const: 1 },
                    maxItems: { const: 10 },
                    uniqueItems: { const: true },
                    items: object({ format: { const: "uuid" } }),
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

test("shouldRequireAUuidIdempotencyKey", async () => {
  await assertContractMatches(
    onPostCreation(
      object({
        description: mentions("same\\s+key\\s+with\\s+every\\s+try"),
        parameters: {
          type: "array",
          contains: object({
            name: { const: "Idempotency-Key" },
            in: { const: "header" },
            required: { const: true },
            schema: object({ format: { const: "uuid" } }),
          }),
        },
      }),
    ),
  );
});

test("shouldAnswerACreatedPostWithItsLocation", async () => {
  await assertContractMatches(
    onPostCreation(
      at(
        ["responses", "201"],
        object({
          headers: object({
            Location: object({ required: { const: true } }),
          }),
          content: at(
            ["application/json", "schema", "required"],
            requiredExactly("id", "authorId", "createdAt", "photos"),
          ),
        }),
      ),
    ),
  );
});

test("shouldCarryOnlyTheAuthorIdAndOneToTenPhotosOnAPost", async () => {
  const uuid = object({ format: { const: "uuid" } });
  const side = object({ type: { const: "integer" }, minimum: { const: 1 } });
  const photoFields = onlyFields(["url", "smallUrl", "width", "height"]);
  const photo = object({
    ...photoFields,
    properties: {
      ...photoFields.properties,
      properties: { width: side, height: side },
    },
  });

  // Through the operation, so that a 200 pointing at another schema fails.
  await assertContractMatches(
    onPostRead(
      at(
        ["responses", "200"],
        jsonBody(
          object({
            required: requiredExactly("id", "authorId", "createdAt", "photos"),
            properties: {
              type: "object",
              required: ["id", "authorId", "createdAt", "photos"],
              propertyNames: {
                enum: ["id", "authorId", "createdAt", "photos"],
              },
              properties: {
                id: uuid,
                authorId: uuid,
                createdAt: object({ format: { const: "date-time" } }),
                photos: object({
                  minItems: { const: 1 },
                  maxItems: { const: 10 },
                  items: photo,
                }),
              },
            },
          }),
        ),
      ),
    ),
  );
});

// A client can't read the size of either file anywhere else (ADR-0039, section 4).
test("shouldSayHowBigBothPhotoFilesAre", async () => {
  await assertContractMatches(
    onPostRead(
      at(
        ["responses", "200", "content", "application/json", "schema"],
        at(
          ["properties", "photos", "items", "properties"],
          object({
            url: object({
              description: mentions("1080\\s+pixels\\s+wide", "2400"),
            }),
            smallUrl: object({
              description: mentions(
                "480\\s+pixels\\s+on\\s+the\\s+shorter",
                "1440\\s+on\\s+the\\s+longer",
                "larger\\s+than\\s+the\\s+large",
              ),
            }),
          }),
        ),
      ),
    ),
  );
});

test("shouldListEveryAnswerOfCreatingAndReadingAPost", async () => {
  const answers = (statuses) =>
    object({
      responses: {
        type: "object",
        required: statuses.split(" "),
        propertyNames: { enum: statuses.split(" ") },
      },
    });

  await assertContractMatches(
    onPostCreation(answers("201 400 401 403 404 409 413 415 422 429 500 503")),
  );
  await assertContractMatches(onPostRead(answers("200 401 404 429 500 503")));
});

test("shouldGiveThePostIdWhenTheKeyAlreadyMadeAPost", async () => {
  // The schema too: a generated client only has the fields it names.
  const withPostId = (status, code) =>
    at(
      [String(status), "content", problem],
      object({
        schema: at(
          ["properties", "postId"],
          object({ format: { const: "uuid" } }),
        ),
        example: object({
          status: { const: status },
          code: { const: code },
          postId: { type: "string" },
        }),
      }),
    );

  await assertContractMatches(
    onPostCreation(
      at(["responses"], {
        allOf: [
          withPostId(422, "IDEMPOTENCY_KEY_REUSED"),
          withPostId(404, "POST_NOT_FOUND"),
        ],
      }),
    ),
  );
});

test("shouldSayWhatStaysAfterATryWithoutAPost", async () => {
  await assertContractMatches(
    onPostCreation(
      object({
        description: mentions(
          "a\\s+try\\s+that\\s+ends\\s+without\\s+a\\s+post\\s+frees\\s+it",
          "`UPLOAD_EXPIRED`,\\s+nothing\\s+was\\s+processed,\\s+and\\s+the\\s+other\\s+uploads\\s+stay\\s+usable",
          "those\\s+not\\s+started\\s+yet\\s+stay\\s+usable",
        ),
      }),
    ),
  );
});

test("shouldSayWhenToRetryWhileAnotherShareRuns", async () => {
  await assertContractMatches(
    onPostCreation(
      at(
        ["responses", "409"],
        object({
          headers: retryAfter,
          content: at(
            [problem, "example"],
            object({
              type: { const: problemType("share-in-progress") },
              code: { const: "SHARE_IN_PROGRESS" },
            }),
          ),
        }),
      ),
    ),
  );
});

test("shouldNameEveryRefusedPhotoByItsPlace", async () => {
  const codes = [
    "PHOTO_UNSUPPORTED",
    "UPLOAD_FILE_TOO_LARGE",
    "UPLOAD_FILE_MISSING",
    "UPLOAD_NOT_FOUND",
    "UPLOAD_EXPIRED",
  ];

  await assertContractMatches(
    onPostCreation(
      at(
        ["responses", "400"],
        object({
          description: mentions(...codes),
          content: at(
            [problem, "examples", "refusedPhotos", "value"],
            object({
              code: { const: "VALIDATION_FAILED" },
              errors: {
                type: "array",
                minItems: 2,
                items: object({
                  field: { type: "string", pattern: "^uploadIds\\[[0-9]\\]$" },
                  code: { enum: codes },
                }),
              },
            }),
          ),
        }),
      ),
    ),
  );
});

test("shouldAnswerAnUnreadableBodyOrKeyWithBadRequest", async () => {
  const badRequest = object({
    value: {
      ...object({ code: { const: "BAD_REQUEST" } }),
      not: { required: ["errors"] },
    },
  });

  await assertContractMatches(
    onPostCreation(
      at(
        ["responses", "400", "content", problem, "examples"],
        object({ notAnObject: badRequest, noKey: badRequest }),
      ),
    ),
  );
});

test("shouldLimitProcessingTimeWithRetryAfter", async () => {
  await assertContractMatches(
    onPostCreation(
      at(
        ["responses", "429"],
        object({
          description: mentions("10\\s+minutes"),
          headers: retryAfter,
          content: at([problem, "example", "code"], { const: "RATE_LIMITED" }),
        }),
      ),
    ),
  );
});

test("shouldSendRetryAfterOnUnavailableOnlyWhenRetryingHelps", async () => {
  await assertContractMatches(
    onPostCreation(
      at(
        ["responses", "503"],
        object({
          description: mentions("60\\s+seconds", "without\\s+`Retry-After`"),
          headers: object({
            "Retry-After": {
              type: "object",
              properties: { required: { const: false } },
            },
          }),
        }),
      ),
    ),
  );
});

test("shouldAnswerAnUnknownOrMalformedPostIdWithPostNotFound", async () => {
  await assertContractMatches(
    onPostRead(
      object({
        parameters: {
          type: "array",
          contains: object({
            name: { const: "postId" },
            // No format: a value that isn't a UUID is a 404, not a 400.
            schema: { type: "object", not: { required: ["format"] } },
          }),
        },
        responses: at(
          ["404"],
          object({
            description: mentions("isn't\\s+a\\s+UUID"),
            content: at([problem, "example"], {
              ...object({
                type: { const: "about:blank" },
                code: { const: "POST_NOT_FOUND" },
              }),
              not: { required: ["postId"] },
            }),
          }),
        ),
      }),
    ),
  );
});
