// Persistent review-session store and strict convergence circuit-breaker.
//
// Each interactive CR session is stored as a JSON file under:
//   ${CODEX_HOME:-~/.codex}/antigravity-plugin/reviews/<review-id>.json
//
// Tracks Codex's thread `sessionId`, current round (`1..maxRounds`), verdict,
// convergence status (`open` | `converged` | `closed` | `max_rounds_reached`),
// and per-round history so `recheck` always resumes the exact same Codex thread
// and enforces a hard round cap.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_MAX_ROUNDS = 3;

export function reviewsRoot() {
  const base = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return path.join(base, "antigravity-plugin", "reviews");
}

function isSafeReviewId(id) {
  return typeof id === "string" && id.length > 0 && id !== "." && id !== ".." && !/[\\/]/.test(id);
}

export function reviewPath(id) {
  if (!isSafeReviewId(id)) {
    throw new Error(`Invalid review ID: ${id}`);
  }
  return path.join(reviewsRoot(), `${id}.json`);
}

export function newReviewId() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const rand = crypto.randomBytes(3).toString("hex");
  return `rev-${stamp}-${rand}`;
}

/**
 * Parse the final machine-readable verdict line from a Codex review/recheck output.
 * Uses the LAST match so quoted prompt rules earlier in the text do not false-match.
 * @param {string} text
 * @returns {"APPROVED"|"CHANGES_REQUESTED"|null}
 */
export function parseVerdict(text) {
  if (!text) return null;
  const re = /^\s*(?:\*\*|`)?VERDICT:\s*(APPROVED|CHANGES_REQUESTED)(?:\*\*|`)?\b/gim;
  let last = null;
  let m;
  while ((m = re.exec(String(text))) !== null) {
    last = m[1].toUpperCase();
  }
  return /** @type {"APPROVED"|"CHANGES_REQUESTED"|null} */ (last);
}

/**
 * Conservative check for whether an initial review already emitted an explicit approval.
 * @param {string} text
 * @returns {boolean}
 */
export function detectCleanInitialReview(text) {
  return parseVerdict(text) === "APPROVED";
}

/**
 * Atomically write a review session JSON file.
 * @param {string} reviewId
 * @param {object} record
 */
export function writeReviewSession(reviewId, record) {
  const root = reviewsRoot();
  fs.mkdirSync(root, { recursive: true });
  const p = reviewPath(reviewId);
  record.updatedAt = new Date().toISOString();
  const tmp = `${p}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2));
  fs.renameSync(tmp, p);
  return record;
}

/**
 * Read a review session JSON file by ID.
 * @param {string} reviewId
 * @returns {object|null}
 */
export function readReviewSession(reviewId) {
  if (!isSafeReviewId(reviewId)) return null;
  try {
    return JSON.parse(fs.readFileSync(reviewPath(reviewId), "utf8"));
  } catch {
    return null;
  }
}

/**
 * Create and persist a Round 1 review session record.
 */
export function createReviewSession({
  reviewId = newReviewId(),
  sessionId = null,
  kind = "review",
  cwd,
  branch = null,
  scope = "working-tree",
  base = null,
  maxRounds = DEFAULT_MAX_ROUNDS,
  head = null,
  diffSummary = "",
  focus = "",
  output = ""
}) {
  const now = new Date().toISOString();
  const initialClean = detectCleanInitialReview(output);
  const record = {
    reviewId,
    sessionId,
    kind,
    cwd,
    branch,
    scope,
    base,
    maxRounds: Math.max(1, Number(maxRounds) || DEFAULT_MAX_ROUNDS),
    round: 1,
    status: initialClean ? "converged" : "open",
    verdict: initialClean ? "APPROVED" : "NEEDS_TRIAGE",
    headAtStart: head,
    lastHead: head,
    summary: focus || diffSummary || `${kind} (${scope})`,
    createdAt: now,
    updatedAt: now,
    history: [
      {
        round: 1,
        type: "initial",
        timestamp: now,
        head,
        diffSummary,
        focus,
        verdict: initialClean ? "APPROVED" : "NEEDS_TRIAGE",
        output
      }
    ]
  };
  return writeReviewSession(reviewId, record);
}

/**
 * List review sessions, newest updated first.
 * @param {{ cwd?: string, all?: boolean }} [opts]
 * @returns {object[]}
 */
export function listReviewSessions({ cwd, all = false } = {}) {
  const root = reviewsRoot();
  if (!fs.existsSync(root)) return [];
  const files = fs.readdirSync(root).filter((name) => name.endsWith(".json"));
  const items = [];
  for (const file of files) {
    const id = file.slice(0, -".json".length);
    const record = readReviewSession(id);
    if (!record) continue;
    if (all || !cwd || record.cwd === cwd) {
      items.push(record);
    }
  }
  items.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
  return items;
}

/**
 * Find the newest review session matching a Codex thread `sessionId`.
 */
export function findReviewBySessionId(sessionId, { cwd } = {}) {
  if (!sessionId) return null;
  const sessions = listReviewSessions({ cwd, all: !cwd });
  return sessions.find((s) => s.sessionId === sessionId) ?? null;
}

/**
 * Find the latest open review session for `cwd` (preferring matching `branch`).
 */
export function findLatestOpenReview({ cwd, branch } = {}) {
  const sessions = listReviewSessions({ cwd });
  const open = sessions.filter((s) => s.status === "open");
  if (open.length === 0) return null;
  if (branch) {
    const sameBranch = open.find((s) => s.branch === branch);
    if (sameBranch) return sameBranch;
  }
  return open[0];
}

/**
 * Resolve the target review for `recheck`:
 *  1. explicit `--review <reviewId>`
 *  2. explicit `--session <sessionId>`
 *  3. latest `open` review for `cwd` (+ `branch`)
 *  4. latest review of any status for `cwd` (so circuit-breaker/converged messages trigger cleanly)
 */
export function resolveReviewForRecheck({ reviewId, sessionId, cwd, branch } = {}) {
  if (reviewId) return readReviewSession(reviewId);
  if (sessionId) return findReviewBySessionId(sessionId, { cwd }) ?? findReviewBySessionId(sessionId);
  const latestOpen = findLatestOpenReview({ cwd, branch });
  if (latestOpen) return latestOpen;
  const allForCwd = listReviewSessions({ cwd });
  if (branch) {
    const sameBranch = allForCwd.find((s) => s.branch === branch);
    if (sameBranch) return sameBranch;
  }
  return allForCwd[0] ?? null;
}

/**
 * Gate check before executing a `recheck` round.
 * Enforces the hard round cap (`maxRounds`) and prevents re-opening converged/closed sessions.
 * @param {object} record
 * @param {{ force?: boolean }} [opts]
 * @returns {{ ok: boolean, nextRound?: number, reason?: string, message?: string }}
 */
export function canRunRecheck(record, { force = false } = {}) {
  if (!record) {
    return { ok: false, reason: "not_found", message: "Review session not found." };
  }
  if (!record.sessionId) {
    return {
      ok: false,
      reason: "missing_session_id",
      message: `Review session \`${record.reviewId}\` does not have a recorded Codex session ID and cannot be resumed.`
    };
  }
  const maxRounds = record.maxRounds || DEFAULT_MAX_ROUNDS;
  if (!force && record.status === "converged") {
    return {
      ok: false,
      reason: "already_converged",
      message: `Review session \`${record.reviewId}\` is already converged (Round ${record.round}/${maxRounds}, Verdict: ${record.verdict}). Start a fresh \`review\` only if you have new feature changes.`
    };
  }
  if (!force && record.status === "closed") {
    return {
      ok: false,
      reason: "already_closed",
      message: `Review session \`${record.reviewId}\` is already closed (Round ${record.round}/${maxRounds}, Reason: ${record.closedReason || "closed"}).`
    };
  }
  if (!force && record.round >= maxRounds) {
    return {
      ok: false,
      reason: "max_rounds_reached",
      message:
        `Convergence circuit-breaker triggered: review session \`${record.reviewId}\` has already reached the maximum of ${record.round}/${maxRounds} rounds (Verdict: ${record.verdict}).\n` +
        `Do NOT run another automatic recheck. Summarize the remaining unresolved/disputed findings for the user to decide directly (or pass \`--force\` only if the user explicitly asks for an extra round).`
    };
  }
  return { ok: true, nextRound: record.round + 1 };
}

/**
 * Append a completed `recheck` round, parse its verdict, and update status/convergence state.
 */
export function recordRecheckRound(
  reviewId,
  { sessionId = null, head = null, diffSummary = "", notes = "", output = "", force = false }
) {
  const record = readReviewSession(reviewId);
  if (!record) return null;

  const maxRounds = record.maxRounds || DEFAULT_MAX_ROUNDS;
  const nextRound = record.round + 1;
  const verdict = parseVerdict(output) || "CHANGES_REQUESTED";

  let status;
  if (verdict === "APPROVED") {
    status = "converged";
  } else if (nextRound >= maxRounds && !force) {
    status = "max_rounds_reached";
  } else {
    status = "open";
  }

  const now = new Date().toISOString();
  record.round = nextRound;
  if (sessionId) record.sessionId = sessionId;
  record.verdict = verdict;
  record.status = status;
  if (head) record.lastHead = head;
  record.history = Array.isArray(record.history) ? record.history : [];
  record.history.push({
    round: nextRound,
    type: "recheck",
    timestamp: now,
    head,
    diffSummary,
    notes,
    verdict,
    output
  });

  return writeReviewSession(reviewId, record);
}

/**
 * Close a review session early (e.g., clean Round 1 or human tie-breaker decision).
 */
export function closeReviewSession(reviewId, { reason = "closed by caller", verdict = "APPROVED" } = {}) {
  const record = readReviewSession(reviewId);
  if (!record) return null;
  record.status = "closed";
  record.verdict = verdict;
  record.closedReason = reason;
  record.closedAt = new Date().toISOString();
  return writeReviewSession(reviewId, record);
}

/**
 * Build the standardized session footer appended to `review`, `adversarial-review`, and `recheck` outputs.
 * @param {object} record
 * @returns {string}
 */
export function formatReviewFooter(record) {
  const maxRounds = record.maxRounds || DEFAULT_MAX_ROUNDS;
  const lines = [
    "---",
    "### Codex Review Session",
    `- **Review ID**: \`${record.reviewId}\``,
    `- **Codex Session ID**: \`${record.sessionId || "unavailable"}\``,
    `- **Round**: \`${record.round} / ${maxRounds}\` (\`${record.status}\` · Verdict: \`${record.verdict}\`)`
  ];

  if (record.status === "converged") {
    lines.push("- **Next**: CR has converged (`APPROVED`). Stop reviewing — no further recheck needed.");
  } else if (record.status === "max_rounds_reached") {
    lines.push(
      `- **Next**: Hard round cap (\`${record.round}/${maxRounds}\`) reached. **Do NOT trigger another automatic recheck**; present the remaining unresolved or disputed findings to the user for human decision.`
    );
  } else if (record.round === 1) {
    lines.push(
      `- **Next**: Triage \`[P0]/[P1]\` vs \`[P2]\`/false-positives in Antigravity. If clean, run \`close-review ${record.reviewId} --reason "clean initial pass"\`; after applying fixes or preparing rebuttal rationale, run \`recheck --review ${record.reviewId} --notes "<summary>"\`.`
    );
  } else {
    lines.push(
      `- **Next**: Remaining \`UNRESOLVED\` / \`NEW-REGRESSION\` items detected. Address them and run final \`recheck --review ${record.reviewId} --notes "<summary>"\` (or \`close-review ${record.reviewId}\` if the user accepts the tradeoffs).`
    );
  }

  return lines.join("\n");
}
