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
