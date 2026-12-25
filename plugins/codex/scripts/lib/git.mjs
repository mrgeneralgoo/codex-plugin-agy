// Git scope detection and delta snapshots for Codex reviews and rechecks.
import { spawnSync } from "node:child_process";

/**
 * Run a git command synchronously and return trimmed stdout (or "" on failure).
 * @param {string[]} args
 * @param {string} cwd
 */
export function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    return "";
  }
  return (result.stdout ?? "").trim();
}

/** @param {string} cwd */
export function isGitRepo(cwd) {
  return git(["rev-parse", "--is-inside-work-tree"], cwd) === "true";
}

/** @param {string} ref @param {string} cwd */
function refExists(ref, cwd) {
  if (!ref || ref.startsWith("-")) return false;
  return git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd).length > 0;
}

/** @param {string} cwd @returns {string|null} */
export function currentHead(cwd) {
  const head = git(["rev-parse", "--short", "HEAD"], cwd);
  return head || null;
}

/** @param {string} cwd @returns {string} */
export function currentBranch(cwd) {
  return git(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd) || "detached";
}

/**
 * Summarise what would be reviewed so the caller can size the run.
 * @param {string} cwd
 * @param {{ base?: string|null, scope?: string }} options
 * @returns {{ empty: boolean, invalidRef?: boolean, summary: string, base: string|null, scope: string }}
 */
export function describeReviewTarget(cwd, options = {}) {
  const scope = options.scope ?? "auto";
  const base = options.base ?? null;

  if (scope === "branch" || (scope === "auto" && base)) {
    let ref = base;
    if (!ref) {
      ref = ["main", "master", "origin/main", "origin/master"].find((c) => refExists(c, cwd)) ?? "main";
    }
    if (!refExists(ref, cwd)) {
      return {
        empty: true,
        invalidRef: true,
        summary: `base ref \`${ref}\` not found`,
        base: ref,
        scope: "branch"
      };
    }
    const namesResult = spawnSync("git", ["diff", "--name-only", `${ref}...HEAD`], { cwd, encoding: "utf8" });
    if (namesResult.status !== 0) {
      return {
        empty: true,
        invalidRef: true,
        summary: (namesResult.stderr || `git diff ${ref}...HEAD failed`).trim(),
        base: ref,
        scope: "branch"
      };
    }
    const names = (namesResult.stdout ?? "").trim();
    const stat = git(["diff", "--shortstat", `${ref}...HEAD`], cwd);
    return {
      empty: names.length === 0,
      summary: stat || "no committed differences from base",
      base: ref,
      scope: "branch"
    };
  }

  // working-tree (default): staged + unstaged + untracked
  const status = git(["status", "--short", "--untracked-files=all"], cwd);
  const staged = git(["diff", "--shortstat", "--cached"], cwd);
  const unstaged = git(["diff", "--shortstat"], cwd);
  const summaryParts = [];
  if (staged) summaryParts.push(`staged: ${staged}`);
  if (unstaged) summaryParts.push(`unstaged: ${unstaged}`);
  return {
    empty: status.length === 0,
    summary: summaryParts.join("; ") || (status ? "untracked changes only" : "clean working tree"),
    base,
    scope: "working-tree"
  };
}

/**
 * Summarise repository changes since the previous review round so Codex knows
 * where to inspect fixes (working tree, new commits, or rationale-only recheck).
 * @param {string} cwd
 * @param {string|null} [prevHead]
 * @returns {string}
 */
export function describeChangesSinceRound(cwd, prevHead = null) {
  if (!isGitRepo(cwd)) {
    return "Not inside a git repository.";
  }

  const lines = [];
  const head = currentHead(cwd);
  if (prevHead && head && prevHead !== head && refExists(prevHead, cwd)) {
    const commitStat = git(["diff", "--shortstat", `${prevHead}..HEAD`], cwd);
    const commits = git(["log", "--oneline", `${prevHead}..HEAD`], cwd);
    if (commitStat) {
      lines.push(`New commits since previous round (${prevHead}..${head}): ${commitStat}`);
    }
    if (commits) {
      lines.push(`Commits:\n${commits}`);
    }
  }

  const staged = git(["diff", "--shortstat", "--cached"], cwd);
  const unstaged = git(["diff", "--shortstat"], cwd);
  const status = git(["status", "--short", "--untracked-files=all"], cwd);

  if (staged) lines.push(`Staged working-tree changes: ${staged}`);
  if (unstaged) lines.push(`Unstaged working-tree changes: ${unstaged}`);
  if (status) {
    const statusLines = status.split(/\r?\n/);
    const preview = statusLines.slice(0, 30).join("\n");
    const suffix = statusLines.length > 30 ? `\n... (${statusLines.length - 30} more files)` : "";
    lines.push(`Working-tree status:\n${preview}${suffix}`);
  }

  if (lines.length === 0) {
    return "No uncommitted changes or new commits detected since previous round (rationale/dispute-only recheck).";
  }
  return lines.join("\n");
}
