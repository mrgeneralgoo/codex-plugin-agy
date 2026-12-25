---
name: codex-review
description: >-
  Run an interactive, convergent code review (CR) with the local OpenAI Codex CLI
  from inside Antigravity. Use for /codex-review or when the user asks to "用 Codex 做 CR",
  "review with Codex", "让 Codex 审一下代码", or get a Codex second-opinion CR on local
  working-tree or branch changes. Do not use for non-code knowledge-base note reviews (use pkm-review).
---

# Codex Convergent Interactive Code Review (`/codex-review`)

Run a **3-stage interactive, strictly convergent CR loop** combining OpenAI Codex's independent review with Antigravity's codebase context and fix capability.

## Resolve the Runner

Resolve [scripts/codex-runner.mjs](../../scripts/codex-runner.mjs) relative to this `SKILL.md`, or fall back in order:

```bash
RUNNER=".agents/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER=".agent/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER="_agents/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER="_agent/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER="$HOME/.gemini/config/plugins/codex/scripts/codex-runner.mjs"
```

## 3-Stage Convergent CR Protocol

### Stage 1 — Codex Initial Review (Round 1 Baseline)

1. Run read-only initial review:
   ```bash
   node "$RUNNER" review [flags] [optional focus]
   ```
   Supported flags: `--base <ref>`, `--scope auto|working-tree|branch`, `--model <name>`, `--effort low|medium|high|xhigh`, `--max-rounds <n>` (default `3`), `--background`.
   - Use `--background` for very large diffs or when the user asks to run asynchronously; fetch with `node "$RUNNER" status <job-id>` and `node "$RUNNER" result <job-id>`.
   - If Codex is missing or unauthenticated, stop and tell the user to run `node "$RUNNER" setup`.
2. **Present Codex's original findings faithfully** — preserve every `[P0]` / `[P1]` / `[P2]` tag, `file:line` citation, and the `Review ID` / `Codex Session ID` / `Round 1 / 3` footer. Never hide or dilute Codex's critique.
3. **Fast-Exit on Clean Pass**: If Codex reports **zero `[P0]`/`[P1]` blocking issues** (clean diff or optional `[P2]` nits only), immediately close the session:
   ```bash
   node "$RUNNER" close-review <review-id> --reason "clean initial pass"
   ```
   Summarize any optional `[P2]` suggestions briefly and stop — do not trigger unnecessary rounds.

### Stage 2 — Antigravity Cross-Verification & Triage

When Round 1 reports findings, **do not act as a mute pass-through and do not blindly edit code**:

1. Read the cited `file:line` code and relevant callers/context yourself.
2. Present a compact **Cross-Verification Triage Table** classifying each finding:
   - **Confirmed Fix (`[P0]`/`[P1]`)**: Genuine defect; briefly state the planned fix.
   - **Disputed / By Design**: False positive or intentional tradeoff given context Codex lacked; cite concrete code/requirement evidence to send back in `recheck`.
   - **Optional / Skip (`[P2]`)**: Non-blocking suggestion; ignored by default unless the user asks to include it.
3. **Human-in-the-Loop Gate**:
   - If the user only asked for a CR (e.g. `/codex-review` or “帮我用 Codex 做个 CR”), **pause here** and ask the user to confirm which items to fix/rebut before editing any files.
   - If the user explicitly asked for an end-to-end fix-and-verify loop (e.g. “让 Codex CR 并把确认的问题修好复审通过”), proceed directly to Stage 3 for unambiguous confirmed `[P0]`/`[P1]` fixes (still pause on ambiguous breaking/architectural choices).

### Stage 3 — Fix / Rebuttal + Scope-Locked Recheck (Round 2..3)

1. Apply the confirmed fixes and run relevant local tests/checks.
2. Invoke **`recheck`** on the **exact same Review ID / Codex session**:
   ```bash
   node "$RUNNER" recheck --review <review-id> --notes "<structured per-item summary: #1 fixed in path:line (...); #2 by-design because (...)>"
   ```
3. **Convergence Rules (Strictly Enforced)**:
   - `recheck` locks Codex strictly to verifying prior open `[P0]`/`[P1]` items (`[RESOLVED]` / `[ACCEPTED_RATIONALE]` / `[UNRESOLVED]`) plus checking **only** lines changed by the fix for `[NEW-REGRESSION P0/P1]`.
   - **`VERDICT: APPROVED`** → Session marks `converged`. Stop immediately and report closure.
   - **`VERDICT: CHANGES_REQUESTED` at Round 2** → Triage remaining `UNRESOLVED` / `NEW-REGRESSION` items and perform at most one final fix + Round 3 `recheck`.
   - **Round `3 / 3` (`max_rounds_reached` or exit code `2`)** → Hard circuit-breaker reached. **Never auto-loop further** and never pass `--force` unless the user explicitly demands an extra round. Summarize remaining disagreements clearly for the user to make the final call.
