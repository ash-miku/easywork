# easywork-mcp

easywork 研发 MCP server：把 Teambition / GitLab / Figma / 钉钉 / code review / 规范 commit 等研发能力封装为 **22 个原子工具**，通过 stdio 提供给任何支持 MCP 的 AI agent（Claude Code、Cursor、Codex、opencode 等）。

工具零流程耦合——每个工具独立可用，任务流程由 agent 自行编排。

## 工具总览

| 域         | 工具                                                                                                                     | 说明                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| teambition | `tb_login` / `tb_get_task` / `tb_add_task_comment` / `tb_update_task_status` / `tb_update_defect_reason`                 | 登录、任务查询、评论、状态流转、缺陷原因回写                                          |
| gitlab     | `gl_login` / `gl_merge_members` / `gl_create_mr` / `gl_get_mr` / `gl_list_commits` / `gl_mr_threads` / `gl_reply_thread` | 登录、可评审成员、创建/查询 MR、commit 列表、评审讨论拉取与回复                       |
| review     | `review_save_report` / `review_check_gate`                                                                               | code review 报告落盘（项目 `.yunqudev/reviews/`）+ commit 门禁预检                    |
| commit     | `commit_create`                                                                                                          | 按公司规范组装 commit message 并提交已暂存改动                                        |
| figma      | `figma_login` / `figma_to_code` / `figma_inspect` / `figma_export_image`                                                 | 登录、设计稿确定性转 React 代码（画板自动拆分）、逐节点视觉规格文本、节点渲染图片下载 |
| dingtalk   | `dingtalk_login` / `dingtalk_doc`                                                                                        | 登录、钉钉文档导出 Markdown                                                           |
| ops        | `deploy_queryx`                                                                                                          | SSH 到指定服务器重建 queryx 服务                                                      |

## 安装与接入

npm 包：`easywork-mcp`（Node ≥20），`npx -y easywork-mcp` 即可启动（`-y` 跳过 npx 的安装确认，stdio 下缺失会卡住；可加版本号如 `easywork-mcp@0.2.1` 锁定行为）。各宿主配置示例（**`EASYWORK_BROKER_URL` 为唯一必配 env**，见下文「首次使用」）：

**Claude Code**

```bash
claude mcp add easywork-mcp --env EASYWORK_BROKER_URL=http://<broker-host>:3001 -- npx -y easywork-mcp
```

**Cursor**（`~/.cursor/mcp.json`）

```json
{
  "mcpServers": {
    "easywork-mcp": {
      "command": "npx",
      "args": ["-y", "easywork-mcp"],
      "env": { "EASYWORK_BROKER_URL": "http://<broker-host>:3001" }
    }
  }
}
```

**Codex**（`~/.codex/config.toml`）

```toml
[mcp_servers.easywork-mcp]
command = "npx"
args = ["-y", "easywork-mcp"]
env = { EASYWORK_BROKER_URL = "http://<broker-host>:3001" }
```

**opencode**（`opencode.json`）

```json
{
  "mcp": {
    "easywork-mcp": {
      "type": "local",
      "command": ["npx", "-y", "easywork-mcp"],
      "env": { "EASYWORK_BROKER_URL": "http://<broker-host>:3001" }
    }
  }
}
```

**通用**：任何支持 stdio MCP server 的客户端，command = `npx -y easywork-mcp`，env 注入 `EASYWORK_BROKER_URL`。

> 注意：以「用户项目根」作为工作目录启动（stdio 宿主默认行为），工具依赖它定位 git 仓库。

## 首次使用

唯一的必配项是 **broker 地址**——配置 MCP server 时通过环境变量 `EASYWORK_BROKER_URL` 注入（指向 oauth broker 服务地址，值见公司内部文档《Teambition/GitLab/Figma/钉钉 oauth 鉴权文档》）。各平台 OAuth 应用 ID / GitLab apiBase 等全部由 broker 下发，**无需任何本地配置文件**。

各平台登录态全局共享于 `~/.easywork/user-token.json`（权限 600、自动刷新，登录一次长期有效）。对应工具返回鉴权失败时，让 agent 调对应 login 工具（会自动向 broker 取授权链接、打开浏览器完成 OAuth、token 自动落盘）：

- Teambition：`tb_login`
- GitLab：`gl_login`
- Figma：`figma_login`
- 钉钉：`dingtalk_login`

存储位置可用 `EASYWORK_HOME` 环境变量覆盖（CI/多环境隔离）。

## commit 门禁机制

`commit_create` 提交前强制校验最新 review 报告（`review_save_report` 落盘于项目 `.yunqudev/reviews/`）：

1. 报告存在（对 `git diff --cached` 做过 review）
2. `reviewedFiles` 覆盖全部 staged 文件
3. 无未解决的 P0/P1 问题
4. 前端项目需含 TDD 证据（`tdd.applied=true` + evidence）或豁免（`applied=false` + exemptReason）

`review_check_gate` 可在提交前预检同一套门禁（只查询不拦截）。

典型编排（agent 自主决策，非强制流程）：`tb_get_task` 拿需求 → 编码 → review 改动 → `review_save_report` → `commit_create` → `gl_merge_members` 选评审人 → `gl_create_mr` → `gl_mr_threads` / `gl_reply_thread` 处理评审意见 → `tb_update_task_status` / `tb_add_task_comment` 回写。

## Figma 设计稿还原

三个 figma 内容工具配合使用（agent 自主编排）：

- `figma_to_code`：确定性转 React 代码。传入节点是画布（CANVAS/SECTION）或含多个画板时按画板拆分，每个画板独立输出 .tsx + meta；黑盒组件附 childrenSummary（内部文本/子组件/节点总数）供判断是否误收大块内容。
- `figma_inspect`：读取视觉规格——画板清单 + 逐节点文本（相对坐标、尺寸、填充/描边色、圆角、间距、内边距、文字字号/字重/颜色），落盘 `.yunqudev/figma/<fileKey>/<nodeId>.spec.txt`。用于核对样式数值、排查设计稿笔误。
- `figma_export_image`：把节点渲染成图片下载到本地（`.yunqudev/figma/<fileKey>/<nodeId>.png`），直接查看整体布局与页面状态。

节点树缓存按 `fileKey` 共享落盘于项目 `.yunqudev/figma/<fileKey>/`（gitignore），避免重复拉取大文件。

## 开发

本包属于 [easywork](../../README.md) monorepo（pnpm workspace）。

```bash
pnpm install            # 仓库根安装
pnpm build              # esbuild 单产物：dist/index.js（sdk/zod external，其余内联）
pnpm test               # 单测（cli 层 + MCP 层 InMemoryTransport 测试）
pnpm verify             # build + typecheck + test
```

- 工具定义：`src/domains/*.ts`（zod schema + description）
- 工具执行体：`src/cli/scripts/*.ts`（导出核心函数，域工具进程内直接 import 调用）
- 域逻辑库：`packages/{teambition,gitlab,figma,dingtalk}`（workspace 依赖，构建时内联）
