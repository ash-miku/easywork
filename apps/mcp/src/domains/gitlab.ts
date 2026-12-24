/**
 * gitlab 域工具（9 个）：登录、成员查询、MR 列表/创建/查询/更新、commit 列表、评审讨论拉取与回复。
 * 核心逻辑直接 import 脚本模块（进程内调用，无子进程）。支持显式传 projectId 或缺省从当前仓库 git origin 推断。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { call } from '../toolResult'
import { isHttpMode } from '../httpTransport'
import { loginGitlab, startLoginGitlab, pollLoginGitlab } from '../cli/scripts/login-gitlab'
import { listMergeMembers } from '../cli/scripts/gitlabMergeMembers'
import { createGitlabMr, listBranchCommits } from '../cli/scripts/createMr'
import { updateGitlabMr } from '../cli/scripts/updateMr'
import { getGitlabMrInfo } from '../cli/scripts/getGitlabMR'
import { listGitlabMrs } from '../cli/scripts/listGitlabMRs'
import { getMrThreads } from '../cli/scripts/getMrThreads'
import { replyMrThread } from '../cli/scripts/replyMrThread'

const LOGIN_HINT =
  '若返回鉴权/未登录错误，请先调用 gl_login（登录态全局共享于 ~/.easywork/user-token.json）。'

const PROJECT_ID_DESC =
  '可选：GitLab 项目 ID（如 "54"）或项目路径（如 "execution-platform/package"）；缺省从当前仓库 git origin 定位'

const projectIdSchema = z.string().optional().describe(PROJECT_ID_DESC)

/** gl_login 工具执行：stdio 单步登录；http 返回授权 URL 等第二步确认。 */
async function runLogin(): Promise<unknown> {
  if (!isHttpMode()) {
    return loginGitlab()
  }
  const { loginId, authorizeUrl } = await startLoginGitlab()
  return {
    loginId,
    authorizeUrl,
    next: '请把 authorizeUrl 给用户在浏览器打开完成授权，完成后携带 loginId 再次调用本工具确认登录结果。',
  }
}

export function registerGitlabTools(server: McpServer): void {
  server.registerTool(
    'gl_login',
    {
      description:
        '登录 GitLab（OAuth）：stdio 下自动打开浏览器完成授权；http 下返回 authorizeUrl（转交用户打开），完成后携带返回的 loginId 再次调用本工具确认。任何 gl_* 工具返回鉴权失败时调用本工具。',
      inputSchema: {
        loginId: z
          .string()
          .optional()
          .describe('两步式登录：第一步返回的 loginId（第二步确认时携带）'),
      },
    },
    async ({ loginId }) =>
      call(async () => {
        if (typeof loginId === 'string') {
          if (!isHttpMode()) {
            throw new Error('stdio 模式不支持两步式登录：请不带 loginId 直接调用 gl_login')
          }
          return pollLoginGitlab(loginId)
        }
        return runLogin()
      }),
  )

  server.registerTool(
    'gl_merge_members',
    {
      description: `列出指定 GitLab 项目有 MR 合并权限的成员，含 id/name/username。其 id 可传给 gl_create_mr 的 assigneeId。${LOGIN_HINT}`,
      inputSchema: { projectId: projectIdSchema },
    },
    async ({ projectId }) => call(() => listMergeMembers(projectId)),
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
      description: `在指定 GitLab 项目创建 Merge Request（不执行 git push，请自行推送源分支）。返回完整 MR JSON（iid、web_url 等，后续 gl_get_mr / gl_mr_threads / gl_reply_thread 用 iid 锁定）。title 由调用方按 commit 内容组装；评审人 id 用 gl_merge_members 查询。**标题必须包含全部关联 Teambition 任务短编号**（如 'LTNQ-1234 修复登录白屏'；一次修复多个任务时空格分隔，如 'LTNQ-1 LTNQ-2 修复xxx'）——MR 合并后 webhook 按标题短编号自动流转对应任务状态。${LOGIN_HINT}`,
      inputSchema: {
        projectId: projectIdSchema,
        sourceBranch: z.string().describe('源分支（需已推送到远程）'),
        targetBranch: z.string().describe('目标分支（如 release-x.y.z / master）'),
        assigneeId: z.number().describe('评审人用户 id（gl_merge_members 查询）'),
        title: z
          .string()
          .describe(
            'MR 标题：须含全部关联任务短编号（多个空格分隔，如 LTNQ-1 LTNQ-2 修复xxx），合并后按标题自动流转任务',
          ),
        description: z.string().optional().describe('MR 描述（可选）'),
      },
    },
    async ({ projectId, sourceBranch, targetBranch, assigneeId, title, description }) =>
      call(() =>
        createGitlabMr({ projectId, targetBranch, assigneeId, sourceBranch, title, description }),
      ),
  )

  server.registerTool(
    'gl_get_mr',
    {
      description: `按 iid 查询 GitLab 项目的 Merge Request 详情（状态、分支、评审人、描述、web_url 等；默认拉取描述中的内嵌图片作为原生 MCP 图片块返回）。可传 projectId 跨项目查询，缺省按当前仓库 origin 定位。${LOGIN_HINT}`,
      inputSchema: {
        projectId: projectIdSchema,
        mrIid: z.number().describe('MR 的 iid（项目内编号，非全局 id）'),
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
    'gl_update_mr',
    {
      description: `更新指定 GitLab Merge Request（PUT /api/v4/projects/:id/merge_requests/:iid）：支持修改标题、描述、指派人（assigneeId 传 0 取消指派 / assigneeIds）、评审人（reviewerIds）、目标分支、squash、合并后删源分支、标签或开关状态（close/reopen）。未传字段保持原值不变；至少提供一个待更新字段。可传 projectId 跨项目更新，缺省按当前仓库 origin 定位。${LOGIN_HINT}`,
      inputSchema: {
        projectId: projectIdSchema,
        iid: z.number().describe('MR 的 iid（项目内编号，正整数）'),
        title: z.string().optional().describe('新 MR 标题'),
        description: z.string().optional().describe('新 MR 描述（传空字符串可清空）'),
        assigneeId: z
          .number()
          .optional()
          .describe('指派人用户 id（gl_merge_members 查询；传 0 取消指派）'),
        assigneeIds: z
          .array(z.number())
          .optional()
          .describe('多指派人用户 id 列表（传 [] 清空；与 assigneeId 互斥）'),
        reviewerIds: z.array(z.number()).optional().describe('评审人用户 id 列表（传 [] 清空）'),
        targetBranch: z.string().optional().describe('新目标分支'),
        squash: z.boolean().optional().describe('合并时是否 squash'),
        removeSourceBranch: z.boolean().optional().describe('合并后是否删除源分支'),
        labels: z
          .union([z.array(z.string()), z.string()])
          .optional()
          .describe('标签列表（字符串数组或逗号分隔字符串；传 [] 或 "" 清空）'),
        stateEvent: z
          .enum(['close', 'reopen'])
          .optional()
          .describe('MR 状态变更事件：close（关闭）/ reopen（重新打开）'),
      },
    },
    async (args) => call(() => updateGitlabMr(args)),
  )

  server.registerTool(
    'gl_list_commits',
    {
      description:
        '列出指定项目源分支相对目标分支的全部 commit（每条含 subject/body，按时间正序）。生成 MR 标题/描述、或汇总多个 commit 成一份 MR 总纲时调用。',
      inputSchema: {
        projectId: projectIdSchema,
        sourceBranch: z.string().describe('源分支'),
        targetBranch: z.string().describe('目标分支（如 release-x.y.z）'),
      },
    },
    async ({ projectId, sourceBranch, targetBranch }) =>
      call(() => listBranchCommits(projectId, sourceBranch, targetBranch)),
  )

  server.registerTool(
    'gl_mr_threads',
    {
      description: `拉取指定 MR 的评审讨论 threads（已过滤系统消息，默认只返回未 resolved 的，每条含 discussion_id/author/body/file/line，并默认拉取评审评论里的截图以原生 MCP 图片块返回）。可传 projectId 跨项目拉取，缺省按当前仓库 origin 定位。处理 MR 评审意见时先用本工具拉取，再逐条用 gl_reply_thread 回复。${LOGIN_HINT}`,
      inputSchema: {
        projectId: projectIdSchema,
        mrIid: z.number().describe('MR 的 iid'),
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
      description: `在指定 MR discussion thread 下回复评论，可选同时 resolve 该讨论。可传 projectId 跨项目回复，缺省按当前仓库 origin 定位。返回 discussion_id/note_id/resolved。${LOGIN_HINT}`,
      inputSchema: {
        projectId: projectIdSchema,
        mrIid: z.number().describe('MR 的 iid'),
        discussionId: z.string().describe('讨论 id（gl_mr_threads 返回的 discussion id）'),
        body: z.string().describe('回复正文（说明如何处理该评审意见）'),
        resolve: z.boolean().optional().describe('回复后 resolve 该讨论（默认 true）'),
      },
    },
    async ({ mrIid, projectId, discussionId, body, resolve }) =>
      call(() => replyMrThread({ mrIid, projectId, discussionId, body, resolve })),
  )
}
