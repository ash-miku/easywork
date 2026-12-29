# easywork-mcp

easywork 研发 MCP server：把 Teambition / GitLab / Figma / 钉钉 / code review / 规范 commit 等研发能力封装为 **40 个原子工具**，以 stdio 传输提供给任何支持 MCP 的 AI agent（Claude Code、Cursor、Codex、opencode 等）。

工具零流程耦合——每个工具独立可用，任务流程由 agent 自行编排。

## 工具总览

| 域         | 工具                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| teambition | `tb_login` / `tb_list_my_projects` / `tb_resolve_user_id` / `tb_get_task` / `tb_search_sprints` / `tb_query_tasks` / `tb_create_task` / `tb_download_task_files` / `tb_get_task_comments` / `tb_download_comment_files` / `tb_add_task_comment` / `tb_update_task_status` / `tb_update_task` / `tb_update_task_executor` / `tb_update_defect_reason` / `tb_list_testplans` / `tb_get_testplan_cases` / `tb_create_testplan_group` / `tb_create_testcase` / `tb_update_testcase_status` / `tb_add_testcase_comment` / `tb_link_testcase_defect` | 登录、我的项目（自然语言入口）、姓名→userId（供评论 @）、任务查询、迭代搜索、TQL 任务列表（按迭代/类型/执行人等批量圈选，支持只查我名下）、创建任务/缺陷、富文本正文（markdown）与附件直链、评论拉取（富文本转 markdown）、评论区附件直链、发评论（支持 `files[].filePath` 本地附件直传）、状态流转、任务标题/备注更新（按需局部更新、markdown 自动富文本渲染并回查校验）、执行人修改（支持 `"me"`/userId/姓名/清空并回查校验）、缺陷原因回写、测试计划与执行用例查询/建分组/建用例/状态流转/纯文本评论/缺陷关联 |
| gitlab     | `gl_login` / `gl_merge_members` / `gl_create_mr` / `gl_get_mr` / `gl_update_mr` / `gl_list_mrs` / `gl_list_commits` / `gl_mr_threads` / `gl_reply_thread`                                                                                                                                                                                                                                                                                                                                                                                      | 登录、可评审成员、创建/查询/更新/列出 MR（支持修改标题/描述/指派人/评审人/分支/squash/标签/状态）、commit 列表、评审讨论拉取与回复                                                                                                                                                                                                                                                                                                                                                                               |
| review     | `review_check_report`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 对 code review 报告做 commit 门禁纯校验（只校验入参，不落盘不执行 git）                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| figma      | `figma_login` / `figma_analyze` / `figma_to_code` / `figma_inspect` / `figma_export_image`                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 登录、原型分析（需求澄清）、设计稿确定性转 React 代码（画板自动拆分）、逐节点视觉规格文本、节点渲染图片                                                                                                                                                                                                                                                                                                                                                                                                          |
| dingtalk   | `dingtalk_login` / `dingtalk_doc`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 登录、钉钉文档导出 Markdown                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ops        | `deploy_queryx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | SSH 到指定服务器重建 queryx 服务                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## 安装与接入

### 本地安装（推荐）：全局安装 + bin 直启

npm 包：`easywork-mcp`（Node ≥20），**`EASYWORK_BROKER_URL` 为唯一必配 env**（见下文「首次使用」）。

```bash
npm i -g easywork-mcp   # 一次性联网安装；升级/锁版本用 npm i -g easywork-mcp@<version>
```

优先用各宿主的标准 CLI 注册（`"$(which easywork-mcp)"` 会把绝对路径写进宿主配置，规避 nvm 等版本管理器的 bin 目录不在 GUI 宿主进程 PATH 里的问题）：

**Claude Code**

```bash
claude mcp add easywork-mcp --env EASYWORK_BROKER_URL=http://<broker-host>:3001 -- "$(which easywork-mcp)"
```

**Codex**（写入 `~/.codex/config.toml`）

```bash
codex mcp add easywork-mcp --env EASYWORK_BROKER_URL=http://<broker-host>:3001 -- "$(which easywork-mcp)"
```

**Cursor**（`~/.cursor/mcp.json`）

```json
{
  "mcpServers": {
    "easywork-mcp": {
      "command": "/absolute/path/to/bin/easywork-mcp",
      "env": { "EASYWORK_BROKER_URL": "http://<broker-host>:3001" }
    }
  }
}
```

**opencode**（`opencode.json`）

```json
{
  "mcp": {
    "easywork-mcp": {
      "type": "local",
      "command": ["/absolute/path/to/bin/easywork-mcp"],
      "env": { "EASYWORK_BROKER_URL": "http://<broker-host>:3001" }
    }
  }
}
```

**通用**：任何支持 stdio MCP server 的客户端，command = 本机 `easywork-mcp` bin 绝对路径，env 注入 `EASYWORK_BROKER_URL`。

> 新版提示：启动后后台检查一次 npm registry（带超时、失败静默、绝不阻塞连接），有新版时在 stderr 打印升级命令；每 6 小时至多真实请求一次（状态存 `<easyworkHome>/update-check.json`）。CI 环境或 `EASYWORK_SKIP_UPDATE_CHECK=1` 时跳过。

### 快速试用：npx 免安装（本地 stdio）

```bash
npx -y easywork-mcp     # -y 跳过安装确认；建议锁版本如 easywork-mcp@1.0.0
```

仅当宿主进程能直连 `registry.npmjs.org` 时可用——npx 每次启动都校验 registry 包元数据，宿主 sandbox / 受限网络下会在 MCP initialize 前退出（报错走 stderr 多数宿主不显示，宿主侧只见 `connection closed: initialize response`；本地 npx 缓存里有包内容也救不了，缺的是元数据）。企业内网 / sandbox 宿主一律用本地安装。

## 首次使用

唯一的必配项是 **broker 地址**——配置 MCP server 时通过环境变量 `EASYWORK_BROKER_URL` 注入（指向 oauth broker 服务地址，值见公司内部文档《Teambition/GitLab/Figma/钉钉 oauth 鉴权文档》）。各平台 OAuth 应用 ID / GitLab apiBase 等全部由 broker 下发，**无需任何本地配置文件**。

各平台登录态全局共享于 `~/.easywork/user-token.json`（权限 600、自动刷新，登录一次长期有效）。对应工具返回鉴权失败时，让 agent 调对应 login 工具（会自动向 broker 取授权链接、打开浏览器完成 OAuth、token 自动落盘）：

- Teambition：`tb_login`
- GitLab：`gl_login`
- Figma：`figma_login`
- 钉钉：`dingtalk_login`

存储位置可用 `EASYWORK_HOME` 环境变量覆盖（CI/多环境隔离）。

## commit 门禁

提交前须满足（用 `review_check_report` 校验，工具只校验入参报告）：

1. review 报告已由调用方写入项目 `.yunqudev/reviews/`（对 staged 改动做过 review）
2. `reviewedFiles` 覆盖全部 staged 文件
3. 无未解决的 P0/P1 问题
4. 前端项目需含 TDD 证据（`tdd.applied=true` + evidence）或豁免（`applied=false` + exemptReason）

git 提交（git commit）与 message 组装均由调用方执行：格式为 `<emoji> <type>: <ticket> <subject>`（`dev`→✨ / `fix`→🐛）+ 可选 body 与 footer（含 `TB-LINK: <taskLink>`），由项目 husky + commit-msg lint 兜底校验。

典型编排（agent 自主决策，非强制流程）：`tb_get_task` 拿需求 → 编码 → review 改动 → 报告写入 `.yunqudev/reviews/` → `review_check_report` 校验 → 组装 message 并 `git commit` → `gl_merge_members` 选评审人 → `gl_create_mr`（标题含任务短编号，多任务空格分隔）→ `gl_mr_threads` / `gl_reply_thread` 处理评审意见 → 逐任务 `tb_add_task_comment` 留痕（@ 合并人的 userId 用 `tb_resolve_user_id` 解析）→ `tb_update_task_status` 流转「阻塞」（MR 合并后 webhook 按标题短编号自动再流转）。

批量缺陷修复（一句自然语言起步，无需任务短编号）：`tb_list_my_projects` 定位项目（含短编号前缀）→ `tb_search_sprints` 按迭代名（610/6.1.0 均可）拿迭代 id → `tb_query_tasks` 用 TQL（`sprintId = <id> AND isDone = false AND sfcId = <缺陷类型>`）+ `onlyMine` + `statuses`（如 `待处理,修复中,重新打开`，按流程节点名精确过滤，避免混入流转后未关闭任务）圈选我名下待修缺陷 → agent 按「改动面」分组（同根因一组，或同一页面/Modal/Drawer/组件一组——样式与逻辑问题可混合；勿按功能模块分——粒度太大）→ 多组时每组开 `git worktree` 并行隔离（`git worktree add ../<项目名>-<主tbId> -b fix-<迭代版本>-<主tbId> origin/release-<迭代版本>`，分支遵循 `<type>-<迭代版本>-<短编号>` 规范），各组独立完成 修复 + 单 commit + 单 MR（标题含全部短编号，合并后 webhook 批量自动流转），单组直接当前工作区完成；跨仓库改动面（前端/后端/parsers）仍是一组——每仓库各一 worktree 一 MR，标题同批短编号，按依赖顺序合并，收尾评论汇总各仓库 MR 链接 → 逐任务 `tb_add_task_comment` 留痕、`tb_update_defect_reason` 同组共用一段根因文案。完整编排见 orchestration://guide 第 7 节。

## 测试计划与执行用例联动

用于按 Teambition 测试计划拉取执行用例、自动化/手工验证后回写用例状态、提缺陷附截图并关联用例（完整编排见 `orchestration://guide` 第 8 节）：

- `tb_list_testplans`：按项目 ID 或项目短编号前缀列出测试计划（支持 `q` 模糊过滤、`includeSuspended`）。
- `tb_get_testplan_cases`：自动翻页拉取计划内执行用例（保留前置条件、测试步骤/预期、模块分组路径、中文工作流状态名与自定义字段），支持按 `module`、`statuses`、`executorId`（传 `"me"` 查自己）、`caseIds` 过滤；`includeLinks` 默认 `false`（避免大计划 N+1），设为 `true` 并发拉取关联缺陷。
- `tb_create_testplan_group`：在测试计划下创建一级或多级子分组（`parentId`），默认 `reuseExisting=true` 同父级同名自动复用。
- `tb_create_testcase`：在项目或指定测试计划（`testplanId`）中创建测试用例，支持 `commongroupId`、前置条件、结构化步骤（`desc`/`expected`）、优先级（`0~3` / `P0~P3`）与 `executorId="me"`。
- `tb_add_task_comment`：`files[]` 支持 `{ filePath, filename? }` 直接从磁盘上传截图/日志（限 20MB，兼容 `{ filename, contentBase64 }`），避免大图转 base64 撑爆上下文。
- `tb_link_testcase_defect`：把执行用例与缺陷/任务建立关联（支持 `tbId`/`taskId`）。优先走执行用例侧原生 `objectlink/create`（需 TB 开放平台应用开通 `testcase:objectlink:create`）；若未开通则自动降级走任务侧关联并在返回值中通过 `linkMethod` 与 `warning` 明确提示。
- `tb_add_testcase_comment`：在执行用例下发表纯文本评论（≤10000 字，无附件/无读接口），用于记录测试环境、结论与缺陷短号。
- `tb_update_testcase_status`：按中文状态名或 `flowStatusId` 流转执行用例状态（传 `list: true` 可只读查询项目全部测试工作流状态）。

## Figma 设计稿还原

三个 figma 内容工具配合使用（agent 自主编排）：

- `figma_to_code`：确定性转 React 代码。传入节点是画布（CANVAS/SECTION）或含多个画板时按画板拆分，每个画板独立输出 .tsx + meta；黑盒组件附 childrenSummary（内部文本/子组件/节点总数）供判断是否误收大块内容。
- `figma_inspect`：读取视觉规格——画板清单 + 逐节点文本（相对坐标、尺寸、填充/描边色、圆角、间距、内边距、文字字号/字重/颜色），返回规格内容（落盘由调用方决定）。用于核对样式数值、排查设计稿笔误。
- `figma_export_image`：把节点渲染成图片，返回 base64 内容（调用方按需落盘查看整体布局与页面状态）。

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
