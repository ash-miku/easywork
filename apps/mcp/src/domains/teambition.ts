/**
 * teambition 域工具（22 个）：登录、我的项目、成员搜索、任务查询、迭代搜索、TQL 任务列表、创建任务/缺陷、任务标题/备注更新、附件直链（任务富文本/评论区）、评论读/写、状态流转、执行人修改、缺陷原因回写、测试计划与执行用例查询/建分组/建用例/状态流转/评论/缺陷关联。
 * 核心逻辑直接 import 脚本模块（进程内调用，无子进程）。
 * 全部原子工具：显式传参（短编号或 taskId），不依赖任务目录元数据。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { call } from '../toolResult'
import { isHttpMode } from '../httpTransport'
import { loginTeambition, startLoginTeambition, pollLoginTeambition } from '../cli/scripts/login'
import { getTbTasks } from '../cli/scripts/getTbTask'
import { listMyProjectsTool } from '../cli/scripts/listMyProjects'
import { searchSprintsTool } from '../cli/scripts/searchSprints'
import { queryTasksTool } from '../cli/scripts/queryTasks'
import { resolveUserIdTool } from '../cli/scripts/resolveUserId'
import { downloadTbFiles } from '../cli/scripts/downloadTbFiles'
import { downloadCommentFiles } from '../cli/scripts/downloadCommentFiles'
import { getTaskCommentsForTask } from '../cli/scripts/getTaskComments'
import { addTaskCommentTool } from '../cli/scripts/addTaskComment'
import { updateTaskStatus } from '../cli/scripts/updateTaskTfs'
import { updateTaskTool } from '../cli/scripts/updateTask'
import { updateTaskExecutorTool } from '../cli/scripts/updateTaskExecutor'
import { updateDefectReasonTool } from '../cli/scripts/updateDefectReason'
import { createTaskTool } from '../cli/scripts/createTask'
import { listTestplansTool } from '../cli/scripts/listTestplans'
import { getTestplanCasesTool } from '../cli/scripts/getTestplanCases'
import { updateTestcaseStatusTool } from '../cli/scripts/updateTestcaseStatus'
import { addTestcaseCommentTool } from '../cli/scripts/addTestcaseComment'
import { linkTestcaseDefectTool } from '../cli/scripts/linkTestcaseDefect'
import { createTestplanGroupTool } from '../cli/scripts/createTestplanGroup'
import { createTestcaseTool } from '../cli/scripts/createTestcase'

const LOGIN_HINT = '若返回鉴权/未登录错误，请调用本工具。'

const TB_ID_DESC = '任务短编号（形如 LTNQ-19995），多个用英文逗号分隔'
const TASK_ID_DESC = '任务长 id（tb_get_task 返回的 taskId，优先于 tbId）'
const AT_LEAST_ONE = 'tbId 与 taskId 至少提供一个。'

export function registerTeambitionTools(server: McpServer): void {
  server.registerTool(
    'tb_login',
    {
      description: `登录 Teambition（SSO OAuth）。无 loginId：发起登录，返回 authorizeUrl（请给用户在浏览器打开完成授权），完成后携带同一 loginId 再次调用本工具确认；带 loginId：确认登录并返回 { userId, orgId? }。登录态写入 ~/.easywork/user-token.json（全局共享、自动刷新），登录一次长期有效。任何 tb_* 工具返回鉴权失败时调用本工具。${LOGIN_HINT}`,
      inputSchema: {
        loginId: z.string().optional().describe('两步式登录会话 id（首次调用不传）'),
      },
    },
    async ({ loginId }) => {
      if (loginId) {
        if (!isHttpMode()) {
          throw new Error('stdio 模式不支持两步式登录：请不带 loginId 调用本工具。')
        }
        return call(() => pollLoginTeambition(loginId))
      }
      if (isHttpMode()) {
        return call(async () => {
          const { loginId: id, authorizeUrl } = await startLoginTeambition()
          return {
            loginId: id,
            authorizeUrl,
            next: '请把 authorizeUrl 给用户在浏览器打开完成授权，完成后携带 loginId 再次调用本工具确认。',
          }
        })
      }
      return call(() => loginTeambition())
    },
  )

  server.registerTool(
    'tb_resolve_user_id',
    {
      description: `把成员姓名解析为 Teambition userId：按姓名关键字搜索企业成员，返回精简列表（userId/name/title/email），同名多条全返回。需要 userId（如评论 @ 的 mentionUserIds）而只有姓名时调用。${LOGIN_HINT}`,
      inputSchema: {
        name: z.string().describe('成员姓名关键字（如「江杰」，支持模糊）'),
        pageSize: z.number().optional().describe('每页数量（默认服务端决定）'),
      },
    },
    async ({ name, pageSize }) => call(() => resolveUserIdTool({ name, pageSize })),
  )

  server.registerTool(
    'tb_get_task',
    {
      description: `按短编号查询 Teambition 任务详情。返回 content（标题）、note（描述）、sprintId、tfsId（当前状态）、customfields、任务类型 sfcName、执行人 executorId（可作评论 @ 的 userId）与前台链接 link；默认自动通过富文本接口拉取描述与富文本自定义字段中的内嵌图片（不再仅显示 [图片] 占位符），并以原生 MCP 图片块随结果返回。需要任务内容/字段/状态时调用；taskId 可用于其他 tb_* 工具。${LOGIN_HINT}`,
      inputSchema: {
        shortIds: z.string().describe(TB_ID_DESC),
        includeImages: z
          .boolean()
          .optional()
          .describe('是否自动拉取描述与富文本字段中的内嵌图片并以多模态图片块返回（默认 true）'),
      },
    },
    async ({ shortIds, includeImages }) => call(() => getTbTasks({ shortIds, includeImages })),
  )
  server.registerTool(
    'tb_list_my_projects',
    {
      description: `列出当前登录用户参与的 Teambition 项目（精简：projectId/name/uniqueIdPrefix，已剔除归档与模板项目）。只知道自然语言信息（如项目名、迭代名）而无任何任务短编号时，从这里拿 projectId 开始后续查询；uniqueIdPrefix 为本项目任务短编号前缀（如 LTNQ）。q 支持项目名模糊过滤；参与多个项目时按名称匹配或让用户选定。后续衔接：tb_search_sprints（迭代名→sprintId）→ tb_query_tasks（TQL 圈选任务）。TB 项目与 git 仓库解耦，同一代码库的历史迭代任务可能在旧 TB 项目——多候选时配合 tb_search_sprints 按迭代名甄别。${LOGIN_HINT}`,
      inputSchema: {
        q: z.string().optional().describe('项目名模糊过滤关键字（缺省返回全部参与项目）'),
      },
    },
    async ({ q }) => call(() => listMyProjectsTool({ q })),
  )

  server.registerTool(
    'tb_search_sprints',
    {
      description: `搜索项目下的迭代（sprint）列表，返回精简字段（id/name/status/起止时间）。只知道迭代名而需要 sprintId 时调用（如按迭代筛选任务，sprintId 用于 tb_query_tasks 的 TQL 过滤）；用户口头迭代名（如 610 / 6.1.0）直接作 q 模糊匹配；projectId 取自 tb_list_my_projects 或 tb_get_task 返回。${LOGIN_HINT}`,
      inputSchema: {
        projectId: z
          .string()
          .describe('项目 ID（tb_list_my_projects 或 tb_get_task 返回的 projectId）'),
        q: z.string().optional().describe('迭代名字模糊查关键字（缺省返回全部迭代）'),
      },
    },
    async ({ projectId, q }) => call(() => searchSprintsTool({ projectId, q })),
  )

  server.registerTool(
    'tb_query_tasks',
    {
      description: `按 TQL 查询项目任务列表（自动翻页返回全量）。TQL 为「筛选字段+操作符+值」表达式，多个用 AND/OR 连接，可尾缀 ORDER BY <字段> ASC|DESC。常用筛选字段：sprintId、sfcId（任务类型）、tfsId/taskflowstatusId（状态）、executorId、priority、isDone、text（标题与备注）、dueDate、created、exceedDueDate；操作符：= != > >= < <= IN NOT IN ~ !~。示例：'sprintId = <id> AND isDone = false'、'sprintId = <id> AND sfcId = <缺陷类型id> ORDER BY priority DESC'、'text ~ 白屏 AND isDone = false'。返回任务精简列表（taskId/tbId/content/sfcName/isDone/priority 等）与项目任务类型清单 sfcTypes（组 sfcId 过滤时取值）；taskId 可直接用于其他 tb_* 工具。onlyMine=true 自动追加当前登录用户执行人过滤（只查我名下任务）。tbId（短编号，MR 标题关联用）自动按项目前缀组装；查不到前缀时传 shortIdPrefix（如 LTNQ）显式指定。状态口径用 statuses 精确过滤（如 待处理,修复中,重新打开；isDone = false 会混入流转后未关闭任务，返回附 statusFilter 报告）。批量修复多任务：按改动面分组（同根因一组，或同一页面/Modal/Drawer/组件一组——样式与逻辑可混合；勿按功能模块分——粒度太大），一组 = 一个 commit = 一个 MR（首行与标题都写组内全部短编号，gl_create_mr 合并后按标题自动流转），修复后逐任务 tb_add_task_comment 留痕、tb_update_defect_reason 同组共用根因文案。${LOGIN_HINT}`,
      inputSchema: {
        projectId: z
          .string()
          .describe('项目 ID（tb_list_my_projects 或 tb_get_task 返回的 projectId）'),
        q: z
          .string()
          .optional()
          .describe(
            "TQL 查询语句，如 'sprintId = <id> AND isDone = false'（缺省返回项目全部任务）",
          ),
        onlyMine: z
          .boolean()
          .optional()
          .describe('为 true 时只查当前登录用户执行的任务（executorId = 我）'),
        shortIdPrefix: z
          .string()
          .optional()
          .describe('任务短编号字母前缀（如 LTNQ）；缺省自动查项目前缀，查不到时显式传入'),
        statuses: z
          .string()
          .optional()
          .describe(
            '逗号分隔流程节点（状态）名精确过滤，如 待处理,修复中,重新打开——圈待修缺陷时传它：isDone = false 会混入「已修复未打包/开发完成」等流转后未关闭任务',
          ),
      },
    },
    async ({ projectId, q, onlyMine, shortIdPrefix, statuses }) =>
      call(() => queryTasksTool({ projectId, q, onlyMine, shortIdPrefix, statuses })),
  )

  server.registerTool(
    'tb_create_task',
    {
      description: `在 Teambition 项目中创建任务或缺陷。支持传 projectId 或项目短编号前缀（如 OYUZ，自动解析），taskType 默认「缺陷」（也可传 任务/需求 等项目已有类型名或 sfcId）；tags 与 customfields 均内置按项目名称自动解析，未命中时报错并列出该项目全部可用候选名，无需额外查表。返回新建任务的 taskId、tbId（短编号）与前台链接 link。迭代 id 可先用 tb_search_sprints 获取，人员 userId 可用 tb_resolve_user_id 获取（executorId 传 "me" 直接指派给当前登录人）。若需为新建任务附带截图/附件，可拿到返回的 tbId/taskId 后调用 tb_add_task_comment。${LOGIN_HINT}`,
      inputSchema: {
        projectId: z
          .string()
          .describe(
            '项目 ID（tb_list_my_projects 返回）或项目短编号前缀（如 OYUZ、LTNQ，自动按参与项目解析）',
          ),
        content: z.string().describe('任务/缺陷标题'),
        taskType: z
          .string()
          .optional()
          .describe('任务类型名或 sfcId（默认「缺陷」，如 缺陷 / 任务 / 需求）'),
        note: z.string().optional().describe('任务描述/备注（支持 markdown）'),
        sprintId: z
          .string()
          .optional()
          .describe('所属迭代 ID（tb_search_sprints 获取；部分项目的缺陷类型要求必填）'),
        executorId: z
          .string()
          .optional()
          .describe('执行人 userId（tb_resolve_user_id 获取；传 "me" 指派给当前登录用户）'),
        involveMembers: z.array(z.string()).optional().describe('参与者 userId 列表'),
        tags: z
          .array(z.string())
          .optional()
          .describe(
            '标签名或标签 ID 列表（如 ["自测", "元数据管理"]），按项目自动解析；传错时报错并列出全部可用标签',
          ),
        priority: z
          .union([z.string(), z.number()])
          .optional()
          .describe('优先级：较低(-10) / 普通(0) / 紧急(1) / 非常紧急(2)，缺省走项目默认'),
        startDate: z.string().optional().describe('开始时间（ISO 8601，如 2026-12-22T00:00:00Z）'),
        dueDate: z.string().optional().describe('截止时间（ISO 8601）'),
        parentTaskId: z.string().optional().describe('父任务长 ID（创建子任务时传入）'),
        customfields: z
          .record(z.union([z.string(), z.array(z.string())]))
          .optional()
          .describe(
            '自定义字段键值映射（如 {"严重程度": "严重", "缺陷类型": "功能"}），按项目字段名与选项名自动解析；传错时报错并列出可用项',
          ),
      },
    },
    async (args) => call(() => createTaskTool(args)),
  )

  server.registerTool(
    'tb_download_task_files',
    {
      description: `返回 Teambition 任务富文本字段的正文（markdown，html 已转换省 token）与附件下载直链列表（OSS 签名公网地址，有时效），直链由调用方自行下载落盘。覆盖任务描述（note）与 rtf 类型自定义字段（需求描述/缺陷原因等），contents 按字段返回正文、files 返回内联图片与文件附件直链；默认拉取全部富文本字段，可用 fields 指定；无内容字段以 skipped 返回。需要读任务描述/需求/缺陷原因正文或取附件原件时调用；字段清单可先用 tb_get_task 查 customfields。${LOGIN_HINT}`,
      inputSchema: {
        task: z.string().describe('任务短编号（形如 LTNQ-19995）'),
        fields: z
          .string()
          .optional()
          .describe(
            '可选，逗号分隔的富文本字段（note 或 cf:<cfId>，裸 cfId 自动补前缀）；缺省拉取 note + 全部 rtf 自定义字段',
          ),
      },
    },
    async ({ task, fields }) => call(() => downloadTbFiles({ task, fields })),
  )

  server.registerTool(
    'tb_get_task_comments',
    {
      description: `拉取 Teambition 任务的评论列表：正文（markdown；富文本 html 自动转 markdown，renderMode 区分原始格式）、创建人、时间，附件以 files（fileToken）与 attachments（富文本内联附件）字段返回，不落盘。需要读任务评论区内容时调用；附件原件直链用 tb_download_comment_files 换取；发评论用 tb_add_task_comment。${LOGIN_HINT}`,
      inputSchema: {
        task: z.string().describe('任务短编号（形如 LTNQ-19995）'),
      },
    },
    async ({ task }) => call(() => getTaskCommentsForTask({ task })),
  )

  server.registerTool(
    'tb_download_comment_files',
    {
      description: `返回 Teambition 任务评论区附件的下载直链列表（OSS 签名公网地址，有时效），由调用方自行下载落盘。覆盖两类附件：评论文件附件（files 的 fileToken 换签名直链，需应用开通 tb-core:teambition:work:get 权限）与富文本评论内联附件（attachments 直出）；换不到链接的以 skipped 返回原因，不静默丢失。与 tb_get_task_comments 配合：拉到评论后需要附件原件时调用。${LOGIN_HINT}`,
      inputSchema: {
        task: z.string().describe('任务短编号（形如 LTNQ-19995）'),
      },
    },
    async ({ task }) => call(() => downloadCommentFiles({ task })),
  )

  server.registerTool(
    'tb_add_task_comment',
    {
      description: `在指定 Teambition 任务下发表评论（markdown）。用于任务留痕、进展同步、缺陷附带截图/日志等场景。可用 files 附带附件，支持两种形态：{ filePath, filename? }（本地文件路径，推荐用于截图/大文件，避免 base64 占用上下文）或 { filename, contentBase64 }，自动上传为评论附件。@ 规则：正文里以 @ 提及任何成员时，必须同步把对方的 Teambition userId 传入 mentionUserIds——正文只写 @文本 不生效，也不会触发钉钉私信；传了 mentionUserIds 默认同时钉钉私聊提醒对方（isDingtalkPM，默认 true）。${AT_LEAST_ONE}${LOGIN_HINT}`,
      inputSchema: {
        tbId: z.string().optional().describe('任务短编号（形如 LTNQ-19995）'),
        taskId: z.string().optional().describe(TASK_ID_DESC),
        content: z.string().describe('评论正文（支持 markdown）'),
        files: z
          .array(
            z.union([
              z.object({
                filePath: z
                  .string()
                  .describe('本地文件路径（推荐，自动读取并校验大小，避免 base64 膨胀）'),
                filename: z
                  .string()
                  .optional()
                  .describe('可选，上传展示文件名（缺省取 filePath 文件名）'),
              }),
              z.object({
                filename: z.string().describe('文件名（含扩展名）'),
                contentBase64: z.string().describe('文件内容（base64）'),
              }),
            ]),
          )
          .optional()
          .describe(
            '附件列表（可选，截图/日志），逐个上传为评论附件；需应用开通 tb-core:teambition:file:create 权限',
          ),
        mentionUserIds: z
          .array(z.string())
          .optional()
          .describe(
            '被 @ 的用户 ID 列表。正文出现 @某成员 时必须在此透传其 userId，否则提及不生效且不触发钉钉私信；传入后默认同时钉钉私聊提醒对方（isDingtalkPM，默认 true）',
          ),
      },
    },
    async ({ tbId, taskId, content, files, mentionUserIds }) =>
      call(() => addTaskCommentTool({ tbId, taskId, content, files, mentionUserIds })),
  )

  server.registerTool(
    'tb_update_task_status',
    {
      description: `流转 Teambition 任务状态（如「阻塞」「开发中」「已完成」，需为该任务流程中的可用状态名）。可选附带一条说明评论（note）。状态不确定时可用 list 模式查询可用状态。${AT_LEAST_ONE}${LOGIN_HINT}`,
      inputSchema: {
        tbId: z.string().optional().describe('任务短编号（形如 LTNQ-19995）'),
        taskId: z.string().optional().describe(TASK_ID_DESC),
        status: z
          .string()
          .optional()
          .describe('目标状态名（Teambition 看板上的状态，如 阻塞/开发中/已完成）'),
        note: z.string().optional().describe('流转时附带的说明（可选，会作为评论发表）'),
        list: z.boolean().optional().describe('仅查询该任务的可用状态列表（只读，不需要 status）'),
      },
    },
    async ({ tbId, taskId, status, note, list }) =>
      call(() => updateTaskStatus({ tbId, taskId, status, note, list })),
  )

  server.registerTool(
    'tb_update_task',
    {
      description: `更新 Teambition 任务/缺陷的标题（content）与/或描述备注（note）。支持按需局部更新：至少提供 content 或 note 之一，未传字段保持原值不变；content 不可为空白；note 支持 markdown（非空时自动经富文本 token 渲染以保留 Teambition 前台样式，传 "" 可清空备注）；写入后自动回查任务校验生效。${AT_LEAST_ONE}${LOGIN_HINT}`,
      inputSchema: {
        tbId: z.string().optional().describe('任务短编号（形如 PROJ-101）'),
        taskId: z.string().optional().describe(TASK_ID_DESC),
        content: z.string().optional().describe('新任务标题（不可为空白；未传保持原值不变）'),
        note: z
          .string()
          .optional()
          .describe('新任务描述/备注（支持 markdown；传 "" 清空备注；未传保持原值不变）'),
      },
    },
    async ({ tbId, taskId, content, note }) =>
      call(() => updateTaskTool({ tbId, taskId, content, note })),
  )

  server.registerTool(
    'tb_update_task_executor',
    {
      description: `修改 Teambition 任务/缺陷的执行人（支持指派或清空）。executorId 支持传 "me"（指派给当前登录用户）、24 位 userId、成员姓名（自动按企业成员解析，同名多候选时报错列出）或 ""（空字符串，清空执行人/未指派）；写入后自动回查任务校验生效。${AT_LEAST_ONE}${LOGIN_HINT}`,
      inputSchema: {
        tbId: z.string().optional().describe('任务短编号（形如 PROJ-101）'),
        taskId: z.string().optional().describe(TASK_ID_DESC),
        executorId: z
          .string()
          .describe(
            '目标执行人：传 "me" 指派给自己，传 24 位 userId 直接指派，传成员姓名自动解析，传 "" 清空执行人（未指派）',
          ),
      },
    },
    async ({ tbId, taskId, executorId }) =>
      call(() => updateTaskExecutorTool({ tbId, taskId, executorId })),
  )

  server.registerTool(
    'tb_update_defect_reason',
    {
      description: `回写缺陷任务的「缺陷原因及修复方案」自定义字段（富文本，markdown 格式：根因分析 + 修复思路/改动点）。字段 id 按任务所属项目自动解析（项目间 id 不同、字段重建后会变，不用手工指定）；匹配到多个候选时报错并列出，可用 fieldId 显式指定。${AT_LEAST_ONE}${LOGIN_HINT}`,
      inputSchema: {
        tbId: z.string().optional().describe('缺陷任务短编号（形如 LTNQ-19995）'),
        taskId: z.string().optional().describe(TASK_ID_DESC),
        reason: z
          .string()
          .describe('缺陷原因和修复方案（markdown 文本：根因分析 + 修复思路/改动点）'),
        fieldId: z
          .string()
          .optional()
          .describe('自定义字段 id（默认按名称自动解析，多候选时显式指定）'),
      },
    },
    async ({ tbId, taskId, reason, fieldId }) =>
      call(() => updateDefectReasonTool({ tbId, taskId, reason, fieldId })),
  )

  server.registerTool(
    'tb_list_testplans',
    {
      description: `列出 Teambition 项目下的测试计划（testplan）列表，返回 id、name、起止时间与挂起状态。支持传 projectId 或项目短编号前缀（如 OYUZ，自动解析），可用 q 按计划名模糊过滤。拿到 testplanId 后配合 tb_get_testplan_cases 拉取计划内执行用例。${LOGIN_HINT}`,
      inputSchema: {
        projectId: z
          .string()
          .describe('项目 ID（tb_list_my_projects 返回）或项目短编号前缀（如 OYUZ、LTNQ）'),
        q: z.string().optional().describe('测试计划名称模糊过滤关键字（缺省返回全部）'),
        includeSuspended: z
          .boolean()
          .optional()
          .describe('是否包含已暂停/挂起的测试计划（默认 false）'),
      },
    },
    async ({ projectId, q, includeSuspended }) =>
      call(() => listTestplansTool({ projectId, q, includeSuspended })),
  )

  server.registerTool(
    'tb_get_testplan_cases',
    {
      description: `查询 Teambition 测试计划下的执行测试用例列表（自动翻页并合并分组路径与工作流状态名）。保留前置条件、测试步骤（desc/expected/actual/resultStatus）、优先级、执行人、自定义字段与 flowstatusId/flowStatusName；支持按 module、statuses（中文状态名或 ID，逗号分隔）、executorId（支持 "me"）、caseIds 过滤。includeLinks 默认 false（避免大计划 N+1），设为 true 时并发拉取每条命中用例的关联对象（如已关联缺陷）。配合 tb_list_testplans 获取 testplanId；状态流转用 tb_update_testcase_status，关联缺陷用 tb_link_testcase_defect。${LOGIN_HINT}`,
      inputSchema: {
        projectId: z.string().describe('项目 ID 或项目短编号前缀（如 OYUZ）'),
        testplanId: z.string().describe('测试计划 ID（tb_list_testplans 返回）'),
        module: z
          .string()
          .optional()
          .describe('按模块/分组路径模糊过滤（逗号分隔多关键字，命中任一即保留）'),
        statuses: z
          .string()
          .optional()
          .describe('逗号分隔测试工作流状态名或 ID（如 待评审,执行中,未通过）'),
        executorId: z
          .string()
          .optional()
          .describe('按执行人 userId 过滤（传 "me" 匹配当前登录用户）'),
        caseIds: z
          .union([z.array(z.string()), z.string()])
          .optional()
          .describe('精确过滤指定执行用例 ID（数组或逗号分隔字符串）'),
        includeLinks: z
          .boolean()
          .optional()
          .describe('是否并发拉取命中用例的关联对象列表（默认 false）'),
      },
    },
    async (args) => call(() => getTestplanCasesTool(args)),
  )

  server.registerTool(
    'tb_update_testcase_status',
    {
      description: `流转 Teambition 测试计划执行用例的工作流状态（如「执行中」「阻塞」「已通过」「未通过」），按项目测试工作流自动解析状态名与 flowStatusId。不确定可用状态时传 list=true 只读查询项目全部测试状态节点。${LOGIN_HINT}`,
      inputSchema: {
        projectId: z.string().describe('项目 ID 或项目短编号前缀（如 OYUZ）'),
        testplanId: z.string().describe('测试计划 ID'),
        testcaseId: z.string().optional().describe('执行用例 ID（list=true 仅查状态列表时可省略）'),
        status: z
          .string()
          .optional()
          .describe('目标状态名或 flowStatusId（如 执行中/阻塞/已通过/未通过）'),
        list: z
          .boolean()
          .optional()
          .describe('仅查询项目可用的测试工作流状态列表（只读，不需要 status）'),
      },
    },
    async (args) => call(() => updateTestcaseStatusTool(args)),
  )

  server.registerTool(
    'tb_add_testcase_comment',
    {
      description: `在 Teambition 测试计划执行用例下发表纯文本评论（最长 10000 字符）。用于记录执行摘要、关联缺陷短编号与链接等留痕信息；注意 Teambition OpenAPI 用例评论不支持附件且无读取评论接口，截图/日志附件请挂在缺陷任务的评论下（tb_add_task_comment）。${LOGIN_HINT}`,
      inputSchema: {
        projectId: z.string().describe('项目 ID 或项目短编号前缀（如 OYUZ）'),
        testplanId: z.string().describe('测试计划 ID'),
        testcaseId: z.string().describe('执行用例 ID'),
        content: z.string().describe('纯文本评论内容（1~10000 字符）'),
      },
    },
    async (args) => call(() => addTestcaseCommentTool(args)),
  )

  server.registerTool(
    'tb_link_testcase_defect',
    {
      description: `把 Teambition 测试计划执行用例与缺陷/任务建立关联。优先调用执行用例侧原生 objectlink/create；若当前应用未开通 testcase:objectlink:create（403/00005），自动降级走任务侧 POST /v3/task/{taskId}/objectlinks（linkedType="testcase"）并在返回中通过 linkMethod 与 warning 明确提示。${AT_LEAST_ONE}${LOGIN_HINT}`,
      inputSchema: {
        projectId: z.string().describe('项目 ID 或项目短编号前缀（如 OYUZ）'),
        testplanId: z.string().describe('测试计划 ID'),
        testcaseId: z.string().describe('执行用例 ID'),
        tbId: z.string().optional().describe('缺陷/任务短编号（如 OYUZ-1728）'),
        taskId: z.string().optional().describe(TASK_ID_DESC),
      },
    },
    async (args) => call(() => linkTestcaseDefectTool(args)),
  )

  server.registerTool(
    'tb_create_testplan_group',
    {
      description: `在 Teambition 测试计划下创建用例分组（支持传 parentId 创建多级子分组）。支持传 projectId 或项目短编号前缀（如 OYUZ、LTNQ），默认 reuseExisting=true 在同父级下命中同名分组时直接复用避免重复建组；返回的 group.id 可直接传给 tb_create_testcase 的 commongroupId。${LOGIN_HINT}`,
      inputSchema: {
        projectId: z.string().describe('项目 ID 或项目短编号前缀（如 OYUZ、LTNQ）'),
        testplanId: z.string().describe('测试计划 ID（tb_list_testplans 返回）'),
        name: z.string().describe('分组名称'),
        parentId: z.string().optional().describe('父分组 ID（省略时创建一级分组）'),
        reuseExisting: z
          .boolean()
          .optional()
          .describe('同父级下已存在同名分组时是否直接复用（默认 true）'),
      },
    },
    async (args) => call(() => createTestplanGroupTool(args)),
  )

  server.registerTool(
    'tb_create_testcase',
    {
      description: `在 Teambition 项目（或指定测试计划）中创建测试用例。传入 testplanId 时直接在对应测试计划下创建执行用例并同步入项目用例库；支持 projectId 短编号前缀、commongroupId（tb_create_testplan_group 返回）、前置条件、结构化测试步骤（desc/expected）、优先级（0~3 或 P0~P3）与执行人（executorId 传 "me" 指派给当前登录用户）。${LOGIN_HINT}`,
      inputSchema: {
        projectId: z.string().describe('项目 ID 或项目短编号前缀（如 OYUZ、LTNQ）'),
        title: z.string().describe('用例标题'),
        testplanId: z
          .string()
          .optional()
          .describe('目标测试计划 ID（传入时直接在该测试计划下创建执行用例）'),
        commongroupId: z
          .string()
          .optional()
          .describe('所属分组 ID（tb_create_testplan_group 返回）'),
        precondition: z.string().optional().describe('前置条件'),
        steps: z
          .array(
            z.object({
              desc: z.string().describe('操作步骤描述'),
              expected: z.string().describe('预期结果'),
            }),
          )
          .optional()
          .describe('结构化测试步骤列表'),
        priority: z
          .union([z.number(), z.string()])
          .optional()
          .describe('优先级：0/1/2/3 或 P0/P1/P2/P3'),
        executorId: z
          .string()
          .optional()
          .describe('执行人 userId（传 "me" 自动指派给当前登录用户）'),
        caseType: z.union([z.string(), z.number()]).optional().describe('用例类型'),
        tagIds: z.array(z.string()).optional().describe('标签 ID 列表'),
      },
    },
    async (args) => call(() => createTestcaseTool(args)),
  )
}
