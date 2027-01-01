import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const catalogFile = fileURLToPath(new URL("problem-types.md", import.meta.url));
const typeBase =
  "https://github.com/JaouadiOussama/pixora/blob/main/contracts/problem-types.md#";

// Splits the catalog into its entries: a `## <anchor>` heading, a `**Code:**` and a `**Status:**`
// line, the first json code block (the example body) and the first column of any table (field codes).
async function readCatalog() {
  const text = await readFile(catalogFile, "utf8");
  return text
    .split(/^## /m)
    .slice(1)
    .map((section) => ({
      anchor: section.split("\n")[0].trim(),
      code: section.match(/^\*\*Code:\*\* `([^`]+)`/m)?.[1],
      status: Number(section.match(/^\*\*Status:\*\* (\d{3})/m)?.[1]),
      fieldCodes: [...section.matchAll(/^\| `([A-Z_]+)`/gm)].map((m) => m[1]),
      example: JSON.parse(
        section.match(/```json\n([\s\S]*?)```/)?.[1] ?? "null",
      ),
    }));
}

test("shouldDescribeEveryProblemWithCodeStatusAndExample", async () => {
  const entries = await readCatalog();
  assert.ok(entries.length > 0, "the catalog has no entries");
  for (const { anchor, code, status, example } of entries) {
    assert.match(
      anchor,
      /^[a-z]+(-[a-z]+)*$/,
      `${anchor}: anchor is kebab-case`,
    );
    assert.match(
      code,
      /^[A-Z]+(_[A-Z]+)*$/,
      `${anchor}: code is UPPER_SNAKE_CASE`,
    );
    assert.ok(status >= 400 && status < 600, `${anchor}: status is an error`);
    assert.equal(example?.type, typeBase + anchor, `${anchor}: example type`);
    assert.equal(example.code, code, `${anchor}: example code`);
    assert.equal(example.status, status, `${anchor}: example status`);
    for (const member of ["title", "detail", "instance", "traceId"]) {
      assert.ok(example[member], `${anchor}: example has ${member}`);
    }
  }
});

test("shouldListCsrfTokenInvalidAs403", async () => {
  const entries = await readCatalog();
  const entry = entries.find(({ anchor }) => anchor === "csrf-token-invalid");
  assert.equal(entry?.code, "CSRF_TOKEN_INVALID");
  assert.equal(entry.status, 403);
});

test("shouldListValidationFailedAs400WithItsFieldErrorCodes", async () => {
  const entries = await readCatalog();
  const entry = entries.find(({ anchor }) => anchor === "validation-failed");
  assert.equal(entry?.code, "VALIDATION_FAILED");
  assert.equal(entry.status, 400);
  for (const code of ["TOO_LONG", "INVALID_CHARACTERS"]) {
    assert.ok(entry.fieldCodes.includes(code), `the table lists ${code}`);
  }
  assert.ok(entry.example.errors.length > 0, "the example lists field errors");
  for (const { field, code } of entry.example.errors) {
    assert.ok(field, "a field error names its field");
    assert.match(
      code,
      /^[A-Z]+(_[A-Z]+)*$/,
      `${field}: code is UPPER_SNAKE_CASE`,
    );
  }
});

test("shouldListThePhotoUploadFieldCodes", async () => {
  const text = await readFile(catalogFile, "utf8");
  for (const code of ["INVALID_TYPE", "UNSUPPORTED_TYPE", "TOO_LARGE"]) {
    const row = text.split("\n").find((l) => l.startsWith(`| \`${code}\``));
    assert.ok(row, `the table lists ${code}`);
    for (const path of ["/api/v1/me/photo/uploads", "/api/v1/posts/uploads"]) {
      assert.ok(row.includes(path), `${code} names ${path}`);
    }
  }
});

test("shouldListTheSetPhotoProblemsWithTheirStatus", async () => {
  const entries = await readCatalog();
  const statuses = Object.fromEntries(
    entries.map(({ code, status }) => [code, status]),
  );
  for (const [code, status] of [
    ["PHOTO_UNSUPPORTED", 400],
    ["PHOTO_CROP_INVALID", 400],
    ["UPLOAD_FILE_MISSING", 400],
    ["UPLOAD_FILE_TOO_LARGE", 400],
    ["UPLOAD_NOT_FOUND", 404],
    ["UPLOAD_EXPIRED", 409],
  ]) {
    assert.equal(statuses[code], status, code);
  }
});

test("shouldListCannotFollowYourselfAs409", async () => {
  const entries = await readCatalog();
  const entry = entries.find(
    ({ anchor }) => anchor === "cannot-follow-yourself",
  );
  assert.equal(entry?.code, "CANNOT_FOLLOW_YOURSELF");
  assert.equal(entry.status, 409);
});

test("shouldListTheSharingProblemsWithTheirStatus", async () => {
  const entries = await readCatalog();
  const statuses = Object.fromEntries(
    entries.map(({ code, status }) => [code, status]),
  );
  assert.equal(statuses.IDEMPOTENCY_KEY_REUSED, 422);
  assert.equal(statuses.SHARE_IN_PROGRESS, 409);
});

test("shouldListTheFieldCodesOfANewPost", async () => {
  const entries = await readCatalog();
  const { fieldCodes } = entries.find(
    ({ anchor }) => anchor === "validation-failed",
  );
  const text = await readFile(catalogFile, "utf8");
  const row = (code) =>
    text.split("\n").find((l) => l.startsWith(`| \`${code}\``));
  for (const code of ["INVALID_TYPE", "TOO_FEW", "TOO_MANY", "DUPLICATE"]) {
    assert.ok(row(code)?.includes("`POST /api/v1/posts`"), `${code} row`);
  }
  for (const code of [
    "PHOTO_UNSUPPORTED",
    "UPLOAD_FILE_TOO_LARGE",
    "UPLOAD_FILE_MISSING",
    "UPLOAD_NOT_FOUND",
    "UPLOAD_EXPIRED",
  ]) {
    assert.ok(fieldCodes.includes(code), `the table lists ${code}`);
    const section = text
      .split(/^## /m)
      .find((s) => s.includes(`**Code:** \`${code}\``));
    assert.match(
      section,
      /^\*\*When:\*\*.*`POST \/api\/v1\/posts`/m,
      `${code} says when a new post gets it`,
    );
  }
});
