#!/usr/bin/env node
// multica-sync: load the team defined in agents/ into Multica (hub CLAUDE.md rule 4).
//
//   skills   agents/skills/<name>/SKILL.md   -> Multica skills (created or updated by name)
//   roles    agents/roles/<role>.md          -> Multica agents (header = settings, body = instructions)
//   context  agents/workspace-context.md     -> the workspace context, with each "_added at setup_"
//                                               replaced by the agent's mention link
//
// It drives the `multica` CLI (logged in as the owner), so it needs no token of its own.
// Run it from the hub root after a change to agents/ is merged:
//   node tools/multica-sync/multica-sync.mjs --runtime <runtime-id> [--reviewer-runtime <id>] [--dry-run]
// Without --reviewer-runtime the reviewers run on the main runtime and post their pixora-review
// verdicts as marked PR comments (PIXORA_REVIEW_MODE=comment), which the merge gate reads.

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export class UsageError extends Error {}

/** Splits a Markdown file into its `---` header (simple YAML: scalars and one-level lists) and body. */
export function parseFrontMatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(
    text.replace(/\r\n/g, "\n"),
  );
  if (!match) throw new Error("Missing --- header");
  const header = {};
  let listKey = null;
  for (const line of match[1].split("\n")) {
    if (!line.trim()) continue;
    const item = /^\s+-\s+(.+)$/.exec(line);
    if (item && listKey) {
      header[listKey].push(item[1].trim());
      continue;
    }
    const pair = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!pair) throw new Error(`Unreadable header line: ${line}`);
    const [, key, value] = pair;
    if (value === "") {
      header[key] = [];
      listKey = key;
    } else {
      header[key] = value.trim();
      listKey = null;
    }
  }
  return { header, body: match[2].replace(/^\n+/, "") };
}

export function loadSkills(hub) {
  const dir = join(hub, "agents", "skills");
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const file = join(dir, d.name, "SKILL.md");
      const { header, body } = parseFrontMatter(readFileSync(file, "utf8"));
      if (header.name !== d.name)
        throw new Error(`${file}: name "${header.name}" must match its folder`);
      return { name: header.name, description: header.description, file, body };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function loadRoles(hub) {
  const dir = join(hub, "agents", "roles");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md") && f !== "README.md")
    .sort()
    .map((f) => {
      const { header, body } = parseFrontMatter(
        readFileSync(join(dir, f), "utf8"),
      );
      for (const key of [
        "name",
        "description",
        "model",
        "thinking",
        "runtime",
      ]) {
        if (!header[key])
          throw new Error(`agents/roles/${f}: missing "${key}"`);
      }
      if (!["multica-agent", "multica-reviewer"].includes(header.runtime)) {
        throw new Error(
          `agents/roles/${f}: unknown runtime "${header.runtime}"`,
        );
      }
      return {
        file: f,
        ...header,
        skills: header.skills ?? [],
        instructions: body,
      };
    });
}

/**
 * Sets the last cell of each team-table row to that member's current mention link (so a re-run
 * also repairs stale ids), reports rows still "_added at setup_", and drops the leading
 * maintainer comment, which agents don't need.
 */
export function fillMentions(context, mentions) {
  const missing = [];
  const filled = context
    .replace(/^<!--[\s\S]*?-->\n+/, "")
    .split("\n")
    .map((line) => {
      const row = /^(\|\s*([^|]+?)\s*\|.*\|)\s*([^|]*?)\s*\|\s*$/.exec(line);
      if (!row) return line;
      const [, head, name, cell] = row;
      if (mentions[name]) return `${head} ${mentions[name]} |`;
      if (cell === "_added at setup_") missing.push(name);
      return line;
    })
    .join("\n");
  return { context: filled, missing };
}

export function parseArgs(argv) {
  const opts = { dryRun: false, hub: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--dry-run") opts.dryRun = true;
    else if (["--runtime", "--reviewer-runtime", "--hub"].includes(flag)) {
      const value = argv[++i];
      if (!value || value.startsWith("--"))
        throw new UsageError(`Missing value for ${flag}`);
      opts[
        {
          "--runtime": "runtime",
          "--reviewer-runtime": "reviewerRuntime",
          "--hub": "hub",
        }[flag]
      ] = value;
    } else throw new UsageError(`Unknown option: ${flag}`);
  }
  if (!opts.runtime)
    throw new UsageError("Missing --runtime (see `multica runtime list`)");
  return opts;
}

/** Runs the multica CLI and parses its JSON output. */
export function cliRunner(exec = execFileSync) {
  return (args, input) => {
    const out = exec("multica", [...args, "--output", "json"], {
      encoding: "utf8",
      input,
      maxBuffer: 32 * 1024 * 1024,
    });
    return out.trim() ? JSON.parse(out) : null;
  };
}

const asList = (value) =>
  Array.isArray(value)
    ? value
    : (value?.items ?? value?.data ?? value?.agents ?? value?.skills ?? []);

export function sync(opts, { run = cliRunner(), log = console.log } = {}) {
  const skills = loadSkills(opts.hub);
  const roles = loadRoles(opts.hub);
  const pilot = !opts.reviewerRuntime;
  const plan = [];
  const act = (label, fn) => {
    plan.push(label);
    log(`${opts.dryRun ? "[dry-run] " : ""}${label}`);
    return opts.dryRun ? null : fn();
  };

  // 1. Skills, so the agents can be bound to them.
  const existingSkills = new Map(
    asList(run(["skill", "list"])).map((s) => [s.name, s]),
  );
  const skillIds = {};
  for (const skill of skills) {
    const current = existingSkills.get(skill.name);
    if (current) {
      act(`update skill ${skill.name}`, () =>
        run(
          [
            "skill",
            "update",
            current.id,
            "--description",
            skill.description,
            "--content-stdin",
          ],
          skill.body,
        ),
      );
      skillIds[skill.name] = current.id;
    } else {
      const created = act(`create skill ${skill.name}`, () =>
        run(
          [
            "skill",
            "create",
            "--name",
            skill.name,
            "--description",
            skill.description,
            "--content-stdin",
          ],
          skill.body,
        ),
      );
      skillIds[skill.name] = created?.id ?? `<new ${skill.name}>`;
    }
  }

  // 2. Agents.
  const existingAgents = new Map(
    asList(run(["agent", "list"])).map((a) => [a.name, a]),
  );
  const mentions = {};
  for (const role of roles) {
    const unknown = role.skills.filter((s) => !skillIds[s]);
    if (unknown.length)
      throw new Error(
        `agents/roles/${role.file}: unknown skills ${unknown.join(", ")}`,
      );
    const runtime =
      role.runtime === "multica-reviewer" && !pilot
        ? opts.reviewerRuntime
        : opts.runtime;
    const settings = [
      "--description",
      role.description,
      "--instructions",
      role.instructions,
      "--model",
      role.model,
      "--thinking-level",
      role.thinking,
      "--max-concurrent-tasks",
      String(role.max_concurrent_tasks ?? 1),
      "--runtime-id",
      runtime,
    ];
    const current = existingAgents.get(role.name);
    let id = current?.id;
    if (current)
      act(`update agent ${role.name}`, () =>
        run(["agent", "update", current.id, ...settings]),
      );
    else
      id =
        act(`create agent ${role.name}`, () =>
          run(["agent", "create", "--name", role.name, ...settings]),
        )?.id ?? `<new ${role.name}>`;

    const ids = role.skills.map((s) => skillIds[s]);
    act(`bind ${role.name} to ${role.skills.join(", ")}`, () =>
      run(["agent", "skills", "set", id, "--skill-ids", ids.join(",")]),
    );
    // Every agent gets the same mode: the Architect approves too (contracts, large PRs), and in
    // app mode an agent without the App key simply can't approve.
    const mode = pilot ? "comment" : "app";
    act(`set PIXORA_REVIEW_MODE=${mode} for ${role.name}`, () =>
      run(
        ["agent", "env", "set", id, "--custom-env-stdin"],
        JSON.stringify({ PIXORA_REVIEW_MODE: mode }),
      ),
    );
    mentions[role.name] = `[@${role.name}](mention://agent/${id})`;
  }

  // The owner is a member, mentioned by user id.
  const owner = asList(run(["workspace", "member", "list"])).find(
    (m) => m.role === "owner",
  );
  if (owner)
    mentions.Owner = `[@${owner.name}](mention://member/${owner.user_id})`;

  // 3. Workspace context, with the mention links.
  const raw = readFileSync(
    join(opts.hub, "agents", "workspace-context.md"),
    "utf8",
  );
  const { context, missing } = fillMentions(raw, mentions);
  if (missing.length)
    log(`note: no mention link for ${missing.join(", ")} (fill it in by hand)`);
  act("update the workspace context", () =>
    run(["workspace", "update", "--context-stdin"], context),
  );
  return { plan, context };
}

function main() {
  try {
    sync(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(
      `multica-sync: ${error.stderr?.toString().trim() || error.message}`,
    );
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
