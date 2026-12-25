# Codex Bridge for Antigravity (`mrgeneralgoo/codex-plugin-agy`)

将本机 **OpenAI Codex CLI**（`codex-cli 0.180+`）与 **Google Antigravity** 深度联动，构建**可控、可收敛的交互式 Code Review 闭环**，并支持对抗式架构评审与独立任务委派。

## 为什么做收敛式交互 CR？

传统的“单向传声筒”或“无约束多轮复审”在实战中有两个痛点：
1. **缺少上下文甄别**：只原样吐出 Codex 报告而不让 Antigravity 结合上下文核验，误报与真 Bug 混在一起；
2. **复审无限发散（Moving Goalposts）**：修完第 1 轮问题后重跑全量 CR，模型容易对未改动代码不断提出新命名、新风格或重构意见，永远无法收敛。

本插件通过 **3 阶段工作流 + 4 道硬闸门** 解决这两个问题：

1. **Stage 1 — Codex 只读初审（Round 1）**：
   调用 `codex -a never exec -C <cwd> -s read-only review`（通过 `--json` + `-o` 同时提取纯净 Markdown 报告与精确 `sessionId`），在本地 `${CODEX_HOME:-~/.codex}/antigravity-plugin/reviews/` 创建跟踪会话（默认上限 `3` 轮）。若无 `[P0]`/`[P1]` 阻塞项，立即 `close-review` 结束。
2. **Stage 2 — Antigravity 交叉核验分流（Triage）**：
   完整保留 Codex 原始意见，同时结合仓库上下文将每条意见分为 **确认修复（`[P0]/[P1]`）**、**上下文误报/有意设计（准备申诉）** 与 **非阻塞可选（`[P2]`）**；普通 CR 请求默认暂停等待用户确认后再修改代码。
3. **Stage 3 — 范围锁定同会话复审（`recheck`, Round 2..3）**：
   调用 `codex -a never exec -C <cwd> -s read-only resume <sessionId>` 精确续接初审会话，注入严格收敛指令：
   - **只核销既有未关闭 `[P0]`/`[P1]` 项**（`[RESOLVED]` / `[ACCEPTED_RATIONALE]` / `[UNRESOLVED]`）；
   - **仅在修复补丁实际改动的行上检查是否引入新 `[P0]`/`[P1]` 回归**，严禁对未改动代码发散或新增风格/重构/`[P2]` 建议；
   - **显式裁决收敛**：末尾输出 `VERDICT: APPROVED` 时自动标记 `converged` 闭环；
   - **硬轮次熔断（Max Rounds = 3）**：达到“1 次初审 + 2 次复审”上限后由代码层硬拦截（退出码 `2`），汇总剩余分歧交由人工拍板（除非显式传入 `--force`）。

## Antigravity 技能与子代理

本插件刻意收敛为 **4 个带 `codex` 前缀的防冲突 Skill** + **1 个轻量自包含 Subagent**，避免污染全局 `/` 斜杠菜单并节省 Customization Token 预算：

| 入口 | 类型 | 职责 |
|---|---|---|
| `/codex-review` | Skill | 核心交互式 CR 闭环（初审 → 交叉核验 → 复审收敛） |
| `/codex-recheck` | Skill | 快捷复审入口：携带修复/申诉说明续接同一会话做范围锁定复核 |
| `/codex-adversarial` | Skill | 对抗式设计/架构评审（挑战假设、竞态、回滚与失败边界） |
| `/codex` | Skill | 环境自检（`setup`）、任务委派（`task`）、后台任务（`status`/`result`/`cancel`）、CR 会话管理（`sessions`/`close-review`） |
| `codex-rescue` | Subagent | 单次工具调用转发独立调试/编码任务给 Codex CLI |

## 安装方式（推荐软链，本地修改即时生效）

### 前置条件

- **OpenAI Codex CLI**（`codex-cli 0.180+`）：`npm install -g @openai/codex`，并完成 `codex login`
- **Node.js 18.18+**（运行单元测试需 Node 20+，零第三方依赖）
- **Google Antigravity**（App / IDE / `agy` CLI）

### 安装到全局 Antigravity 插件目录

```bash
git clone git@github.com:mrgeneralgoo/codex-plugin-agy.git ~/Developer/codex-plugin-agy
mkdir -p ~/.gemini/config/plugins
ln -sfn ~/Developer/codex-plugin-agy/plugins/codex ~/.gemini/config/plugins/codex
```

安装后在 Antigravity 中直接输入 `/codex setup` 验证连通性，或运行 `/codex-review` 开始一次交互式 CR。

## Runner CLI 速查

所有技能共享同一个宿主机无关入口 `plugins/codex/scripts/codex-runner.mjs`：

```bash
RUNNER=~/.gemini/config/plugins/codex/scripts/codex-runner.mjs

# 1. 环境与登录自检
node "$RUNNER" setup

# 2. 初审（未提交变更 / 对比分支 / 带关注点 / 对抗式评审）
node "$RUNNER" review
node "$RUNNER" review --base main --effort high
node "$RUNNER" review --effort medium "重点检查并发竞态与错误回滚"
node "$RUNNER" adversarial-review --base main

# 3. 范围锁定复审（自动匹配当前仓库最近 open 会话，或显式指定 --review）
node "$RUNNER" recheck --notes "#1 已修复 auth.ts:48 空指针并通过单测; #2 为单线程上层保证，无需加锁"
node "$RUNNER" recheck --review <review-id> --notes "..."

# 4. 查看/关闭 CR 会话
node "$RUNNER" sessions [--all]
node "$RUNNER" close-review [review-id] --reason "clean initial pass"

# 5. 独立任务委派与后台任务管理
node "$RUNNER" task [--write] [--background] [--session <sid>|--resume|--fresh] "<任务说明>"
node "$RUNNER" status [job-id] [--all]
node "$RUNNER" result [job-id]
node "$RUNNER" cancel [job-id]
```

## 本地测试

零外部依赖，直接使用 Node 内置测试运行器：

```bash
npm test
```

## 目录结构

```text
package.json                           # 零依赖 test 脚本入口
tests/codex-runner.test.mjs            # 参数构造、收敛状态机、3 轮熔断与伪 CLI 端到端测试
plugins/codex/
  plugin.json                          # Antigravity 插件 Manifest（含 3 个快捷提示词）
  README.md                            # 插件详情页说明
  assets/logo.svg                      # 插件图标
  agents/codex-rescue.md               # 轻量任务委派 Subagent
  skills/
    codex-review/SKILL.md              # /codex-review
    codex-recheck/SKILL.md             # /codex-recheck
    codex-adversarial/SKILL.md         # /codex-adversarial
    codex/SKILL.md                     # /codex
  scripts/
    codex-runner.mjs                   # 主 Runner
    lib/{codex,git,jobs,reviews}.mjs   # CLI 封装、Git 范围与变更快照、后台任务、CR 收敛状态库
```

## License

MIT — see [LICENSE](LICENSE).
