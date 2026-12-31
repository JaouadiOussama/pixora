// Helpers for the tests that read a contract.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const here = fileURLToPath(new URL(".", import.meta.url));
const spectral = join(here, "../node_modules/.bin/spectral");

// Checks a contract against a JSON Schema, with a Spectral rule written for this call. Spectral
// exits non-zero when the contract doesn't match, and `run` rejects with its report.
export async function assertFileMatches(contract, schema) {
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
    await run(spectral, ["lint", "--ruleset", ruleset, contract]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// A JSON Schema that requires the value at this path to exist and to match `schema`.
export const at = (path, schema) =>
  path.reduceRight(
    (inner, key) => ({
      type: "object",
      required: [key],
      properties: { [key]: inner },
    }),
    schema,
  );

// A JSON Schema for an object that has all of these properties, each matching its own schema.
export const object = (properties) => ({
  type: "object",
  required: Object.keys(properties),
  properties,
});

export const requiredExactly = (...names) => ({
  type: "array",
  items: { enum: names },
  minItems: names.length,
  uniqueItems: true,
});

// ADR-0037: the gateway refuses the body, so the answer is the same on every operation. No headers
// at all, so no Retry-After: sending the same body again can't work.
export const contentTooLarge = {
  ...object({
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
  not: { required: ["headers"] },
};

// The description of a write says in which order the request is checked.
export const sizeCheckedBeforeContentType = {
  type: "string",
  pattern:
    "\\(`401`\\),\\s+the\\s+CSRF\\s+token\\s+\\(`403`\\),\\s+the\\s+size\\s+of\\s+the\\s+body\\s+\\(`413`\\),\\s+the\\s+content\\s+type",
};
