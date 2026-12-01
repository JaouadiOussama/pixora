import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  fillMentions,
  loadRoles,
  loadSkills,
  parseArgs,
  parseFrontMatter,
  sync,
  UsageError,
} from "./multica-sync.mjs";

const hub = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("reads a header with scalars and a list, and the body after it", () => {
  const { header, body } = parseFrontMatter(
    "---\nname: QA\nskills:\n  - a\n  - b\nmodel: m\n---\n\n# Body\n",
  );
  assert.deepEqual(header, { name: "QA", skills: ["a", "b"], model: "m" });
  assert.equal(body, "# Body\n");
});

test("a file without a header is refused", () => {
  assert.throws(() => parseFrontMatter("# No header\n"), /Missing --- header/);
});

test("every role in the hub is valid and only uses skills that exist", () => {
  const skills = new Set(loadSkills(hub).map((s) => s.name));
  const roles = loadRoles(hub);
  assert.equal(roles.length, 11);
  for (const role of roles) {
    assert.ok(
      role.instructions.startsWith("# "),
      `${role.file} instructions start with its title`,
    );
    for (const skill of role.skills)
      assert.ok(skills.has(skill), `${role.file} uses unknown skill ${skill}`);
  }
});

test("fills the mention column and reports rows it can't fill", () => {
  const table = [
    "| Tech Lead | plans | multica-agent | _added at setup_ |",
    "| Owner | approvals | person | _added at setup_ |",
  ].join("\n");
  const { context, missing } = fillMentions(table, {
    "Tech Lead": "[@Tech Lead](mention://agent/1)",
  });
  assert.match(context, /\| \[@Tech Lead\]\(mention:\/\/agent\/1\) \|/);
  assert.deepEqual(missing, ["Owner"]);
});

test("--runtime is required", () => {
  assert.throws(() => parseArgs([]), UsageError);
  assert.deepEqual(parseArgs(["--runtime", "r1", "--dry-run", "--hub", "/h"]), {
    dryRun: true,
    hub: "/h",
    runtime: "r1",
  });
});

function fakeMultica({ skills = [], agents = [] } = {}) {
  const calls = [];
  let next = 0;
  const run = (args, input) => {
    calls.push({ args, input });
    const [noun, verb] = args;
    if (noun === "workspace" && verb === "member")
      return [{ name: "owner1", role: "owner", user_id: "u-1" }];
    if (verb === "list") return noun === "skill" ? skills : agents;
    if (verb === "create") return { id: `${noun}-${++next}` };
    return {};
  };
  return { calls, run };
}

test("creates what is missing, updates what exists, and runs reviewers in pilot mode", () => {
  const { calls, run } = fakeMultica({
    skills: [{ id: "s-plan", name: "plan-task" }],
    agents: [{ id: "a-po", name: "Product Owner" }],
  });
  const { context } = sync(
    { hub, runtime: "rt-1", dryRun: false },
    { run, log: () => {} },
  );

  const verbs = (noun, verb) =>
    calls.filter((c) => c.args[0] === noun && c.args[1] === verb);
  assert.equal(verbs("skill", "update").length, 1);
  assert.equal(verbs("skill", "create").length, 12);
  assert.ok(
    verbs("skill", "create").every((c) => c.input.startsWith("# ")),
    "skills are sent without their header",
  );
  assert.equal(verbs("agent", "update").length, 1);
  assert.equal(verbs("agent", "create").length, 10);
  assert.ok(
    calls
      .filter((c) => c.args.includes("--runtime-id"))
      .every((c) => c.args[c.args.indexOf("--runtime-id") + 1] === "rt-1"),
  );

  const envs = verbs("agent", "env");
  assert.equal(envs.length, 11);
  assert.ok(envs.every((c) => c.input === '{"PIXORA_REVIEW_MODE":"comment"}'));

  // One run at a time per agent unless a role says otherwise (workspace context: runs are queued).
  const concurrency = calls
    .filter(
      (c) => c.args[0] === "agent" && ["create", "update"].includes(c.args[1]),
    )
    .map((c) => c.args[c.args.indexOf("--max-concurrent-tasks") + 1]);
  assert.deepEqual([...new Set(concurrency)], ["1"]);

  // The existing plan-task skill keeps its id: the Tech Lead is bound to it.
  const bindings = verbs("agent", "skills").map(
    (c) => c.args[c.args.indexOf("--skill-ids") + 1],
  );
  assert.ok(bindings.some((ids) => ids.split(",").includes("s-plan")));
  assert.equal(bindings.length, 11);
  assert.match(context, /\[@Product Owner\]\(mention:\/\/agent\/a-po\)/);
  assert.doesNotMatch(context, /_added at setup_/);
  assert.match(context, /\| \[@owner1\]\(mention:\/\/member\/u-1\) \|/);
  assert.deepEqual(calls.at(-1).args, [
    "workspace",
    "update",
    "--context-stdin",
  ]);
});

test("a separate reviewer runtime switches the reviewers to App mode", () => {
  const { calls, run } = fakeMultica();
  sync(
    { hub, runtime: "rt-1", reviewerRuntime: "rt-rev", dryRun: false },
    { run, log: () => {} },
  );
  const reviewer = calls.find(
    (c) => c.args[1] === "create" && c.args.includes("Code Reviewer"),
  );
  assert.equal(
    reviewer.args[reviewer.args.indexOf("--runtime-id") + 1],
    "rt-rev",
  );
  assert.ok(
    calls
      .filter((c) => c.args[1] === "env")
      .every((c) => c.input === '{"PIXORA_REVIEW_MODE":"app"}'),
  );
});

test("dry run only lists, never writes", () => {
  const { calls, run } = fakeMultica();
  const { plan } = sync(
    { hub, runtime: "rt-1", dryRun: true },
    { run, log: () => {} },
  );
  assert.ok(calls.every((c) => ["list", "member"].includes(c.args[1])));
  assert.ok(plan.length > 20);
});
