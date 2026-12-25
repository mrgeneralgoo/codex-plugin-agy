import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildCodexArgs,
  extractAgentMessagesFromJsonl,
  extractThreadIdFromJsonl
} from "../plugins/codex/scripts/lib/codex.mjs";
import {
  canRunRecheck,
  closeReviewSession,
  createReviewSession,
  parseVerdict,
  readReviewSession,
  recordRecheckRound
} from "../plugins/codex/scripts/lib/reviews.mjs";
import { buildConvergentRecheckPrompt, parseFlags } from "../plugins/codex/scripts/codex-runner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNNER_PATH = path.resolve(__dirname, "../plugins/codex/scripts/codex-runner.mjs");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initTempGitRepo(dir) {
  const runGit = (args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  };
  runGit(["init", "-q"]);
  runGit(["config", "user.email", "test@example.com"]);
  runGit(["config", "user.name", "Test User"]);
  fs.writeFileSync(path.join(dir, "app.js"), "export const x = 1;\n");
  runGit(["add", "app.js"]);
  runGit(["commit", "-qm", "initial"]);
  fs.writeFileSync(path.join(dir, "app.js"), "export const x = 1;\nexport const y = x + missing;\n");
}

test("buildCodexArgs enforces codex-cli 0.180+ flag ordering and conflicts", () => {
  const plainReview = buildCodexArgs({
    kind: "review",
    cwd: "/repo",
    model: "gpt-6.3-astra",
    effort: "high",
    uncommitted: true,
    json: true,
    outputFile: "/tmp/out.txt"
  });
  assert.deepEqual(plainReview, [
    "-a",
    "never",
    "exec",
    "-C",
    "/repo",
    "-s",
    "read-only",
    "-m",
    "gpt-6.3-astra",
    "--effort",
    "high",
    "review",
    "--json",
    "-o",
    "/tmp/out.txt",
    "--uncommitted"
  ]);

  const baseReview = buildCodexArgs({
    kind: "review",
    cwd: "/repo",
    base: "main",
    uncommitted: false,
    json: true,
    outputFile: "/tmp/out.txt"
  });
  assert.ok(baseReview.includes("--base"));
  assert.ok(!baseReview.includes("--uncommitted"));

  // Custom prompt review must NOT include --uncommitted or --base
  const focusedReview = buildCodexArgs({
    kind: "review",
    cwd: "/repo",
    base: "main",
    uncommitted: true,
    prompt: "- check race conditions",
    json: true,
    outputFile: "/tmp/out.txt"
  });
  assert.ok(!focusedReview.includes("--base"));
  assert.ok(!focusedReview.includes("--uncommitted"));
  assert.deepEqual(focusedReview.slice(-2), ["--", "- check race conditions"]);

  // Explicit session resume puts parent flags before `resume`, and `--json -o <file> <sid>` before prompt
  const resumeExplicit = buildCodexArgs({
    kind: "resume",
    cwd: "/repo",
    sandbox: "read-only",
    effort: "medium",
    sessionId: "01a2ac01-5d8f-77e1-9fa1-37ccb7cd6118",
    json: true,
    outputFile: "/tmp/recheck.txt",
    prompt: "verify fix"
  });
  assert.deepEqual(resumeExplicit, [
    "-a",
    "never",
    "exec",
    "-C",
    "/repo",
    "-s",
    "read-only",
    "--effort",
    "medium",
    "resume",
    "--json",
    "-o",
    "/tmp/recheck.txt",
    "01a2ac01-5d8f-77e1-9fa1-37ccb7cd6118",
    "verify fix"
  ]);

  // Fallback --last resume when sessionId omitted
  const resumeLast = buildCodexArgs({
    kind: "exec",
    cwd: "/repo",
    sandbox: "workspace-write",
    resumeLast: true,
    prompt: "keep going"
  });
  assert.equal(resumeLast[resumeLast.indexOf("resume") + 1], "--last");
});

test("JSONL extractors parse thread_id and agent_message safely", () => {
  const sample = [
    "some non-json warning line",
    JSON.stringify({ type: "thread.started", thread_id: "01a2abff-16e5-7653-b1a4-699fb81c28c7" }),
    JSON.stringify({ type: "item.completed", item: { id: "item_1", type: "error", message: "warn" } }),
    JSON.stringify({
      type: "item.completed",
      item: { id: "item_2", type: "agent_message", text: "Finding [P1] fixed\nVERDICT: APPROVED" }
    })
  ].join("\n");

  assert.equal(extractThreadIdFromJsonl(sample), "01a2abff-16e5-7653-b1a4-699fb81c28c7");
  assert.equal(extractAgentMessagesFromJsonl(sample), "Finding [P1] fixed\nVERDICT: APPROVED");

  // Banner fallback when stderr banner is present
  assert.equal(
    extractThreadIdFromJsonl("workdir: /tmp\nsession id: 11112222-3333-4444-5555-666677778888\n"),
    "11112222-3333-4444-5555-666677778888"
  );
});

test("parseVerdict picks the LAST verdict line and handles markdown formatting", () => {
  const quoted = [
    "Rules mention `VERDICT: APPROVED` or `VERDICT: CHANGES_REQUESTED` earlier.",
    "Item #1: [UNRESOLVED]",
    "**VERDICT: CHANGES_REQUESTED**"
  ].join("\n");
  assert.equal(parseVerdict(quoted), "CHANGES_REQUESTED");

  const approved = "Item #1: [RESOLVED]\n\nVERDICT: APPROVED\n";
  assert.equal(parseVerdict(approved), "APPROVED");
  assert.equal(parseVerdict("No verdict line present."), null);
});

test("parseFlags unpacks single-quoted leading flags cleanly", () => {
  const parsed = parseFlags(
    ['--review rev-123 --notes "Fixed bug #1" extra note'],
    ["review", "notes"],
    ["force"]
  );
  assert.equal(parsed.missingValue, null);
  assert.equal(parsed.flags.review, "rev-123");
  assert.equal(parsed.flags.notes, "Fixed bug #1");
  assert.deepEqual(parsed.rest, ["extra note"]);
});

test("reviews.mjs enforces 3-round convergence cap and APPROVED closure", () => {
  const codexHome = makeTempDir("codex-home-unit-");
  const prevHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;

  try {
    const r1 = createReviewSession({
      sessionId: "sess-1",
      kind: "review",
      cwd: "/repo/a",
      branch: "main",
      scope: "working-tree",
      output: "- [P1] Missing null guard in foo.js:10"
    });
    assert.equal(r1.round, 1);
    assert.equal(r1.maxRounds, 3);
    assert.equal(r1.status, "open");
    assert.deepEqual(canRunRecheck(r1), { ok: true, nextRound: 2 });

    // Round 2 still requests changes -> remains open for Round 3
    const r2 = recordRecheckRound(r1.reviewId, {
      notes: "Attempted fix 1",
      output: "- #1 [UNRESOLVED]\nVERDICT: CHANGES_REQUESTED"
    });
    assert.equal(r2.round, 2);
    assert.equal(r2.status, "open");
    assert.equal(r2.verdict, "CHANGES_REQUESTED");
    assert.deepEqual(canRunRecheck(r2), { ok: true, nextRound: 3 });

    // Round 3 still requests changes -> triggers max_rounds_reached circuit-breaker
    const r3 = recordRecheckRound(r1.reviewId, {
      notes: "Attempted fix 2",
      output: "- #1 [UNRESOLVED]\nVERDICT: CHANGES_REQUESTED"
    });
    assert.equal(r3.round, 3);
    assert.equal(r3.status, "max_rounds_reached");

    const blocked = canRunRecheck(r3);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "max_rounds_reached");

    // Explicit --force overrides the cap only when requested
    assert.deepEqual(canRunRecheck(r3, { force: true }), { ok: true, nextRound: 4 });

    // Second review converges on Round 2 APPROVED
    const revB = createReviewSession({
      sessionId: "sess-2",
      kind: "review",
      cwd: "/repo/a",
      branch: "main",
      output: "- [P0] Bug"
    });
    const revB2 = recordRecheckRound(revB.reviewId, {
      notes: "Fixed bug",
      output: "- #1 [RESOLVED]\nVERDICT: APPROVED"
    });
    assert.equal(revB2.status, "converged");
    assert.equal(revB2.verdict, "APPROVED");
    assert.equal(canRunRecheck(revB2).ok, false);
    assert.equal(canRunRecheck(revB2).reason, "already_converged");

    // Early close on clean Round 1
    const revC = createReviewSession({
      sessionId: "sess-3",
      kind: "review",
      cwd: "/repo/a",
      branch: "main",
      output: "Looks good."
    });
    const closed = closeReviewSession(revC.reviewId, { reason: "clean initial pass" });
    assert.equal(closed.status, "closed");
    assert.equal(readReviewSession(revC.reviewId).status, "closed");
    assert.equal(canRunRecheck(closed).reason, "already_closed");
  } finally {
    if (prevHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevHome;
    fs.rmSync(codexHome, { recursive: true, force: true });
  }
});

test("buildConvergentRecheckPrompt embeds scope lock, no-moving-goalposts, and verdict rules", () => {
  const prompt = buildConvergentRecheckPrompt({
    nextRound: 2,
    maxRounds: 3,
    changesSinceRound: "Unstaged working-tree changes: 1 file changed",
    notes: "#1 fixed null check"
  });
  assert.match(prompt, /Round 2 of 3/);
  assert.match(prompt, /SCOPE LOCK/);
  assert.match(prompt, /NO MOVING GOALPOSTS/);
  assert.match(prompt, /NEW-REGRESSION P0\/P1/);
  assert.match(prompt, /VERDICT: APPROVED/);
  assert.match(prompt, /#1 fixed null check/);
});

test("end-to-end CLI flow with mock CODEX_BIN enforces convergence and circuit-breaker", () => {
  const tmpRoot = makeTempDir("codex-e2e-mock-");
  const repoDir = path.join(tmpRoot, "repo");
  const codexHome = path.join(tmpRoot, "codex-home");
  const mockBin = path.join(tmpRoot, "mock-codex.mjs");
  const callLog = path.join(tmpRoot, "calls.jsonl");
  const modeFile = path.join(tmpRoot, "mock-mode.txt");

  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  initTempGitRepo(repoDir);

  // Executable Node mock simulating codex-cli 0.180.0
  const mockScript = `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
const callLog = process.env.MOCK_CALL_LOG;
const modeFile = process.env.MOCK_MODE_FILE;
fs.appendFileSync(callLog, JSON.stringify(args) + "\\n");

if (args[0] === "--version") {
  process.stdout.write("codex-cli 0.180.0-mock\\n");
  process.exit(0);
}
if (args[0] === "login" && args[1] === "status") {
  process.stdout.write("Logged in using ChatGPT\\n");
  process.exit(0);
}

const outIdx = args.indexOf("-o");
const outFile = outIdx !== -1 ? args[outIdx + 1] : null;
const mode = fs.existsSync(modeFile) ? fs.readFileSync(modeFile, "utf8").trim() : "initial";
const resumeIdx = args.indexOf("resume");
let threadId = "mock-thread-" + (mode === "second-review" ? "2" : "1");
if (resumeIdx !== -1) {
  let i = resumeIdx + 1;
  while (i < args.length) {
    if (args[i] === "--json" || args[i] === "--last") {
      i += 1;
    } else if (args[i] === "-o") {
      i += 2;
    } else {
      threadId = args[i];
      break;
    }
  }
}

let text = "- [P0] Undeclared variable \`missing\` in app.js:2";
if (mode === "changes-requested") {
  text = "- #1 [UNRESOLVED] Variable \`missing\` still present.\\n\\nVERDICT: CHANGES_REQUESTED";
} else if (mode === "approved") {
  text = "- #1 [RESOLVED] Fixed cleanly.\\n\\nVERDICT: APPROVED";
}

if (outFile) {
  fs.writeFileSync(outFile, text);
}
process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: threadId }) + "\\n");
process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "m1", type: "agent_message", text } }) + "\\n");
process.stdout.write(JSON.stringify({ type: "turn.completed" }) + "\\n");
`;
  fs.writeFileSync(mockBin, mockScript, { mode: 0o755 });

  const env = {
    ...process.env,
    CODEX_BIN: mockBin,
    CODEX_HOME: codexHome,
    MOCK_CALL_LOG: callLog,
    MOCK_MODE_FILE: modeFile
  };

  const runRunner = (args) =>
    spawnSync(process.execPath, [RUNNER_PATH, ...args], {
      cwd: repoDir,
      env,
      encoding: "utf8"
    });

  try {
    // 0. setup check
    const setupRes = runRunner(["setup"]);
    assert.equal(setupRes.status, 0);
    assert.match(setupRes.stdout, /Ready: ✅/);

    // 1. Round 1 initial review
    fs.writeFileSync(modeFile, "initial");
    const r1 = runRunner(["review", "--effort", "low"]);
    assert.equal(r1.status, 0, r1.stderr);
    assert.match(r1.stdout, /Undeclared variable/);
    assert.match(r1.stdout, /Codex Session ID.*`mock-thread-1`/);
    assert.match(r1.stdout, /Round.*`1 \/ 3`/);

    // 2. Round 2 recheck -> CHANGES_REQUESTED
    fs.writeFileSync(modeFile, "changes-requested");
    const r2 = runRunner(["recheck", "--notes", "Attempted fix 1"]);
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stdout, /Round.*`2 \/ 3`/);
    assert.match(r2.stdout, /Verdict: `CHANGES_REQUESTED`/);

    // 3. Round 3 recheck -> CHANGES_REQUESTED -> max_rounds_reached
    const r3 = runRunner(["recheck", "--notes", "Attempted fix 2"]);
    assert.equal(r3.status, 0, r3.stderr);
    assert.match(r3.stdout, /Round.*`3 \/ 3`.*`max_rounds_reached`/);

    // 4. 4th recheck MUST be blocked with exit code 2 without invoking mock codex again
    const callsBeforeBlock = fs.readFileSync(callLog, "utf8").trim().split("\n").length;
    const r4 = runRunner(["recheck", "--notes", "Should be blocked"]);
    assert.equal(r4.status, 2);
    assert.match(r4.stdout, /Convergence circuit-breaker triggered/);
    const callsAfterBlock = fs.readFileSync(callLog, "utf8").trim().split("\n").length;
    assert.equal(callsAfterBlock, callsBeforeBlock, "Blocked recheck must not invoke codex binary");

    // 5. Fresh review + Round 2 APPROVED convergence
    fs.writeFileSync(modeFile, "second-review");
    const rev2 = runRunner(["review"]);
    assert.equal(rev2.status, 0);
    assert.match(rev2.stdout, /`mock-thread-2`/);

    fs.writeFileSync(modeFile, "approved");
    const recheckOk = runRunner(["recheck", "--notes", "Fixed missing var"]);
    assert.equal(recheckOk.status, 0);
    assert.match(recheckOk.stdout, /Round.*`2 \/ 3`.*`converged`/);
    assert.match(recheckOk.stdout, /Verdict: `APPROVED`/);

    // Calling recheck again after convergence returns 0 without spawning codex
    const callsBeforeConverged = fs.readFileSync(callLog, "utf8").trim().split("\n").length;
    const recheckAgain = runRunner(["recheck"]);
    assert.equal(recheckAgain.status, 0);
    assert.match(recheckAgain.stdout, /already converged/);
    const callsAfterConverged = fs.readFileSync(callLog, "utf8").trim().split("\n").length;
    assert.equal(callsAfterConverged, callsBeforeConverged);

    // 6. sessions lists both review sessions
    const sessOut = runRunner(["sessions"]);
    assert.equal(sessOut.status, 0);
    assert.match(sessOut.stdout, /mock-thread-1/);
    assert.match(sessOut.stdout, /mock-thread-2/);
    assert.match(sessOut.stdout, /max_rounds_reached/);
    assert.match(sessOut.stdout, /converged/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
