import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  evaluate,
  parseMarker,
  requiredRoles,
  reviewedCommit,
  verdictsOn,
} from "./policy.mjs";
import {
  changedPaths,
  ciState,
  countLines,
  parseArgs,
  report,
  runLocalChecks,
  settlePr,
  uncountedPaths,
  UsageError,
  withoutDependabotJobs,
} from "./pixora-merge.mjs";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);

const basePr = {
  state: "open",
  draft: false,
  title: "feat(profile): create the profile on first login (PIXO-12)",
  author: "JaouadiOussama",
  baseRef: "main",
  defaultBranch: "main",
  headSha: HEAD,
  mergeable: true,
};
const approve = (role, sha = HEAD, at = "2026-12-01T10:00:00Z") => ({
  role,
  verdict: "approve",
  sha,
  at,
});
const green = { state: "success", failing: [] };

const facts = (over = {}) => ({
  pr: basePr,
  files: [
    "src/main/java/io/github/jaouadioussama/pixora/user/profile/ProfileService.java",
  ],
  lines: 180,
  reviews: [approve("code-reviewer")],
  checks: green,
  local: { ran: false },
  mainRed: false,
  ...over,
});

test("a small reviewed feature with green CI merges", () => {
  const d = evaluate(facts());
  assert.deepEqual(d.reasons, []);
  assert.ok(d.ok);
});

test("an approval on an older commit doesn't count", () => {
  const d = evaluate(facts({ reviews: [approve("code-reviewer", OLD)] }));
  assert.equal(d.ok, false);
  assert.match(d.reasons[0], /Missing approval from code-reviewer/);
});

test("the latest verdict of a role wins", () => {
  const reviews = [
    approve("code-reviewer", HEAD, "2026-12-01T10:00:00Z"),
    {
      role: "code-reviewer",
      verdict: "request-changes",
      sha: HEAD,
      at: "2026-12-01T11:00:00Z",
    },
  ];
  assert.equal(
    verdictsOn(HEAD, reviews).get("code-reviewer"),
    "request-changes",
  );
  assert.match(evaluate(facts({ reviews })).reasons[0], /requested changes/);
});

test("a request for changes from a role that wasn't required still blocks", () => {
  const reviews = [
    approve("code-reviewer"),
    {
      role: "security",
      verdict: "request-changes",
      sha: HEAD,
      at: "2026-12-01T12:00:00Z",
    },
  ];
  assert.match(
    evaluate(facts({ reviews })).reasons.join(),
    /security requested changes/,
  );
});

test("security, DBA and architect are required for their areas", () => {
  const roles = (files, extra = {}) =>
    [
      ...requiredRoles({
        title: basePr.title,
        files,
        lines: 100,
        ...extra,
      }).keys(),
    ].sort();
  assert.deepEqual(roles(["src/main/java/x/security/JwtConfig.java"]), [
    "code-reviewer",
    "security",
  ]);
  assert.deepEqual(
    roles(["src/main/resources/db/migration/V002__profile.sql"]),
    ["code-reviewer", "dba"],
  );
  assert.deepEqual(roles(["pom.xml"]), ["code-reviewer", "security"]);
  assert.deepEqual(roles([".github/workflows/ci.yml"]), [
    "code-reviewer",
    "security",
    "tech-lead",
  ]);
  assert.deepEqual(
    roles([".github/dependabot.yml"]),
    ["code-reviewer", "security"],
    "only the pipeline (workflows, actions) needs the Tech Lead",
  );
  assert.deepEqual(roles(["templates/workflows/ci.service.yml"]), [
    "code-reviewer",
    "security",
    "tech-lead",
  ]);
  assert.deepEqual(
    roles(["scripts/check.sh"], { title: "ci: run the check script (PIX-1)" }),
    ["code-reviewer", "security", "tech-lead"],
  );
  assert.deepEqual(roles(["agents/skills/plan-task/SKILL.md"]), [
    "code-reviewer",
    "security",
  ]);
  assert.deepEqual(roles(["CLAUDE.md"]), ["code-reviewer", "security"]);
  assert.deepEqual(roles(["contracts/openapi/user-service.yaml"]), [
    "architect",
    "code-reviewer",
  ]);
  assert.deepEqual(
    roles(["docs/decisions/0022-x.md"]),
    ["code-reviewer"],
    "the Architect writes ADRs, so it is not their reviewer",
  );
  assert.deepEqual(roles(["src/a.java"], { lines: 401 }), [
    "architect",
    "code-reviewer",
  ]);
  assert.deepEqual(
    roles(["src/a.java"], { title: "feat(api)!: drop v0 (PIXO-3)" }),
    ["architect", "code-reviewer"],
  );
  assert.deepEqual(
    roles(["README.md"], { title: "build: bump the wrapper (PIXO-3)" }),
    ["code-reviewer", "security"],
  );
});

test("a changed .gitattributes in any folder requires the Architect", () => {
  for (const path of [".gitattributes", "src/x/.gitattributes"]) {
    const roles = requiredRoles({
      title: basePr.title,
      files: [path],
      lines: 100,
    });
    assert.deepEqual(
      [...roles.keys()].sort(),
      ["architect", "code-reviewer"],
      path,
    );
  }
});

test("only a file named .gitattributes requires the Architect", () => {
  const roles = requiredRoles({
    title: basePr.title,
    files: [
      "src/a.java",
      "docs/web.gitattributes",
      "docs/.gitattributes.md",
      "src/.gitattributes/a.txt",
    ],
    lines: 100,
  });
  assert.deepEqual([...roles.keys()], ["code-reviewer"]);
});

test("a .gitattributes change without the Architect's approval is refused and names the file", () => {
  const d = evaluate(
    facts({ files: ["src/x/A.java", "src/x/.gitattributes"] }),
  );
  assert.equal(d.ok, false);
  assert.equal(d.reasons.length, 1);
  assert.match(
    d.reasons[0],
    /Missing approval from architect .* changes src\/x\/\.gitattributes/,
  );
});

test("a migration without the DBA's approval is refused", () => {
  const d = evaluate(
    facts({ files: ["src/main/resources/db/migration/V002__profile.sql"] }),
  );
  assert.match(d.reasons.join(), /Missing approval from dba/);
  assert.ok(
    evaluate(
      facts({
        files: ["src/main/resources/db/migration/V002__profile.sql"],
        reviews: [approve("code-reviewer"), approve("dba")],
      }),
    ).ok,
  );
});

test("over 800 lines is refused even with every approval", () => {
  const d = evaluate(
    facts({
      lines: 801,
      reviews: [approve("code-reviewer"), approve("architect")],
    }),
  );
  assert.match(d.reasons.join(), /over the 800-line limit/);
});

test("CI must be green; without CI the local checks must have passed", () => {
  assert.match(
    evaluate(
      facts({ checks: { state: "failure", failing: ["build"] } }),
    ).reasons.join(),
    /CI failed on the head commit: build/,
  );
  assert.match(
    evaluate(
      facts({ checks: { state: "pending", failing: [] } }),
    ).reasons.join(),
    /still running/,
  );
  assert.match(
    evaluate(facts({ checks: { state: "none", failing: [] } })).reasons.join(),
    /weren't run locally/,
  );
  assert.match(
    evaluate(
      facts({
        checks: { state: "none", failing: [] },
        local: { ran: true, passed: false, command: "./mvnw verify" },
      }),
    ).reasons.join(),
    /failed locally/,
  );
  assert.ok(
    evaluate(
      facts({
        checks: { state: "none", failing: [] },
        local: { ran: true, passed: true, command: "./mvnw verify" },
      }),
    ).ok,
  );
});

test("a red main lets only fixes through", () => {
  assert.match(
    evaluate(facts({ mainRed: true })).reasons.join(),
    /main is red/,
  );
  assert.ok(
    evaluate(
      facts({
        mainRed: true,
        pr: { ...basePr, title: "fix(profile): restore the build (PIXO-13)" },
      }),
    ).ok,
  );
});

test("state, draft, base, conflicts and title are all checked", () => {
  const reasons = evaluate(
    facts({
      pr: {
        ...basePr,
        state: "closed",
        draft: true,
        baseRef: "dev",
        mergeable: false,
        title: "Add profile",
      },
    }),
  ).reasons.join("\n");
  for (const text of [
    "closed",
    "draft",
    "targets dev",
    "conflicts",
    "Conventional Commit",
  ])
    assert.match(reasons, new RegExp(text));
});

test("a branch behind main merges on its approved commit when it has no conflicts (ADR-0024)", () => {
  // The gate no longer collects upToDate; passing it pins that the policy ignores staleness.
  const decision = evaluate(
    facts({ pr: { ...basePr, upToDate: false, mergeable: true } }),
  );
  assert.deepEqual(decision.reasons, []);
  assert.ok(decision.ok);
});

test("Dependabot titles have no issue key", () => {
  const pr = {
    ...basePr,
    author: "dependabot[bot]",
    title: "build(deps): bump spring-boot from 4.1.2 to 4.1.3",
  };
  assert.ok(
    evaluate(
      facts({
        pr,
        files: ["pom.xml"],
        reviews: [approve("code-reviewer"), approve("security")],
      }),
    ).ok,
  );
});

test("markers and reviewed commits are parsed from bodies", () => {
  assert.deepEqual(
    parseMarker("<!-- pixora-review role=dba verdict=approve -->\n### x"),
    { role: "dba", verdict: "approve" },
  );
  assert.equal(parseMarker("LGTM"), null);
  assert.equal(
    reviewedCommit(`text\n\n<sub>Reviewed commit ${HEAD}</sub>`),
    HEAD,
  );
});

test("lines are counted like the pr-size check", () => {
  const numstat = [
    "10\t5\tsrc/A.java",
    "-\t-\tlogo.png",
    "900\t0\tpackage-lock.json",
    "300\t0\tsrc/api/generated.ts",
    "3\t1\tsrc/__snapshots__/x.snap",
  ].join("\n");
  assert.equal(
    countLines(numstat, (p) => p === "src/api/generated.ts"),
    15,
  );
});

test("a .gitattributes added by the PR itself excludes its generated and vendored files", () => {
  const dir = mkdtempSync(join(tmpdir(), "pixora-merge-test-"));
  const git = (...args) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  try {
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    writeFileSync(join(dir, "README.md"), "base\n");
    git("add", "-A");
    git("commit", "--quiet", "-m", "base");
    // The PR adds .gitattributes; the checkout stays on main, which doesn't have it.
    git("checkout", "--quiet", "-b", "pr");
    mkdirSync(join(dir, ".mvn/wrapper"), { recursive: true });
    writeFileSync(join(dir, "mvnw"), "#!/bin/sh\n");
    writeFileSync(join(dir, ".mvn/wrapper/maven-wrapper.properties"), "a=b\n");
    writeFileSync(join(dir, "App.java"), "class App {}\n");
    writeFileSync(join(dir, " spaced.txt"), "x\n");
    mkdirSync(join(dir, "vendor"));
    writeFileSync(join(dir, "vendor/list.txt"), "x\n");
    writeFileSync(
      join(dir, ".gitattributes"),
      "mvnw linguist-generated\n.mvn/wrapper/** linguist-generated\n*spaced.txt linguist-generated\nvendor/** linguist-vendored\n",
    );
    git("add", "-A");
    git("commit", "--quiet", "-m", "pr");
    const head = git("rev-parse", "HEAD");
    git("checkout", "--quiet", "main");

    // The first path starts with a space: the lookup must not trim it.
    const paths = [
      " spaced.txt",
      "mvnw",
      ".mvn/wrapper/maven-wrapper.properties",
      "App.java",
      "vendor/list.txt",
    ];
    assert.deepEqual([...uncountedPaths(dir, head, paths)].sort(), [
      " spaced.txt",
      ".mvn/wrapper/maven-wrapper.properties",
      "mvnw",
      "vendor/list.txt",
    ]);
    assert.equal(git("status", "--porcelain"), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a big file marked linguist-vendored passes the size check, the same file unmarked is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "pixora-merge-test-"));
  const git = (...args) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  const sizeReasons = (sha) => {
    const numstat = git("diff", "--numstat", `main...${sha}`);
    const paths = numstat.split("\n").map((line) => line.split("\t")[2]);
    const skipped = uncountedPaths(dir, sha, paths);
    const lines = countLines(numstat, (path) => skipped.has(path));
    return evaluate(facts({ lines })).reasons.filter((r) =>
      r.includes("changed lines"),
    );
  };
  try {
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    writeFileSync(join(dir, "README.md"), "base\n");
    git("add", "-A");
    git("commit", "--quiet", "-m", "base");
    const bigList = Array.from({ length: 3000 }, (_, i) => `word${i}\n`).join(
      "",
    );
    for (const [branch, attributes] of [
      ["vendored", "vendor/list.txt linguist-vendored\n"],
      ["unmarked", ""],
    ]) {
      git("checkout", "--quiet", "-b", branch, "main");
      mkdirSync(join(dir, "vendor"));
      writeFileSync(join(dir, "vendor/list.txt"), bigList);
      writeFileSync(join(dir, ".gitattributes"), attributes);
      git("add", "-A");
      git("commit", "--quiet", "-m", branch);
    }
    assert.deepEqual(sizeReasons("vendored"), []);
    assert.match(sizeReasons("unmarked")[0], /over the 800-line limit/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Commits `base` on main and runs `change` on a branch `pr`; `fn` gets the repo. Files are { path: content }. */
function withPrRepo(base, change, fn) {
  const dir = mkdtempSync(join(tmpdir(), "pixora-merge-test-"));
  const git = (...args) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  const write = (files) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
  };
  const commit = (message) => {
    git("add", "-A");
    git("commit", "--quiet", "-m", message);
  };
  try {
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    write(base);
    commit("base");
    git("checkout", "--quiet", "-b", "pr");
    change({ git, write });
    commit("pr");
    return fn({ dir, git });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the changed files include a renamed-away path and a non-ASCII folder as they are", () => {
  withPrRepo(
    { "src/x/.gitattributes": "* -linguist-generated\n" },
    ({ git, write }) => {
      git("mv", "src/x/.gitattributes", "src/x/notes.txt");
      write({ "src/\u00e9/.gitattributes": "* linguist-generated\n" });
    },
    ({ dir }) => {
      assert.deepEqual(changedPaths(dir, "main", "pr").sort(), [
        "src/x/.gitattributes",
        "src/x/notes.txt",
        "src/\u00e9/.gitattributes",
      ]);
    },
  );
});

test("a PR marking the Maven wrapper as generated passes with the Architect, and the wrapper isn't counted", () => {
  const lines = (n) => "x\n".repeat(n);
  withPrRepo(
    { "README.md": "base\n" },
    ({ write }) =>
      write({
        mvnw: lines(600),
        "mvnw.cmd": lines(400),
        "App.java": lines(100),
        ".gitattributes":
          "mvnw linguist-generated\nmvnw.cmd linguist-generated\n",
      }),
    ({ dir, git }) => {
      const files = changedPaths(dir, "main", "pr");
      const skipped = uncountedPaths(dir, git("rev-parse", "pr"), files);
      const counted = countLines(git("diff", "--numstat", "main...pr"), (p) =>
        skipped.has(p),
      );
      assert.equal(counted, 102);
      const reviews = [approve("code-reviewer")];
      const without = evaluate(facts({ files, lines: counted, reviews }));
      assert.match(without.reasons.join(), /Missing approval from architect/);
      reviews.push(approve("architect"));
      assert.deepEqual(
        evaluate(facts({ files, lines: counted, reviews })).reasons,
        [],
      );
    },
  );
});

test("CI state from check runs and statuses", () => {
  assert.deepEqual(ciState([], []), { state: "none", failing: [] });
  assert.equal(
    ciState([{ name: "build", status: "completed", conclusion: "success" }], [])
      .state,
    "success",
  );
  assert.equal(
    ciState([{ name: "build", status: "in_progress", conclusion: null }], [])
      .state,
    "pending",
  );
  assert.deepEqual(
    ciState(
      [{ name: "build", status: "completed", conclusion: "failure" }],
      [],
    ),
    { state: "failure", failing: ["build"] },
  );
  assert.equal(
    ciState(
      [{ name: "merge-gate", status: "completed", conclusion: "failure" }],
      [],
    ).state,
    "none",
    "the gate's own check is ignored",
  );
  assert.equal(
    ciState([], [{ context: "sonar", state: "failure" }]).state,
    "failure",
  );
});

// PR #10 of pixora-user-service: the first `ci` run failed (Docker Hub rate limit), the run
// started by closing and reopening the PR passed. GitHub reports both on the same commit.
const run = (id, startedAt, status, conclusion, name = "build / build") => ({
  id,
  name,
  started_at: startedAt,
  status,
  conclusion,
});

test("only the latest run of a check counts: an older failure is replaced by a newer success", () => {
  const runs = [
    run(1, "2026-12-18T10:00:00Z", "completed", "failure"),
    run(2, "2026-12-18T10:05:00Z", "completed", "success"),
  ];
  assert.deepEqual(ciState(runs, []), { state: "success", failing: [] });
  assert.deepEqual(ciState([...runs].reverse(), []), {
    state: "success",
    failing: [],
  });
});

test("only the latest run of a check counts: a newer failure replaces an older success", () => {
  const runs = [
    run(1, "2026-12-18T10:00:00Z", "completed", "success"),
    run(2, "2026-12-18T10:05:00Z", "completed", "failure"),
  ];
  assert.deepEqual(ciState(runs, []), {
    state: "failure",
    failing: ["build / build"],
  });
});

test("a newer run still in progress makes the check pending, even if the older one failed", () => {
  const runs = [
    run(1, "2026-12-18T10:00:00Z", "completed", "failure"),
    run(2, "2026-12-18T10:05:00Z", "in_progress", null),
  ];
  assert.deepEqual(ciState(runs, []), { state: "pending", failing: [] });
});

test("runs of a check that started in the same second are ordered by id", () => {
  const runs = [
    run(7, "2026-12-18T10:00:00Z", "completed", "success"),
    run(3, "2026-12-18T10:00:00Z", "completed", "failure"),
  ];
  assert.equal(ciState(runs, []).state, "success");
});

test("a newer run without started_at (still queued) is ordered by id", () => {
  const runs = [
    run(1, "2026-12-18T10:00:00Z", "completed", "failure"),
    run(2, null, "queued", null),
  ];
  assert.equal(ciState(runs, []).state, "pending");
  assert.equal(ciState([...runs].reverse(), []).state, "pending");
});

test("an older failure of one check doesn't hide a failure of another check", () => {
  const runs = [
    run(1, "2026-12-18T10:00:00Z", "completed", "failure"),
    run(2, "2026-12-18T10:05:00Z", "completed", "success"),
    run(3, "2026-12-18T10:05:00Z", "completed", "failure", "image / image"),
  ];
  assert.deepEqual(ciState(runs, []), {
    state: "failure",
    failing: ["image / image"],
  });
});

// The checks GitHub reported on main after f2f174c: Dependabot's security update job failed
// (event "dynamic") next to a green docs run (event "push").
const dependabotJob = {
  name: "Dependabot",
  status: "completed",
  conclusion: "failure",
  check_suite: { id: 1 },
};
const docsJob = (conclusion) => ({
  name: "docs",
  status: "completed",
  conclusion,
  check_suite: { id: 2 },
});
const workflowRuns = [
  {
    event: "dynamic",
    path: "dynamic/dependabot/dependabot-updates",
    check_suite_id: 1,
  },
  { event: "push", path: ".github/workflows/docs.yml", check_suite_id: 2 },
];

test("a failed Dependabot update job doesn't make main red", () => {
  const runs = withoutDependabotJobs(
    [dependabotJob, docsJob("success")],
    workflowRuns,
  );
  assert.deepEqual(
    runs.map((r) => r.name),
    ["docs"],
  );
  assert.equal(ciState(runs, []).state, "success");
});

test("a failed docs run still makes main red", () => {
  const runs = withoutDependabotJobs(
    [dependabotJob, docsJob("failure")],
    workflowRuns,
  );
  assert.deepEqual(ciState(runs, []), { state: "failure", failing: ["docs"] });
});

test("a failed CodeQL run (event dynamic, not Dependabot) still counts", () => {
  const codeql = {
    name: "Analyze (javascript)",
    status: "completed",
    conclusion: "failure",
    check_suite: { id: 4 },
  };
  const runs = withoutDependabotJobs(
    [dependabotJob, codeql],
    [
      ...workflowRuns,
      {
        event: "dynamic",
        path: "dynamic/github-code-scanning/codeql",
        check_suite_id: 4,
      },
    ],
  );
  assert.deepEqual(ciState(runs, []), {
    state: "failure",
    failing: ["Analyze (javascript)"],
  });
});

test("check runs outside any workflow run (other apps) still count", () => {
  const external = {
    name: "sonar",
    status: "completed",
    conclusion: "failure",
    check_suite: { id: 3 },
  };
  assert.deepEqual(withoutDependabotJobs([external], workflowRuns), [external]);
});

test("arguments are validated", () => {
  assert.deepEqual(
    parseArgs(["--repo", "pixora-web", "--pr", "4", "--dir", "/w"]),
    { dryRun: false, repo: "pixora-web", pr: 4, dir: "/w" },
  );
  assert.throws(
    () => parseArgs(["--repo", "pixora-web", "--pr", "4"]),
    UsageError,
  );
  assert.throws(
    () => parseArgs(["--repo", "../x", "--pr", "4", "--dir", "/w"]),
    UsageError,
  );
});

test("the report lists the required approvals and the reasons", () => {
  const decision = evaluate(facts({ reviews: [] }));
  const body = report({
    decision,
    pr: basePr,
    lines: 180,
    checks: green,
    local: { ran: false },
    merged: false,
    dryRun: false,
  });
  assert.match(body, /^<!-- pixora-merge -->/);
  assert.match(body, /Merge gate: refused/);
  assert.match(body, /\| code-reviewer \| every PR \|/);
  assert.match(body, /Missing approval from code-reviewer/);
});

test("a PR whose mergeability GitHub hasn't computed yet is refused", () => {
  const unknown = evaluate(facts({ pr: { ...basePr, mergeable: null } }));
  assert.ok(!unknown.ok);
  assert.match(
    unknown.reasons.join(),
    /hasn't finished checking for conflicts/,
  );
  const conflicting = evaluate(facts({ pr: { ...basePr, mergeable: false } }));
  assert.match(conflicting.reasons.join(), /has merge conflicts/);
  assert.doesNotMatch(conflicting.reasons.join(), /hasn't finished/);
});

test("a closed PR is refused as closed, without asking to run again", () => {
  const d = evaluate(
    facts({ pr: { ...basePr, state: "closed", mergeable: null } }),
  );
  assert.match(d.reasons.join(), /The PR is closed/);
  assert.doesNotMatch(d.reasons.join(), /hasn't finished/);
});

test("a local merge that conflicts is refused with its own reason", () => {
  const d = evaluate(
    facts({
      checks: { state: "none", failing: [] },
      local: { ran: false, conflict: true },
    }),
  );
  assert.match(d.reasons.join(), /conflicts with main when merged locally/);
  assert.doesNotMatch(d.reasons.join(), /weren't run locally/);
});

/** A fetchPr stub that returns the given mergeable values in order and counts its calls. */
const stubbedFetch = (...values) => stubbedPr("open", ...values);
const stubbedPr = (state, ...values) => {
  const calls = { fetches: 0, pauses: [] };
  const fetchPr = () => ({
    state,
    mergeable: values[Math.min(calls.fetches++, values.length - 1)],
  });
  return { calls, fetchPr, sleep: (ms) => calls.pauses.push(ms) };
};
const settings = { attempts: 5, delayMs: 2000 };

test("settlePr fetches the PR again while mergeable is null", () => {
  const { calls, fetchPr, sleep } = stubbedFetch(null, null, true);
  assert.equal(settlePr(fetchPr, sleep, settings).mergeable, true);
  assert.equal(calls.fetches, 3);
  assert.deepEqual(calls.pauses, [2000, 2000]);
});

test("settlePr gives up after its attempts and returns null, without a last pause", () => {
  const { calls, fetchPr, sleep } = stubbedFetch(null);
  assert.equal(settlePr(fetchPr, sleep, settings).mergeable, null);
  assert.equal(calls.fetches, 5);
  assert.equal(calls.pauses.length, 4);
});

test("settlePr doesn't wait for a closed PR, whose mergeable stays null", () => {
  for (const state of ["closed", "merged"]) {
    const { calls, fetchPr, sleep } = stubbedPr(state, null);
    assert.equal(settlePr(fetchPr, sleep, settings).mergeable, null);
    assert.equal(calls.fetches, 1);
    assert.deepEqual(calls.pauses, []);
  }
});

test("settlePr doesn't retry when mergeable is known", () => {
  for (const known of [true, false]) {
    const { calls, fetchPr, sleep } = stubbedFetch(known);
    assert.equal(settlePr(fetchPr, sleep, settings).mergeable, known);
    assert.equal(calls.fetches, 1);
    assert.deepEqual(calls.pauses, []);
  }
});

/** Runs `fn` like on a fresh runner: no global or system git config, no identity in the environment. */
function withoutGitIdentity(fn) {
  const names = [
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_NOSYSTEM",
    "GIT_AUTHOR_NAME",
    "GIT_AUTHOR_EMAIL",
    "GIT_COMMITTER_NAME",
    "GIT_COMMITTER_EMAIL",
    "EMAIL",
  ];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  for (const n of names.slice(2)) delete process.env[n];
  try {
    return fn();
  } finally {
    for (const n of names)
      if (saved[n] === undefined) delete process.env[n];
      else process.env[n] = saved[n];
  }
}

/** A repo with `main` and `feature` (branched from main), then `main` moves on. Returns paths and shas. */
function repoWithMovedMain() {
  const dir = mkdtempSync(join(tmpdir(), "pixora-merge-test-"));
  const git = (...args) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  const commit = (file, content, message) => {
    writeFileSync(join(dir, file), content);
    git("add", file);
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "--quiet",
      "-m",
      message,
    );
  };
  git("init", "--quiet", "--initial-branch=main");
  commit("base.txt", "base\n", "base");
  git("switch", "--quiet", "-c", "feature");
  commit("feature.txt", "feature\n", "feature");
  const head = git("rev-parse", "HEAD");
  git("switch", "--quiet", "main");
  commit("main.txt", "main\n", "main moves on");
  git("update-ref", "refs/remotes/origin/main", "main");
  return {
    dir,
    git,
    head,
    commit,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

// The command passes only when the files of both main and the PR are in the worktree.
const bothPresent = () => [
  "bash",
  ["-c", "test -f main.txt && test -f feature.txt && test -f base.txt"],
];

test("the local checks run on the PR merged into main and leave nothing behind", () => {
  const repo = repoWithMovedMain();
  try {
    const before = repo.git("rev-parse", "main", "origin/main", "feature");
    const result = withoutGitIdentity(() =>
      runLocalChecks(repo.dir, repo.head, "origin/main", () => {}, {
        command: bothPresent,
        stdio: "ignore",
      }),
    );
    assert.equal(result.ran, true);
    assert.equal(result.passed, true);
    assert.equal(
      repo.git("rev-parse", "main", "origin/main", "feature"),
      before,
    );
    assert.equal(repo.git("worktree", "list").split("\n").length, 1);
    assert.equal(repo.git("status", "--porcelain"), "");
  } finally {
    repo.cleanup();
  }
});

test("a local merge that fails for another reason than a conflict is an error", () => {
  const repo = repoWithMovedMain();
  try {
    assert.throws(() =>
      withoutGitIdentity(() =>
        runLocalChecks(repo.dir, "f".repeat(40), "origin/main", () => {}, {
          command: bothPresent,
          stdio: "ignore",
        }),
      ),
    );
    assert.equal(repo.git("worktree", "list").split("\n").length, 1);
  } finally {
    repo.cleanup();
  }
});

test("a local merge that conflicts is reported, not thrown", () => {
  const repo = repoWithMovedMain();
  try {
    repo.git("switch", "--quiet", "feature");
    repo.commit("clash.txt", "from the PR\n", "pr clash");
    const head = repo.git("rev-parse", "HEAD");
    repo.git("switch", "--quiet", "main");
    repo.commit("clash.txt", "from main\n", "main clash");
    repo.git("update-ref", "refs/remotes/origin/main", "main");
    const result = withoutGitIdentity(() =>
      runLocalChecks(repo.dir, head, "origin/main", () => {}, {
        command: bothPresent,
        stdio: "ignore",
      }),
    );
    assert.equal(result.ran, false);
    assert.equal(result.conflict, true);
    assert.equal(repo.git("worktree", "list").split("\n").length, 1);
    // A linked worktree keeps its merge state under .git/worktrees/<name>/, which is gone with it.
    assert.ok(!existsSync(join(repo.dir, ".git", "worktrees")));
  } finally {
    repo.cleanup();
  }
});
