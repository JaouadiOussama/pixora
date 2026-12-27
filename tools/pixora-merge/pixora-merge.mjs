#!/usr/bin/env node
// pixora-merge: the only way a Pixora pull request is merged (ADR-0021, docs/merge-gate.md).
//
//   pixora-merge --repo <repo> --pr <number> --dir <local checkout of the repo> [--dry-run]
//
// It gathers the facts (PR, changed files and lines, review verdicts, CI on the head commit,
// the state of main), applies policy.mjs, and squash-merges only if every rule holds, pinned to
// the reviewed head commit (--match-head-commit). When no CI ran on the head commit (GitHub
// Actions unavailable), it runs the repository's checks itself in a clean worktree, on the PR
// merged into the default branch. While GitHub hasn't computed `mergeable` it asks again a few times.
// It always posts its report on the PR. Exit code: 0 merged (or would merge), 3 refused, 1 error.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { evaluate, parseMarker, reviewedCommit } from "./policy.mjs";

const OWNER = process.env.PIXORA_REVIEW_OWNER ?? "JaouadiOussama";

export class UsageError extends Error {}

export function parseArgs(argv) {
  const opts = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--dry-run") {
      opts.dryRun = true;
      continue;
    }
    const key = { "--repo": "repo", "--pr": "pr", "--dir": "dir" }[flag];
    if (!key) throw new UsageError(`Unknown option: ${flag}`);
    const value = argv[++i];
    if (value === undefined || value.startsWith("--"))
      throw new UsageError(`Missing value for ${flag}`);
    opts[key] = value;
  }
  for (const key of ["repo", "pr", "dir"])
    if (!opts[key]) throw new UsageError(`Missing --${key}`);
  if (!/^[A-Za-z0-9._-]+$/.test(opts.repo))
    throw new UsageError(`Invalid repo name: ${opts.repo}`);
  if (!/^[1-9][0-9]*$/.test(opts.pr))
    throw new UsageError(`Invalid PR number: ${opts.pr}`);
  opts.pr = Number(opts.pr);
  return opts;
}

const sh = (cmd, args, options = {}) =>
  execFileSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  }).trim();
const gh = (...args) => sh("gh", args);
const ghJson = (path) =>
  JSON.parse(gh("api", "--paginate", "--slurp", path)).flat();
const git = (dir, ...args) => sh("git", ["-C", dir, ...args]);

/**
 * The paths the PR changes: what the path rules in policy.mjs look at. A rename lists both its
 * old and new path, and `-z` keeps a non-ASCII path as it is instead of quoting it.
 */
export function changedPaths(dir, base, sha) {
  // Not sh(): its trim() would cut leading whitespace from the first path of the -z output.
  return execFileSync(
    "git",
    [
      "-C",
      dir,
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      `${base}...${sha}`,
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter(Boolean);
}

/**
 * The paths marked `linguist-generated` or `linguist-vendored` (ADR-0028) in the `.gitattributes`
 * of commit `sha`, not of the checkout in `dir` (which is on main, so it misses a `.gitattributes`
 * the PR adds or changes). The size rule doesn't count them.
 * `git check-attr --source` needs git 2.40, so the commit is loaded into a throwaway index and
 * read with `--cached`.
 */
export function uncountedPaths(dir, sha, paths) {
  const tmp = mkdtempSync(join(tmpdir(), "pixora-merge-attr-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(tmp, "index") };
    sh("git", ["-C", dir, "read-tree", sha], { env });
    // Not sh(): its trim() would cut leading whitespace from the first path of the -z output.
    const out = execFileSync(
      "git",
      [
        "-C",
        dir,
        "check-attr",
        "--cached",
        "-z",
        "--stdin",
        "linguist-generated",
        "linguist-vendored",
      ],
      {
        env,
        input: paths.join("\0"),
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    const fields = out.split("\0");
    const uncounted = new Set();
    for (let i = 0; i + 2 < fields.length; i += 3)
      if (["set", "true"].includes(fields[i + 2])) uncounted.add(fields[i]);
    return uncounted;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Lines added + deleted, counted like the pr-size CI check (no binaries, lockfiles, snapshots, generated or vendored files). */
export function countLines(numstat, isUncounted) {
  let total = 0;
  for (const line of numstat.split("\n").filter(Boolean)) {
    const [added, deleted, path] = line.split("\t");
    if (added === "-") continue;
    if (
      /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$|\.snap$|(^|\/)__snapshots__\//.test(
        path,
      )
    )
      continue;
    if (isUncounted(path)) continue;
    total += Number(added) + Number(deleted);
  }
  return total;
}

/** The command that runs everything the repository's CI runs. */
export function checkCommand(dir) {
  if (existsSync(join(dir, "mvnw")))
    return ["./mvnw", ["-B", "-ntp", "verify"]];
  const pkg = join(dir, "package.json");
  if (existsSync(pkg) && JSON.parse(readFileSync(pkg, "utf8")).scripts?.check)
    return ["bash", ["-c", "npm ci --no-audit --no-fund && npm run check"]];
  return null;
}

/**
 * Keeps the latest check run of each name, the way GitHub's required status checks read them:
 * a re-run (or a closed and reopened PR) starts a new run, and the old one no longer counts.
 * "Latest" is the later `started_at`; when they are equal, or one is missing (a run that is
 * still queued), the higher `id`, which GitHub assigns in creation order.
 */
export function latestPerName(checkRuns) {
  const isLater = (a, b) =>
    a.started_at && b.started_at && a.started_at !== b.started_at
      ? a.started_at > b.started_at
      : (a.id ?? 0) > (b.id ?? 0);
  const latest = new Map();
  for (const r of checkRuns) {
    const kept = latest.get(r.name);
    if (!kept || isLater(r, kept)) latest.set(r.name, r);
  }
  return [...latest.values()];
}

/**
 * Summarizes check runs and commit statuses on a commit, counting only the latest run of each
 * check. Runs GitHub never started (Actions unavailable, `notStarted: true`) count as absent,
 * so the gate falls back to local checks.
 */
export function ciState(checkRuns, statuses) {
  const runs = latestPerName(checkRuns).filter(
    (r) => r.name !== "merge-gate" && !r.notStarted,
  );
  const items = [
    ...runs.map((r) => ({
      name: r.name,
      done: r.status === "completed",
      ok: ["success", "neutral", "skipped"].includes(r.conclusion),
    })),
    ...statuses.map((s) => ({
      name: s.context,
      done: s.state !== "pending",
      ok: s.state === "success",
    })),
  ];
  if (items.length === 0) return { state: "none", failing: [] };
  const failing = items.filter((i) => i.done && !i.ok).map((i) => i.name);
  if (failing.length) return { state: "failure", failing };
  if (items.some((i) => !i.done)) return { state: "pending", failing: [] };
  return { state: "success", failing: [] };
}

function collectReviews(repoPath, pr, requireApp) {
  const reviews = [];
  for (const r of ghJson(`repos/${repoPath}/pulls/${pr}/reviews`)) {
    const marker = parseMarker(r.body);
    if (marker && (!requireApp || r.user?.type === "Bot"))
      reviews.push({
        ...marker,
        sha: r.commit_id,
        at: r.submitted_at,
        source: "app",
      });
  }
  if (!requireApp) {
    for (const c of ghJson(`repos/${repoPath}/issues/${pr}/comments`)) {
      const marker = parseMarker(c.body);
      const sha = reviewedCommit(c.body);
      if (marker && sha)
        reviews.push({ ...marker, sha, at: c.created_at, source: "comment" });
    }
  }
  return reviews;
}

/** GitHub's annotation on a job it refused to start (for example a billing lock on the account). */
export const NOT_STARTED = /^The job was not started because/;

/**
 * Drops the check runs of Dependabot update jobs. GitHub runs them as workflow runs with the
 * event `dynamic` and a path under `dynamic/dependabot/`, and report them on the commit they
 * started from, so a failed update (for example `security_update_not_possible`) would turn
 * `main` red although its CI is green. GitHub sets both fields; a workflow in the repository
 * can't choose them, unlike a check name. Other `dynamic` runs (CodeQL default setup, Copilot)
 * keep counting.
 */
export function withoutDependabotJobs(checkRuns, workflowRuns) {
  const dynamic = new Set(
    workflowRuns
      .filter(
        (w) =>
          w.event === "dynamic" && w.path?.startsWith("dynamic/dependabot/"),
      )
      .map((w) => w.check_suite_id),
  );
  return checkRuns.filter((r) => !dynamic.has(r.check_suite?.id));
}

function headCi(repoPath, sha, { ignoreDependabotJobs = false } = {}) {
  const checkRuns = JSON.parse(
    gh("api", `repos/${repoPath}/commits/${sha}/check-runs?per_page=100`),
  ).check_runs;
  const workflowRuns = ignoreDependabotJobs
    ? JSON.parse(
        gh(
          "api",
          `repos/${repoPath}/actions/runs?head_sha=${sha}&per_page=100`,
        ),
      ).workflow_runs
    : [];
  const runs = withoutDependabotJobs(checkRuns, workflowRuns).map((r) => {
    if (r.conclusion !== "failure" || !r.output?.annotations_count) return r;
    const notes = JSON.parse(
      gh("api", `repos/${repoPath}/check-runs/${r.id}/annotations`),
    );
    return {
      ...r,
      notStarted:
        notes.length > 0 && notes.every((a) => NOT_STARTED.test(a.message)),
    };
  });
  const statuses = JSON.parse(
    gh("api", `repos/${repoPath}/commits/${sha}/status`),
  ).statuses;
  return ciState(runs, statuses);
}

/**
 * Reads the PR until GitHub has computed `mergeable` (it is null for a moment after `main` moves),
 * at most `attempts` times with `delayMs` between them. Returns the last read, null or not.
 * A closed or merged PR keeps `mergeable: null` for good, so only an open one is read again.
 */
export function settlePr(
  fetchPr,
  sleep,
  { attempts = 5, delayMs = 2000 } = {},
) {
  let raw = fetchPr();
  for (
    let i = 1;
    i < attempts && raw.state === "open" && raw.mergeable === null;
    i++
  ) {
    sleep(delayMs);
    raw = fetchPr();
  }
  return raw;
}

const pause = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Runs the repository's checks in a temporary worktree on the PR merged into `base`
 * (`origin/<default branch>`), like the squash merge will leave `main`. The merge is never
 * committed, and nothing is pushed. A merge that conflicts returns `{ ran: false, conflict: true }`.
 * `options.command` and `options.stdio` are injectable for the tests.
 */
export function runLocalChecks(
  dir,
  sha,
  base,
  log,
  { command: findCommand = checkCommand, stdio = "inherit" } = {},
) {
  const worktree = mkdtempSync(join(tmpdir(), "pixora-merge-"));
  try {
    git(dir, "worktree", "add", "--detach", worktree, base);
    try {
      // Its own identity: the merge isn't committed, but git still wants one on a fresh runner.
      git(
        worktree,
        "-c",
        "user.name=pixora-merge",
        "-c",
        "user.email=pixora-merge@localhost",
        "merge",
        "--no-commit",
        "--no-ff",
        sha,
      );
    } catch (error) {
      // Only unmerged paths make it a conflict; any other failure is an error (exit 1).
      if (!git(worktree, "diff", "--name-only", "--diff-filter=U")) throw error;
      return {
        ran: false,
        passed: false,
        conflict: true,
        command: `merge of ${sha.slice(0, 7)} into ${base}`,
      };
    }
    const command = findCommand(worktree);
    if (!command)
      return {
        ran: false,
        passed: false,
        command: "none found (no mvnw, no npm 'check' script)",
      };
    const [cmd, args] = command;
    const printable = `${cmd} ${args.join(" ")}`;
    log(
      `Running the repository's checks locally on ${sha.slice(0, 7)} merged into ${base}: ${printable}`,
    );
    const result = spawnSync(cmd, args, { cwd: worktree, stdio });
    return { ran: true, passed: result.status === 0, command: printable };
  } finally {
    try {
      git(dir, "worktree", "remove", "--force", worktree);
    } catch {
      rmSync(worktree, { recursive: true, force: true });
    }
  }
}

export function report({ decision, pr, lines, checks, local, merged, dryRun }) {
  const lines_ = [
    `<!-- pixora-merge -->`,
    `### Merge gate: ${decision.ok ? (merged ? "merged" : dryRun ? "would merge (dry run)" : "ready") : "refused"}`,
    "",
    `Head commit \`${pr.headSha.slice(0, 7)}\`, ${lines} changed lines.`,
    "",
    "| Required approval | Why |",
    "| --- | --- |",
    ...[...decision.roles].map(([role, why]) => `| ${role} | ${why} |`),
    "",
    `CI on the head commit: ${checks.state}${local?.ran ? `; local checks on the PR merged into ${pr.defaultBranch} (\`${local.command}\`): ${local.passed ? "passed" : "failed"}` : ""}.`,
  ];
  if (!decision.ok)
    lines_.push(
      "",
      "**Why it can't merge:**",
      ...decision.reasons.map((r) => `- ${r}`),
    );
  lines_.push(
    "",
    "<sub>Rules: docs/merge-gate.md in the hub (ADR-0021).</sub>",
  );
  return lines_.join("\n");
}

export async function main(argv = process.argv.slice(2), log = console.log) {
  const opts = parseArgs(argv);
  const repoPath = `${OWNER}/${opts.repo}`;
  const requireApp = process.env.PIXORA_MERGE_REQUIRE_APP === "true";

  const raw = settlePr(
    () => JSON.parse(gh("api", `repos/${repoPath}/pulls/${opts.pr}`)),
    pause,
  );
  const defaultBranch = raw.base.repo.default_branch;

  // Local facts, computed with git exactly like the pr-size CI check.
  // Named refs, not FETCH_HEAD: with two refspecs FETCH_HEAD points at the first one.
  const prRef = `refs/pixora-merge/pr-${opts.pr}`;
  git(
    opts.dir,
    "fetch",
    "--quiet",
    "origin",
    `+refs/heads/${defaultBranch}:refs/remotes/origin/${defaultBranch}`,
    `+refs/pull/${opts.pr}/head:${prRef}`,
  );
  const headSha = raw.head.sha;
  const fetched = git(opts.dir, "rev-parse", prRef);
  if (fetched !== headSha)
    throw new Error(
      `The PR head moved while checking (${fetched.slice(0, 7)} != ${headSha.slice(0, 7)}): run again.`,
    );
  const base = `origin/${defaultBranch}`;
  const files = changedPaths(opts.dir, base, headSha);
  const numstat = git(opts.dir, "diff", "--numstat", `${base}...${headSha}`);
  const uncounted = uncountedPaths(
    opts.dir,
    headSha,
    numstat
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\t")[2]),
  );
  const lines = countLines(numstat, (path) => uncounted.has(path));

  const pr = {
    state: raw.state,
    draft: raw.draft,
    title: raw.title,
    author: raw.user.login,
    baseRef: raw.base.ref,
    defaultBranch,
    headSha,
    mergeable: raw.mergeable,
  };
  const reviews = collectReviews(repoPath, opts.pr, requireApp);
  const checks = headCi(repoPath, headSha);
  const mainSha = git(opts.dir, "rev-parse", base);
  const mainRed =
    headCi(repoPath, mainSha, { ignoreDependabotJobs: true }).state ===
    "failure";

  // Run the repository's checks locally only when CI didn't run and nothing else already refuses.
  let local = { ran: false };
  let decision = evaluate({
    pr,
    files,
    lines,
    reviews,
    checks,
    local: { ran: true, passed: true },
    mainRed,
  });
  if (checks.state === "none" && decision.ok)
    local = runLocalChecks(opts.dir, headSha, base, log);
  decision = evaluate({ pr, files, lines, reviews, checks, local, mainRed });

  let merged = false;
  if (decision.ok && !opts.dryRun) {
    gh(
      "pr",
      "merge",
      String(opts.pr),
      "--repo",
      repoPath,
      "--squash",
      "--match-head-commit",
      headSha,
    );
    merged = true;
  }
  const body = report({
    decision,
    pr,
    lines,
    checks,
    local,
    merged,
    dryRun: opts.dryRun,
  });
  if (!opts.dryRun)
    gh("pr", "comment", String(opts.pr), "--repo", repoPath, "--body", body);
  log(body);
  return decision.ok ? 0 : 3;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(
      `pixora-merge: ${error.stderr?.toString().trim() || error.message}`,
    );
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
