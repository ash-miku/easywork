# easywork — AGENTS.md

请始终用中文回答。

## Monorepo 结构

- **pnpm workspace**（`pnpm@9.7.0`），Node ≥20，全包 ESM（`"type": "module"`）
- `packages/{teambition,gitlab,figma,dingtalk}` — API 客户端库：**零运行时依赖、无构建步骤**（发布时被 apps 的 esbuild 内联，不发 npm）
- `apps/mcp` — `easywork-mcp`：研发 MCP server（stdio，20 个原子工具），发布公共 npm
- `apps/webhook` — Fastify 服务：GitLab MR 合并 → Teambition 状态联动
- `apps/teambition-oauth-server` — OAuth broker：token 兑换/刷新（MCP login 前置，独立部署）

## 关键命令

| 命令             | 含义                                                    |
| ---------------- | ------------------------------------------------------- |
| `pnpm build`     | 构建 mcp + webhook + oauth-server                       |
| `pnpm typecheck` | `pnpm -r exec tsc --noEmit`（全包）                     |
| `pnpm test`      | `pnpm -r test`（全包）                                  |
| `pnpm lint`      | ESLint 扁平配置，忽略 `dist/`                           |
| `pnpm format`    | Prettier（singleQuote, noSemi, printWidth 100）         |
| `pnpm verify`    | 构建 + 类型检查 + 测试 + lint + 格式化 — 发版前必须执行 |

## 架构约定（重要）

- **apps/mcp 的工具是原子工具**：每个工具独立可用、显式传参、不依赖任务目录元数据（旧 yq-workflow 的 `.yunqudev/workflow/<tbId>/` 状态机机制已废弃）。唯一的本地工件是项目级 `.yunqudev/reviews/`（review 报告，`review_save_report` 写、`commit_create` 门禁读）。
- **工具 description 必须自洽**：纯能力描述 + 相邻工具组合提示；严禁出现「步骤 / auto / 标记 done / progress」等流程状态机术语——流程由宿主 agent 自行编排。
- **git 命令必须固定在用户项目根执行**（`resolveProjectRoot()`，受 `YQ_PROJECT_ROOT` 注入 + `.git` 向上查找兜底），不得依赖进程 cwd。
- **CLI 层 stdout 只输出结果**、过程信息走 stderr（MCP 协议占用 stdout；脚本核心函数仅 console.error 过程信息，结果以返回值交给域层）。
- packages 无构建产物：改 `packages/*/src` 后无需单独构建，apps 的 esbuild 直接吃源码。

## 构建与发布注意事项

- 所有 `dist/` 均不入库（gitignore）。**禁止手改 `dist/`** — 始终 `pnpm build` 重新生成。
- `apps/mcp` 构建：esbuild 单产物 `dist/index.js`（external `@modelcontextprotocol/sdk` + `zod`，其余含 workspace 包与 CLI 脚本核心全部内联；域工具进程内直接 import 脚本导出的核心函数，无子进程）。
- npm 发布：**不要本地 `npm publish`**。由 GitHub Actions（`.github/workflows/publish-mcp.yml`）在推送 `v*` tag 时自动发布（npm trusted publishing / OIDC，无需本地登录态）。发布流程：改 `apps/mcp/package.json` 版本 → 提交 push → `git tag v<版本> && git push origin v<版本>`。
- webhook 构建：esbuild 单文件 `dist/server.bundle.js`（createRequire banner）。oauth-server 同型。
- 完整健康检查：`pnpm --filter easywork-mcp verify`。

## 凭证配置

- **应用鉴权配置（不在代码里）**：唯一必配项是 broker 地址，由用户配置 MCP server 时注入 `EASYWORK_BROKER_URL` env（`@easywork/shared` 的 `resolveBrokerUrl()` 解析：env → user-token.json 残留 → 旧 config.json 兜底）。各平台 OAuth 应用 ID/apiBase 等由 oauth-server 的 `GET /auth/:platform/authorize` 端点拼入授权链接下发（orgId 随 `/auth/exchange`、gitlab apiBase 随 `/auth/gitlab/exchange` 下发并落盘 token 文件），**用户无需任何本地配置文件**。服务侧真机密（APP_SECRET 类）只在 oauth-server 的 env。公开 SaaS 域名（open.teambition.com / figma.com / api.dingtalk.com）非机密，留在代码。
- **用户侧（MCP）**：OAuth 免登。登录态 `~/.easywork/user-token.json`（权限 600，各平台段同居一文件，token 自动刷新）。路径由 `@easywork/shared` 统一约定：`EASYWORK_HOME` env 覆盖 → 默认 `~/.easywork`（不读旧 `~/.yq-workflow`，旧用户需重新 login 一次）。
- **服务侧（webhook / oauth-server）**：`~/.easywork/secrets.json` 或 `EASYWORK_CONFIG` 环境变量（**不兼容旧 `YQ_WORKFLOW_CONFIG` / `GW_CONFIG` / `~/.yq-workflow/secrets.json`，旧部署 env 必须切换**）。**APP_SECRET 类真机密只存在于服务器 env（broker 的 TB_APP_SECRET/GITLAB_APP_SECRET 等），代码与文档均不落盘**。注意：oauth-server 的 `GITLAB_API_BASE` 新版起无代码默认值，部署 env 必须显式配置。webhook 需要 `teambition.{APP_ID,APP_SECRET,ORG_ID,OPERATOR_ID}` + `gitlab.{TOKEN,API_BASE,webhookSecret}`（见各 app README）。
- 本地覆盖（已 gitignore）：`**/secrets.local.json`、`**/config.local.json`。

## 代码规范

- 所有源码为 `.ts`（无 `.js`/`.mjs` 源码文件）。函数签名需写 JSDoc。
- ESLint + Prettier 必须在提交前通过 — 执行 `pnpm verify` 统一检查。
- mcp 发版流程见「构建与发布注意事项」：版本号 + tag 触发 CI，本地不 publish。
