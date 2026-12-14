# easywork

easywork 研发工具集 monorepo（pnpm workspace，Node ≥20，全包 ESM）。

## 结构

- `packages/teambition` `packages/gitlab` `packages/figma` `packages/dingtalk` — API 客户端库（零运行时依赖，无构建步骤，被 esbuild 直接引用源码）
- `apps/mcp` — **easywork-mcp**：研发 MCP server（stdio，20 个原子工具），发布到 npm（`npx -y easywork-mcp`）
- `apps/webhook` — GitLab MR 合并 → Teambition 任务状态联动服务（Fastify）
- `apps/teambition-oauth-server` — Teambition + GitLab OAuth token 兑换/刷新服务（MCP login 的 broker，独立部署）

## 常用命令

| 命令                        | 含义                                         |
| --------------------------- | -------------------------------------------- |
| `pnpm build`                | 构建 mcp + webhook + oauth-server            |
| `pnpm typecheck`            | 全包 `tsc --noEmit`                          |
| `pnpm test`                 | 全包测试                                     |
| `pnpm lint` / `pnpm format` | ESLint / Prettier                            |
| `pnpm verify`               | 构建类型检查测试 lint 格式化，发版前必须执行 |

## 发布

- `apps/mcp` → 公共 npm 包 `easywork-mcp`：bump `apps/mcp/package.json` 版本 → `git tag v<版本>` 并 push，由 GitHub Actions（`.github/workflows/publish-mcp.yml`，Trusted Publishing / OIDC）自动发布到 npmjs。**建议 npm 默认源优先使用官方源 `https://registry.npmjs.org/`**（npmmirror 为只读镜像，不能发布）；若因网络原因使用 npmmirror，发布后新版本可见性有同步延迟，可等镜像自动同步，或手动触发刷新（`curl -X PUT https://registry.npmmirror.com/easywork-mcp/sync`）。本机手动发布/验证时加 `--registry https://registry.npmjs.org/`
- `apps/webhook` / `apps/teambition-oauth-server`：esbuild 单文件 bundle + 各自 deploy 目录部署

## 凭证

- **用户侧（MCP）**：配置 MCP server 时注入 `EASYWORK_BROKER_URL` env（唯一必配项）；各平台 OAuth 应用 ID 等由 broker 下发，无需本地配置文件。OAuth 免登，登录态存 `~/.easywork/user-token.json`（各宿主 agent 调 `tb_login` / `gl_login` / `figma_login` / `dingtalk_login` 工具触发浏览器授权）
- **服务侧（webhook / oauth-server）**：`~/.easywork/secrets.json` 或 `EASYWORK_CONFIG` 环境变量（见各 app README）
