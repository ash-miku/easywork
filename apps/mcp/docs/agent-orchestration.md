# easywork-mcp 工具编排指南

面向 agent 的工具编排指引。各工具只做原子操作，跨工具的流程顺序、落盘职责由宿主 agent 按本指南编排。

## 1. MR 全流程

1. 'gl_merge_members' 列出可评审人，交给用户选定，拿到其 id。
2. agent 本地完成 git commit / push。
3. 'gl_create_mr' 创建合并请求：
   - 多 commit 时先用 'gl_list_commits' 拉取列表，在 title/description 里汇总。
   - 'projectId' 从 'git remote get-url origin' 推导。
4. MR 留痕：'tb_add_task_comment' 在关联任务发评论，格式：
   - '**MR**: [!iid](web_url)'
   - '**分支**：<source_branch>'
   - '**合并人**：@<name>'

   字段取 'gl_create_mr' 返回的 'web_url' / 'iid' / 'source_branch' / 'assignee.name'。'@' 提及必须在 'mentionUserIds' 里透传其 Teambition userId；仅当被 at 的人不是合并人时，才在正文相应位置 at。

5. 'tb_update_task_status' 把关联任务流转到'阻塞'（MR 提交后的常规动作）。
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
