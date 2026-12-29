/** 工具编排指南：随 MCP initialize 的 instructions 自动下发，另经 resource orchestration://guide 可按需读取。 */
export const ORCHESTRATION_GUIDE = String.raw`# easywork-mcp 工具编排指南

面向 agent 的工具编排指引。各工具只做原子操作，跨工具的流程顺序、落盘职责由宿主 agent 按本指南编排。

常用链路速览：单任务 MR 全流程见第 1 节；批量缺陷修复（一句自然语言圈选迭代内我名下缺陷 → 按改动面分组：同根因或同页面/组件簇（样式与逻辑可混合） → 每组一次修复 + 单 MR 标题含全部短编号，合并后 webhook 批量流转）见第 7 节；Figma 转码见第 4 节。

## 1. MR 全流程

1. 'gl_merge_members' 列出可评审人，交给用户选定，拿到其 id。
2. agent 本地完成 git commit / push（commit 前先按第 3 节门禁：写 review 报告 + 'review_check_report' 校验）。
3. 'gl_create_mr' 创建合并请求：
   - MR 标题必须包含全部关联任务短编号（格式如 'LTNQ-1234 修复xxx'，多个空格分隔 'LTNQ-1234 LTNQ-5678 xxx'）。webhook 按 MR 标题提取短编号，MR 合并后这些任务会被自动流转状态。
   - 多 commit 时先用 'gl_list_commits' 拉取列表，在 title/description 里汇总。
   - 'projectId' 从 'git remote get-url origin' 推导。
4. MR 留痕：对每个关联任务调用 'tb_add_task_comment' 发评论，格式：
   - '**MR**: [!iid](web_url)'
   - '**分支**：<source_branch>'
   - '**合并人**：@<name>'

   字段取 'gl_create_mr' 返回的 'web_url' / 'iid' / 'source_branch' / 'assignee.name'。'@' 提及必须在 'mentionUserIds' 里透传其 Teambition userId——用 'tb_resolve_user_id' 把姓名解析为 userId，或取 'tb_get_task' 返回的 executorId；仅当被 at 的人不是合并人时，才在正文相应位置 at。
5. 'tb_update_task_status' 把每个关联任务流转到'阻塞'（MR 提交后的常规动作）。
6. 评审意见处理：'gl_mr_threads' 拉取线程 → 逐条修复（agent 改码、push）→ 'gl_reply_thread' 回复并 resolve。

## 2. 缺陷归档

fix 类修复完成 → 'tb_update_defect_reason' 回写根因与修复方案。

## 3. commit 门禁编排

1. 'git add' 暂存变更。
2. 'git diff --cached --name-only' 拿到 staged 文件列表。
3. 对代码做 review。
4. agent 把报告 Write 到项目 '.yunqudev/reviews/' 目录（JSON，结构同 'review_check_report' 的入参 'report'）。
5. 'review_check_report' 预检：'stagedFiles' 与 'report' 显式传入；前端项目需附 tdd 证据或豁免。
6. agent 按公司规范直接组装 commit message 并执行 'git commit'（格式模板见下）。commit 格式由项目的 husky + commit-msg lint 兜底校验。

**commit message 格式模板**：首行 '<emoji> <type>: <ticket> <subject>'，可选 body 与 footer（含 TB-LINK），各段空行分隔。type 映射：dev → emoji '✨'（功能开发）、fix → emoji '🐛'（缺陷修复）。footer 任务链接格式：'TB-LINK: <taskLink>'。

'review_check_report' 只校验不拦截，是否遵守由 agent / 团队约定。

## 4. Figma 路由

拿到 Figma 链接先用 'figma_analyze' 判型：

- **原型**（所在文件夹名含'原型'）：仅用于需求澄清，不转代码；需要还原 UI 时向用户索要设计稿链接。
- **设计稿**：'figma_to_code' 转码（组件选型以返回的 IR + 项目组件库清单做语义决策，勿凭图层名手写）→ 'figma_inspect' 核对视觉数值 → 'figma_export_image' 查看整体效果。

转码产物由 agent 写入项目源码位置。

## 5. 附件与文档落盘

'tb_download_task_files' / 'tb_get_task_comments' + 'tb_download_comment_files'（评论附件 fileToken 换直链）/ 'figma_export_image' 返回 URL 或 base64，由 agent 用 Bash curl / Write 落盘到项目约定目录（保留 '.yunqudev/' 惯例）。

## 6. 登录

各平台鉴权失败时调用对应 '*_login' 工具：

- **http 模式**：返回 'authorizeUrl'，交给用户在浏览器打开；完成后携带 'loginId' 再次调用本工具确认。
- **stdio 模式**：单步自动完成（本地端口回调 + 打开浏览器）。

## 7. 批量缺陷修复（同改动面多任务一次修复）

用户一句自然语言即可起步（如「批量修复 6.1.0 迭代的缺陷」），全程无需任务短编号：

1. 定位项目：'tb_list_my_projects' 列当前登录人参与的项目（含 uniqueIdPrefix）。注意 TB 项目与 git 仓库解耦：同一代码库不同时期的任务可能在不同的 TB 项目（新旧项目并存，历史迭代的任务在旧项目里）。多个候选时用 'tb_search_sprints' 在各候选项目里搜迭代名，命中的那个才是目标项目；仍歧义才让用户选定一次。
2. 圈选：'tb_search_sprints' 按迭代名模糊查（用户说 610 / 6.1.0 直接作 q）拿 sprintId；'tb_query_tasks' 传 q='sprintId = <id> AND isDone = false AND sfcId = <缺陷类型id>'（sfcId 取返回 sfcTypes 中的缺陷类型）、onlyMine=true 与 statuses='待处理,修复中,重新打开' 拉我名下待修清单（返回自带 tbId）。不要只靠 isDone = false——它会混入「已修复未打包/开发完成」等流转后未关闭任务；statuses 按流程节点名精确过滤，返回附 statusFilter 报告（节点清单与滤除数，供核对口径）。
3. 分组：读任务 content/note（'tb_get_task' 支持逗号分隔批量查）后按「改动面」分组，分组键两种：同根因（一个根因引发的 1..n 个任务），或同一 UI 容器（同一页面/Modal/Drawer/组件——样式与逻辑问题可混合，改动落在同一处即成组）。不要按功能模块分组——模块粒度太大，同模块的问题可能分布在不同页面、根因各异。一组 = 一个 commit = 一个 MR：改动聚在一个小而完整的可评审面里，组数可以多。改动面可以跨仓库（前端 / 后端 / parsers 各改一部分）：仍是一组，只是落地到多个仓库。
4. 修复与提交（每组一个 worktree，并行隔离）：多组时不做单工作区分支轮转（单线程、评审交叉易乱），每组开独立工作区：
   'git worktree add ../<项目名>-<主tbId> -b fix-<迭代版本>-<主tbId> origin/release-<迭代版本>'
   分支命名遵循项目规范 '<type>-<迭代版本>-<短编号>'（如 fix-6.1.0-OYUZ-659；dev 类对称为 dev-6.1.0-OYUZ-1542）：迭代版本段直接取迭代名；组内多个任务时分支只带主短编号（组内首个），其余编号进 commit 与 MR 标题。基底必须用 'origin/release-<迭代版本>'（本地常无该分支，裸名会 invalid reference）；worktree 目录放仓库同级（不嵌套进仓库，避免被 lint / 全文检索递归遍历）。各 worktree 独立完成 修复→门禁→commit→push→MR→评审修改（'gl_mr_threads' / 'gl_reply_thread'），互不切换等待；'.yunqudev/reviews/' 门禁报告随 worktree 天然隔离；node 项目在 worktree 内重装依赖（pnpm install，store 硬链接很快）；全部合并后 'git worktree remove' 清理。commit 粒度：一组一个 commit（组本身已是根因簇或同容器簇，语义完整），首行 '<ticket>' 位写组内全部短编号（空格分隔），footer 逐任务附 'TB-LINK:'；MR 标题含组内全部短编号——合并后 webhook 按标题批量自动流转。组间改到同一文件时后合并组 rebase 目标分支解冲突（按改动面分组正常不会撞）。仅单组时直接在当前工作区完成，无需 worktree。
   跨仓库组（前端 / 后端 / parsers）：每个涉及的仓库各开一个 worktree、各一分支一 MR，全部 MR 标题带同一批短编号——webhook 聚合门保证同短编号的全部关联 MR 合并后才流转状态（未合并完时每次合并只评论等待清单）；合并顺序按依赖方向（被依赖方先合，如 parsers → 后端 → 前端）；门禁按仓库独立过。
5. 收尾（逐任务，MR 创建后即可开始，不等合并）：'tb_add_task_comment' 留痕 MR 链接（@ 合并人规则同第 1 节）；跨仓库组的各仓库 MR 由 webhook 聚合门评论逐次留痕（等待清单/最终流转），收尾评论可按需汇总；fix 类用 'tb_update_defect_reason' 回写根因（同组任务共用同一段文案：根因簇写该根因，容器簇写该页面/组件的问题概述；需逐任务区分时按任务回写）；'tb_update_task_status' 逐任务流转'阻塞'，或依赖 webhook 合并后自动流转（二选一）。

## 8. 测试计划与执行用例联动

- 定位与查询：'tb_list_testplans' 查项目测试计划 → 'tb_get_testplan_cases' 按 module/statuses/executorId/caseIds 筛选执行用例（大计划默认 includeLinks=false，按需开启并发拉取关联缺陷）。
- 建分组与补用例：'tb_create_testplan_group' 按需建一级/多级分组（默认幂等复用同名分组）→ 'tb_create_testcase' 传 testplanId 与 commongroupId 创建执行用例（支持 P0~P3 与 executorId="me"）。
- 失败提缺陷与回写：'tb_create_task' 创建缺陷 → 'tb_add_task_comment' 用 files[].filePath 上传截图/日志附件（默认不传 mentionUserIds 防钉钉私信骚扰） → 'tb_link_testcase_defect' 关联用例与缺陷（若返回 task_objectlink_fallback 降级，建议同步用 'tb_add_testcase_comment' 记录缺陷短号与链接） → 'tb_update_testcase_status' 流转用例状态（可用 list=true 先查状态清单）。
`
