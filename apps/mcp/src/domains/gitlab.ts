/**
 * gitlab 域工具（8 个）：登录、成员查询、MR 列表/创建/查询、commit 列表、评审讨论拉取与回复。
 * 核心逻辑直接 import 脚本模块（进程内调用，无子进程）。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { call } from '../toolResult'
import { loginGitlab } from '../cli/scripts/login-gitlab'
import { listMergeMembers } from '../cli/scripts/gitlabMergeMembers'
import { createGitlabMr, listBranchCommits } from '../cli/scripts/createMr'
import { getGitlabMrInfo } from '../cli/scripts/getGitlabMR'
import { listGitlabMrs } from '../cli/scripts/listGitlabMRs'
import { getMrThreads } from '../cli/scripts/getMrThreads'
import { replyMrThread } from '../cli/scripts/replyMrThread'

const LOGIN_HINT =
  '若返回鉴权/未登录错误，请先调用 gl_login（登录态全局共享于 ~/.easywork/user-token.json）。'

const PROJECT_ID_DESC =
  '可选：GitLab 项目 ID（如 "54"）或项目路径（如 "execution-platform/package"）；缺省从当前仓库 git origin 定位'

export function registerGitlabTools(server: McpServer): void {
  server.registerTool(
    'gl_login',
    {
      description:
        '登录 GitLab（OAuth）：自动打开浏览器完成授权，登录态写入 ~/.easywork/user-token.json（全局共享、自动刷新）。任何 gl_* 工具返回鉴权失败时调用本工具。',
      inputSchema: {},
    },
    async () => call(() => loginGitlab()),
  )

  server.registerTool(
    'gl_merge_members',
    {
      description: `列出当前 GitLab 项目（按 origin remote 定位）有 MR 合并权限的成员，含 id/name/username。创建 MR 前调用本工具，让用户从列表选定评审人，其 id 传给 gl_create_mr 的 assigneeId。${LOGIN_HINT}`,
      inputSchema: {},
    },
    async () => call(() => listMergeMembers()),
  )

  server.registerTool(
    'gl_list_mrs',
    {
      description: `列出 GitLab Merge Request（默认跨全部项目查询我创建的 opened MR，无需身处 git 仓库目录；也可传 currentProjectOnly=true 查当前项目或传 projectId 查指定项目）。每条返回 iid、project_id、project、title、state、分支、评审人、blocking_discussions_resolved、web_url 等；拿到 project_id 与 iid 后可直接传给 gl_get_mr / gl_mr_threads / gl_reply_thread。${LOGIN_HINT}`,
      inputSchema: {
        scope: z
          .enum(['created_by_me', 'assigned_to_me', 'all'])
          .optional()
          .describe('查询范围：created_by_me（默认，我创建的）/ assigned_to_me（指派给我的）/ all'),
        state: z
          .enum(['opened', 'merged', 'closed', 'locked', 'all'])
          .optional()
          .describe('MR 状态过滤：opened（默认）/ merged / closed / locked / all'),
        projectId: z
          .string()
          .optional()
          .describe(
            '可选：限定单个 GitLab 项目 ID（如 "54"）或项目路径（如 "execution-platform/package"）',
          ),
        currentProjectOnly: z
          .boolean()
          .optional()
          .describe('是否仅查当前仓库（按 git origin 定位，默认 false 查跨项目全部）'),
        search: z.string().optional().describe('按标题或描述关键字过滤'),
        sourceBranch: z.string().optional().describe('按源分支名过滤'),
        targetBranch: z.string().optional().describe('按目标分支名过滤'),
        authorUsername: z.string().optional().describe('按作者用户名过滤'),
        assigneeUsername: z.string().optional().describe('按指派人用户名过滤'),
        orderBy: z
          .enum(['updated_at', 'created_at'])
          .optional()
          .describe('排序字段：updated_at（默认）/ created_at'),
        sort: z.enum(['desc', 'asc']).optional().describe('排序方向：desc（默认）/ asc'),
        limit: z.number().optional().describe('最多返回条数（默认 50，最大 200，自动翻页）'),
      },
    },
    async (args) => call(() => listGitlabMrs(args)),
  )

  server.registerTool(
    'gl_create_mr',
    {
      description: `push 源分支并在当前 GitLab 项目创建 Merge Request。返回完整 MR JSON（iid、web_url 等，后续 gl_mr_threads / gl_reply_thread 用 iid 锚定）。title/description 缺省取最新一条 commit 的 subject/body；多 commit 场景建议先用 gl_list_commits 汇总后显式传入。评审人 id 用 gl_merge_members 查询。${LOGIN_HINT}`,
      inputSchema: {
        sourceBranch: z.string().optional().describe('源分支（缺省为当前分支）'),
        targetBranch: z.string().describe('目标分支（如 release-x.y.z / master）'),
        assigneeId: z.number().describe('评审人用户 id（gl_merge_members 查询）'),
        title: z.string().optional().describe('MR 标题（缺省取最新 commit subject）'),
        description: z.string().optional().describe('MR 描述（缺省取最新 commit body）'),
        noPush: z.boolean().optional().describe('跳过 git push（分支已推送时用）'),
      },
    },
    async ({ sourceBranch, targetBranch, assigneeId, title, description, noPush }) =>
      call(() =>
        createGitlabMr({ targetBranch, assigneeId, sourceBranch, title, description, noPush }),
      ),
  )

  server.registerTool(
    'gl_get_mr',
    {
      description: `按 iid 查询 GitLab 项目的 Merge Request 详情（状态、分支、描述、web_url 等；默认拉取描述中的内嵌图片作为原生 MCP 图片块返回）。可传 projectId 跨项目查询，缺省按当前仓库 origin 定位。${LOGIN_HINT}`,
      inputSchema: {
        mrIid: z.number().describe('MR 的 iid（项目内编号，非全局 id）'),
        projectId: z.string().optional().describe(PROJECT_ID_DESC),
        includeImages: z
          .boolean()
          .optional()
          .describe('是否拉取 MR 描述中的内嵌图片并以多模态图片块返回（默认 true）'),
      },
    },
    async ({ mrIid, projectId, includeImages }) =>
      call(() => getGitlabMrInfo({ mrIid, projectId, includeImages })),
  )

  server.registerTool(
    'gl_list_commits',
    {
      description:
        '列出当前分支相对目标分支的全部 commit（每条含 subject/body，按时间正序）。生成 MR 标题/描述、或汇总多个 commit 成一份 MR 总纲时调用。',
      inputSchema: {
        targetBranch: z.string().describe('目标分支（如 release-x.y.z）'),
      },
    },
    async ({ targetBranch }) => call(() => listBranchCommits(targetBranch)),
  )

  server.registerTool(
    'gl_mr_threads',
    {
      description: `拉取指定 MR 的评审讨论 threads（已过滤系统消息，默认只返回未 resolved 的，并默认拉取评审评论里的截图以原生 MCP 图片块返回）。可传 projectId 跨项目拉取，缺省按当前仓库 origin 定位。处理 MR 评审意见时先用本工具拉取，再逐条用 gl_reply_thread 回复。${LOGIN_HINT}`,
      inputSchema: {
        mrIid: z.number().describe('MR 的 iid'),
        projectId: z.string().optional().describe(PROJECT_ID_DESC),
        includeResolved: z
          .boolean()
          .optional()
          .describe('是否包含已 resolved 的讨论（默认 false）'),
        includeImages: z
          .boolean()
          .optional()
          .describe('是否拉取讨论评论中的内嵌图片并以多模态图片块返回（默认 true）'),
      },
    },
    async ({ mrIid, projectId, includeResolved, includeImages }) =>
      call(() => getMrThreads({ mrIid, projectId, includeResolved, includeImages })),
  )

  server.registerTool(
    'gl_reply_thread',
    {
      description: `在指定 MR discussion thread 下回复评论，可选同时 resolve 该讨论。可传 projectId 跨项目回复，缺省按当前仓库 origin 定位。回复修复类评审意见时可先 push 分支（branch 传当前分支名）再回复。${LOGIN_HINT}`,
      inputSchema: {
        mrIid: z.number().describe('MR 的 iid'),
        projectId: z.string().optional().describe(PROJECT_ID_DESC),
        discussionId: z.string().describe('讨论 id（gl_mr_threads 返回的 discussion id）'),
        body: z.string().describe('回复正文（说明如何处理该评审意见）'),
        resolve: z.boolean().optional().describe('回复后 resolve 该讨论（默认 true）'),
        branch: z
          .string()
          .optional()
          .describe('回复前先 push 的分支名（修复代码后用，缺省不 push）'),
      },
    },
    async ({ mrIid, projectId, discussionId, body, resolve, branch }) =>
      call(() => replyMrThread({ mrIid, projectId, discussionId, body, resolve, branch })),
  )
}
