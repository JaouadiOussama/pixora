// The merge policy (docs/merge-gate.md, ADR-0021) as a pure function: everything it needs is
// passed in, so every rule is unit-tested and the same code can later run as a CI check.

export const NORMAL_LINES = 400;
export const MAX_LINES = 800;

const TYPES = "feat|fix|refactor|test|docs|build|ci|chore";
const TITLE = new RegExp(
  `^(${TYPES})(\\([a-z0-9][a-z0-9-]*\\))?(!)?: [^ ].*[^ ] \\([A-Z][A-Z0-9]+-[0-9]+\\)$`,
);
const DEPENDABOT_TITLE = new RegExp(
  `^(${TYPES})(\\([a-z0-9][a-z0-9-]*\\))?(!)?: [^ ].*[^ ]$`,
);

/** Paths whose change needs the Security Engineer: security code, supply chain, and the team's own rules. */
const SECURITY_PATHS = [
  /(^|\/)security\//, // any security package
  /^src\/main\/resources\/application[^/]*\.ya?ml$/, // gateway routes and security config (and service config)
  /^keycloak\//, // the realm, in the hub
  /(^|\/)(media|upload)\//, // photo upload and processing
  /(^|\/)pom\.xml$/,
  /(^|\/)package(-lock)?\.json$/,
  /(^|\/)(Dockerfile|compose[^/]*\.ya?ml|docker-compose[^/]*\.ya?ml)$/,
  /^\.github\//, // CI, the merge gate, Dependabot
  /^\.mvn\//,
  /(^|\/)CLAUDE\.md$/,
  /^\.claude\//,
  /^agents\//, // the agents' roles and skills (hub)
  /^templates\//, // starting files of every repo (hub)
  /^tools\//, // the team's tools, this gate included (hub)
];
// The pipeline itself: the Tech Lead owns it and approves every change to it (ADR-0022).
const CI_PATHS = [
  /^\.github\/workflows\//,
  /^\.github\/actions\//,
  /^templates\/workflows\//, // the ci.yml every repository copies (hub)
];
const MIGRATION_PATHS = [/(^|\/)db\/migration\//];
// The Architect writes ADRs, so docs/decisions/ is not here: an author never approves its own work.
const ARCHITECTURE_PATHS = [
  /^contracts\//,
  // It decides what the size rule skips, so it can hide code from the Architect's 400-line approval.
  /(^|\/)\.gitattributes$/,
];

/** Which review roles must approve the head commit, and why. */
export function requiredRoles({ title, files, lines }) {
  const roles = new Map([["code-reviewer", "every PR"]]);
  const match = TITLE.exec(title) ?? DEPENDABOT_TITLE.exec(title);
  const type = match?.[1];
  const breaking = Boolean(match?.[3]);
  const hit = (patterns) => files.find((f) => patterns.some((p) => p.test(f)));

  const securityFile = hit(SECURITY_PATHS);
  if (securityFile) roles.set("security", `changes ${securityFile}`);
  else if (type === "ci" || type === "build")
    roles.set("security", `a ${type} change`);

  const ciFile = hit(CI_PATHS);
  if (ciFile) roles.set("tech-lead", `changes ${ciFile}`);
  else if (type === "ci") roles.set("tech-lead", "a ci change");

  const migration = hit(MIGRATION_PATHS);
  if (migration) roles.set("dba", `adds or changes ${migration}`);

  const architecture = hit(ARCHITECTURE_PATHS);
  if (lines > NORMAL_LINES)
    roles.set("architect", `${lines} changed lines (over ${NORMAL_LINES})`);
  else if (breaking) roles.set("architect", "a breaking change (!)");
  else if (architecture) roles.set("architect", `changes ${architecture}`);
  return roles;
}

/** The latest verdict of each role on one commit, from parsed review markers. */
export function verdictsOn(sha, reviews) {
  const latest = new Map();
  for (const r of [...reviews].sort((a, b) => a.at.localeCompare(b.at))) {
    if (r.sha === sha && r.verdict !== "comment") latest.set(r.role, r.verdict);
  }
  return latest;
}

/**
 * @param input.pr       { state, draft, title, author, baseRef, defaultBranch, headSha, mergeable } (mergeable: true, false or null while GitHub computes it)
 * @param input.files    changed paths
 * @param input.lines    changed lines, counted like the pr-size CI check
 * @param input.reviews  [{ role, verdict, sha, at }] from pixora-review markers
 * @param input.checks   { state: "success" | "pending" | "failure" | "none", failing: [names] } on the head commit
 * @param input.local    { ran, passed, command, conflict } the local run, on the PR merged into the default branch, of the repo's checks (when there are no CI checks)
 * @param input.mainRed  the latest CI result on the default branch is a failure
 * @returns { ok, reasons: [string], roles: Map }
 */
export function evaluate({
  pr,
  files,
  lines,
  reviews,
  checks,
  local,
  mainRed,
}) {
  const reasons = [];
  const dependabot = pr.author === "dependabot[bot]";

  if (pr.state !== "open") reasons.push(`The PR is ${pr.state}.`);
  if (pr.draft) reasons.push("The PR is a draft.");
  if (pr.baseRef !== pr.defaultBranch)
    reasons.push(`The PR targets ${pr.baseRef}, not ${pr.defaultBranch}.`);
  // A branch behind main is fine: updating it would void its approvals for no gain (ADR-0024).
  if (pr.mergeable === false)
    reasons.push(
      "The PR has merge conflicts: merge origin/main into the branch and resolve them.",
    );
  // null: GitHub is still computing it (a closed PR keeps null for good, and is refused above).
  // An unknown fact refuses, it never passes.
  else if (pr.mergeable !== true && pr.state === "open")
    reasons.push(
      "GitHub hasn't finished checking for conflicts: run again in a minute.",
    );
  if (!(dependabot ? DEPENDABOT_TITLE : TITLE).test(pr.title)) {
    reasons.push(
      `The title isn't a Conventional Commit ending with the issue key: "${pr.title}".`,
    );
  }

  if (lines > MAX_LINES)
    reasons.push(
      `${lines} changed lines: over the ${MAX_LINES}-line limit. Split it into vertical slices.`,
    );

  const roles = requiredRoles({ title: pr.title, files, lines });
  const verdicts = verdictsOn(pr.headSha, reviews);
  for (const [role, why] of roles) {
    const verdict = verdicts.get(role);
    if (verdict === "approve") continue;
    if (verdict === "request-changes")
      reasons.push(`${role} requested changes on ${pr.headSha.slice(0, 7)}.`);
    else
      reasons.push(
        `Missing approval from ${role} on the head commit ${pr.headSha.slice(0, 7)} (needed because of ${why}).`,
      );
  }
  for (const [role, verdict] of verdicts) {
    if (!roles.has(role) && verdict === "request-changes")
      reasons.push(`${role} requested changes on ${pr.headSha.slice(0, 7)}.`);
  }

  if (checks.state === "failure")
    reasons.push(`CI failed on the head commit: ${checks.failing.join(", ")}.`);
  else if (checks.state === "pending")
    reasons.push("CI is still running on the head commit: wait for it.");
  else if (checks.state === "none") {
    if (local?.conflict)
      reasons.push(
        `The PR conflicts with ${pr.defaultBranch} when merged locally: merge origin/${pr.defaultBranch} into the branch and resolve the conflicts.`,
      );
    else if (!local?.ran)
      reasons.push(
        "No CI ran on the head commit and the repository's checks weren't run locally.",
      );
    else if (!local.passed)
      reasons.push(
        `The repository's checks failed locally (${local.command}).`,
      );
  }

  const type = TITLE.exec(pr.title)?.[1];
  if (mainRed && type !== "fix")
    reasons.push(
      `${pr.defaultBranch} is red: only a fix (or a revert, typed fix) may merge until it is green.`,
    );

  return { ok: reasons.length === 0, reasons, roles };
}

/** Parses the pixora-review marker on the first line of a review or comment body. */
export function parseMarker(body) {
  const m = /^<!-- pixora-review role=([a-z-]+) verdict=([a-z-]+) -->/.exec(
    body ?? "",
  );
  return m ? { role: m[1], verdict: m[2] } : null;
}

/** In comment mode the reviewed commit is written at the end of the comment. */
export function reviewedCommit(body) {
  return (
    /Reviewed commit ([0-9a-f]{7,40})<\/sub>\s*$/.exec(body ?? "")?.[1] ?? null
  );
}
