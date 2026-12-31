import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const here = fileURLToPath(new URL(".", import.meta.url));
const spectral = join(here, "../node_modules/.bin/spectral");
const ruleset = join(here, ".spectral.yaml");
const userService = join(here, "openapi/user-service.yaml");
const postService = join(here, "openapi/post-service.yaml");

// Lints a file with the hub's ruleset and returns every result. Spectral exits non-zero when it
// finds an error, and prints a summary next to the results, so they are read from a file.
async function lintFile(file) {
  const dir = await mkdtemp(join(tmpdir(), "pixora-results-"));
  try {
    const output = join(dir, "results.json");
    const args = [
      "lint",
      "--ruleset",
      ruleset,
      "--format",
      "json",
      "--output",
      output,
      file,
    ];
    await run(spectral, args).catch((error) => {
      if (error.code !== 1) throw error;
    });
    return JSON.parse(await readFile(output, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function lint(spec) {
  const dir = await mkdtemp(join(tmpdir(), "pixora-contract-"));
  try {
    const file = join(dir, "spec.json");
    await writeFile(file, JSON.stringify(spec));
    return await lintFile(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const problem = {
  type: "object",
  required: ["title", "status", "code"],
  properties: {
    title: { type: "string" },
    status: { type: "integer" },
    code: { type: "string" },
  },
};

const problemResponse = {
  description: "Not signed in.",
  content: {
    "application/problem+json": {
      schema: problem,
      example: { title: "Unauthorized", status: 401, code: "UNAUTHENTICATED" },
    },
  },
};

// The smallest contract that passes the whole ruleset; each test breaks one thing in a copy.
function validSpec() {
  return structuredClone({
    openapi: "3.1.0",
    info: {
      title: "Test API",
      version: "1.0.0",
      description: "A fixture.",
      contact: { name: "Pixora" },
    },
    servers: [{ url: "https://pixora.example" }],
    tags: [{ name: "Users", description: "Users." }],
    paths: {
      "/api/v1/me": {
        get: {
          operationId: "getCurrentUser",
          summary: "Get the current user",
          description: "Returns the signed-in user.",
          tags: ["Users"],
          responses: {
            200: {
              description: "The signed-in user.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["id"],
                    properties: { id: { type: "string" } },
                  },
                  example: { id: "0192f5e4-7c3a-7d2e-9b1a-3f4c5d6e7f80" },
                },
              },
            },
            401: problemResponse,
          },
        },
      },
    },
  });
}

const codes = (results) => results.map((r) => r.code);

async function assertRejected(spec, rule) {
  const results = await lint(spec);
  const hit = results.find((r) => r.code === rule);
  assert.ok(hit, `expected ${rule}, got ${JSON.stringify(codes(results))}`);
  assert.equal(hit.severity, 0, `${rule} must be an error`);
}

test("accepts the fixture contract", async () => {
  assert.deepEqual(await lint(validSpec()), []);
});

test("accepts the user-service contract without errors or warnings", async () => {
  assert.deepEqual(await lintFile(userService), []);
});

test("accepts the post-service contract without errors or warnings", async () => {
  assert.deepEqual(await lintFile(postService), []);
});

test("rejects a path outside /api/v1/", async () => {
  const spec = validSpec();
  spec.paths["/v1/me"] = spec.paths["/api/v1/me"];
  delete spec.paths["/api/v1/me"];
  await assertRejected(spec, "pixora-path-api-v1");
});

test("rejects a property that is not camelCase", async () => {
  const spec = validSpec();
  const schema =
    spec.paths["/api/v1/me"].get.responses[200].content["application/json"]
      .schema;
  schema.properties.user_name = { type: "string" };
  await assertRejected(spec, "pixora-property-camel-case");
});

test("rejects an operation without an operationId", async () => {
  const spec = validSpec();
  delete spec.paths["/api/v1/me"].get.operationId;
  await assertRejected(spec, "operation-operationId");
});

test("rejects an error response that is not problem+json", async () => {
  const spec = validSpec();
  const content = spec.paths["/api/v1/me"].get.responses[401].content;
  content["application/json"] = content["application/problem+json"];
  delete content["application/problem+json"];
  await assertRejected(spec, "pixora-error-problem-json");
});

// OpenAPI 3.1 also allows the range keys 4XX and 5XX and `default` for error responses.
for (const key of ["4XX", "5XX", "default"]) {
  test(`rejects a ${key} response that is not problem+json`, async () => {
    const spec = validSpec();
    const responses = spec.paths["/api/v1/me"].get.responses;
    responses[key] = {
      description: "Failure.",
      content: {
        "application/json": {
          schema: { type: "object" },
          example: {},
        },
      },
    };
    await assertRejected(spec, "pixora-error-problem-json");
  });

  test(`rejects a ${key} problem schema without code`, async () => {
    const spec = validSpec();
    const responses = spec.paths["/api/v1/me"].get.responses;
    responses[key] = structuredClone(responses[401]);
    delete responses[key].content["application/problem+json"].schema.properties
      .code;
    await assertRejected(spec, "pixora-problem-code");
  });
}

test("rejects an error response without a body", async () => {
  const spec = validSpec();
  delete spec.paths["/api/v1/me"].get.responses[401].content;
  await assertRejected(spec, "pixora-error-problem-json");
});

test("rejects a problem schema without code", async () => {
  const spec = validSpec();
  const schema =
    spec.paths["/api/v1/me"].get.responses[401].content[
      "application/problem+json"
    ].schema;
  delete schema.properties.code;
  await assertRejected(spec, "pixora-problem-code");
});

test("rejects a problem schema where code is optional", async () => {
  const spec = validSpec();
  const schema =
    spec.paths["/api/v1/me"].get.responses[401].content[
      "application/problem+json"
    ].schema;
  schema.required = schema.required.filter((name) => name !== "code");
  await assertRejected(spec, "pixora-problem-code");
});

test("rejects a response without an example", async () => {
  const spec = validSpec();
  delete spec.paths["/api/v1/me"].get.responses[200].content["application/json"]
    .example;
  await assertRejected(spec, "pixora-response-example");
});

test("rejects an operation without a summary", async () => {
  const spec = validSpec();
  delete spec.paths["/api/v1/me"].get.summary;
  await assertRejected(spec, "pixora-operation-summary");
});

test("rejects a request body without a 413", async () => {
  const spec = validSpec();
  spec.paths["/api/v1/me"].patch = {
    ...structuredClone(spec.paths["/api/v1/me"].get),
    operationId: "updateCurrentUser",
    requestBody: {
      content: {
        "application/json": { schema: { type: "object" }, example: {} },
      },
    },
  };
  await assertRejected(spec, "pixora-request-body-413");
});
