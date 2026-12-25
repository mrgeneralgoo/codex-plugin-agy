// Resolve and invoke the Codex CLI (`codex -a never exec`) for the Antigravity plugin.
//
// Everything here shells out to the local `codex` binary using codex-cli 0.180+
// conventions (`-a never` before `exec`, `-C`/`-s`/`-m`/`--effort` before
// `review`/`resume`, and `--json` + `-o <file>` for reliable thread_id capture
// alongside clean final Markdown output).
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Resolve the codex binary. Honours CODEX_BIN, then PATH, then common
 * install locations. Returns the command string to spawn.
 */
export function resolveCodexBin() {
  const override = process.env.CODEX_BIN?.trim();
  if (override) {
    return override;
  }
  const probe = spawnSync(process.platform === "win32" ? "where" : "which", ["codex"], {
    encoding: "utf8"
  });
  if (probe.status === 0 && probe.stdout.trim()) {
    return "codex";
  }
  const candidates = [
    path.join(os.homedir(), ".local", "bin", "codex"),
    "/usr/local/bin/codex",
    "/opt/homebrew/bin/codex"
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return "codex";
}

/** @returns {{ available: boolean, version: string|null, detail: string }} */
export function codexVersion() {
  const bin = resolveCodexBin();
  const result = spawnSync(bin, ["--version"], { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    return {
      available: false,
      version: null,
      detail: result.error ? String(result.error.message) : (result.stderr || "codex --version failed").trim()
    };
  }
  return { available: true, version: result.stdout.trim(), detail: result.stdout.trim() };
}

/**
 * Check Codex auth via `codex login status`.
 * @returns {{ loggedIn: boolean, detail: string }}
 */
export function codexAuthStatus() {
  const bin = resolveCodexBin();
  const result = spawnSync(bin, ["login", "status"], { encoding: "utf8" });
  const out = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  if (result.status === 0 && /logged in/i.test(out)) {
    return { loggedIn: true, detail: out || "Logged in" };
  }
  return { loggedIn: false, detail: out || "Not logged in" };
}

/**
 * Extract the Codex `thread_id` (session ID) from JSONL output or stderr banner.
 * @param {string} text
 * @returns {string|null}
 */
export function extractThreadIdFromJsonl(text) {
  if (!text) return null;
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    try {
      const event = JSON.parse(line);
      if (typeof event?.thread_id === "string" && event.thread_id.trim()) {
        return event.thread_id.trim();
      }
    } catch {
      /* ignore non-JSON lines */
    }
  }
  const banner = /^\s*session id:\s*([0-9a-f-]{8,})\s*$/im.exec(String(text));
  return banner ? banner[1] : null;
}

/**
 * Fallback extractor for final `agent_message` text from `--json` JSONL output
 * when `-o <file>` was not written.
 * @param {string} text
 * @returns {string}
 */
export function extractAgentMessagesFromJsonl(text) {
  if (!text) return "";
  const messages = [];
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    try {
      const event = JSON.parse(line);
      if (
        event?.type === "item.completed" &&
        event?.item?.type === "agent_message" &&
        typeof event?.item?.text === "string" &&
        event.item.text.trim()
      ) {
        messages.push(event.item.text);
      }
    } catch {
      /* ignore non-JSON lines */
    }
  }
  return messages.join("\n\n").trim();
}

/**
 * Build the argv for a `codex -a never exec` invocation.
 * @param {object} o
 * @param {"exec"|"review"|"resume"} o.kind
 * @param {string} [o.cwd]
 * @param {string|null} [o.prompt]
 * @param {string|null} [o.model]
 * @param {string|null} [o.effort]
 * @param {"read-only"|"workspace-write"|"danger-full-access"} [o.sandbox]
 * @param {string|null} [o.outputFile]
 * @param {boolean} [o.json]
 * @param {string|null} [o.sessionId]
 * @param {boolean} [o.resumeLast]
 * @param {string|null} [o.base]
 * @param {boolean} [o.uncommitted]
 * @param {boolean} [o.skipGitCheck]
 * @returns {string[]}
 */
export function buildCodexArgs(o) {
  const effectiveKind =
    o.kind === "resume" || (o.kind === "exec" && (o.sessionId || o.resumeLast))
      ? "resume"
      : o.kind;

  // Top-level `-a never` must precede `exec` so headless runs never inherit
  // an interactive `approval_policy = "on-request"` from user config.
  const args = ["-a", "never", "exec"];

  // Shared `codex exec` options must precede subcommands (`review` / `resume`),
  // because `codex exec resume` and `codex exec review` reject `-C` / `-s` after
  // the subcommand name.
  if (o.cwd) {
    args.push("-C", o.cwd);
  }
  args.push("-s", effectiveKind === "review" ? "read-only" : (o.sandbox ?? "read-only"));
  if (o.model) {
    args.push("-m", o.model);
  }
  if (o.effort) {
    args.push("--effort", o.effort);
  }
  if (o.skipGitCheck) {
    args.push("--skip-git-repo-check");
  }

  if (effectiveKind === "review") {
    args.push("review");
    if (o.json) {
      args.push("--json");
    }
    if (o.outputFile) {
      args.push("-o", o.outputFile);
    }
    if (o.prompt && o.prompt.trim()) {
      // `codex exec review` rejects combining [PROMPT] with `--base` or `--uncommitted`.
      if (o.prompt.startsWith("-")) args.push("--");
      args.push(o.prompt);
    } else if (o.base) {
      args.push("--base", o.base);
    } else if (o.uncommitted !== false) {
      args.push("--uncommitted");
    }
    return args;
  }

  if (effectiveKind === "resume") {
    args.push("resume");
    if (o.json) {
      args.push("--json");
    }
    if (o.outputFile) {
      args.push("-o", o.outputFile);
    }
    if (o.sessionId) {
      args.push(o.sessionId);
    } else {
      args.push("--last");
    }
    if (o.prompt && o.prompt.trim()) {
      if (o.prompt.startsWith("-")) args.push("--");
      args.push(o.prompt);
    }
    return args;
  }

  // Fresh `codex exec` task
  if (o.json) {
    args.push("--json");
  }
  if (o.outputFile) {
    args.push("-o", o.outputFile);
  }
  if (o.prompt && o.prompt.trim()) {
    if (o.prompt.startsWith("-")) args.push("--");
    args.push(o.prompt);
  }
  return args;
}

/**
 * Run codex synchronously, capturing raw stdout and stderr.
 * @returns {{ code: number, stdout: string, stderr: string }}
 */
export function runCodexSync(args, { cwd, timeoutMs } = {}) {
  const bin = resolveCodexBin();
  const result = spawnSync(bin, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs
  });
  return {
    code: result.status ?? (result.signal ? 124 : 1),
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? (result.error ? String(result.error.message) : "")
  };
}

/**
 * Run codex synchronously with `--json` + `-o <tmpFile>` so both the thread
 * `sessionId` and the clean final Markdown message are captured reliably.
 * @param {object} argOpts
 * @param {{ cwd?: string, timeoutMs?: number }} [opts]
 * @returns {{ code: number, message: string, sessionId: string|null, rawStdout: string, stderr: string }}
 */
export function runCodexCaptured(argOpts, { cwd, timeoutMs } = {}) {
  const tmpOut = path.join(
    os.tmpdir(),
    `codex-out-${process.pid}-${crypto.randomBytes(4).toString("hex")}.txt`
  );
  const args = buildCodexArgs({ ...argOpts, json: true, outputFile: tmpOut });
  try {
    const res = runCodexSync(args, { cwd: cwd ?? argOpts.cwd, timeoutMs });
    const sessionId =
      extractThreadIdFromJsonl(res.stdout) ||
      extractThreadIdFromJsonl(res.stderr) ||
      argOpts.sessionId ||
      null;

    let message = "";
    if (fs.existsSync(tmpOut)) {
      message = fs.readFileSync(tmpOut, "utf8").trim();
    }
    if (!message) {
      message = extractAgentMessagesFromJsonl(res.stdout);
    }
    if (!message && res.code === 0 && res.stdout && !res.stdout.trimStart().startsWith("{")) {
      message = res.stdout.trim();
    }
    return {
      code: res.code,
      message,
      sessionId,
      rawStdout: res.stdout,
      stderr: res.stderr
    };
  } finally {
    try {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    } catch {
      /* ignore cleanup error */
    }
  }
}

/**
 * Spawn codex with stdout+stderr streamed to a log file. Used by background jobs.
 * Resolves when the process exits.
 * @returns {Promise<number>} exit code
 */
export function runCodexToLog(args, { cwd, logPath, onSpawn } = {}) {
  return new Promise((resolve) => {
    const bin = resolveCodexBin();
    const out = fs.openSync(logPath, "a");
    let fdClosed = false;
    const closeOut = () => {
      if (!fdClosed) {
        fdClosed = true;
        fs.closeSync(out);
      }
    };
    const child = spawn(bin, args, { cwd, stdio: ["ignore", out, out] });
    if (onSpawn) onSpawn(child);
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      closeOut();
      resolve(code);
    };
    child.on("error", (err) => {
      closeOut();
      fs.appendFileSync(logPath, `\n[codex-runner] spawn error: ${err.message}\n`);
      finish(127);
    });
    child.on("close", (code) => {
      finish(code ?? 1);
    });
  });
}
