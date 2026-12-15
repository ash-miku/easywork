/**
 * teambition 域工具（5 个）：登录、任务查询、评论、状态流转、缺陷原因回写。
 * 核心逻辑直接 import 脚本模块（进程内调用，无子进程）。
 * 全部原子工具：显式传参（短编号或 taskId），不依赖任务目录元数据。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { call } from '../toolResult'
import { loginTeambition } from '../cli/scripts/login'
import { getTbTasks } from '../cli/scripts/getTbTask'
import { addTaskCommentTool } from '../cli/scripts/addTaskComment'
import { updateTaskStatus } from '../cli/scripts/updateTaskTfs'
import { updateDefectReasonTool } from '../cli/scripts/updateDefectReason'

const LOGIN_HINT =
  '若返回鉴权/未登录错误，请先调用 tb_login（登录态全局共享于 ~/.easywork/user-token.json）。'

const TB_ID_DESC = '任务短编号（形如 LTNQ-19995），多个用英文逗号分隔'

export function registerTeambitionTools(server: McpServer): void {
  server.registerTool(
    'tb_login',
    {
      description:
        '登录 Teambition（SSO OAuth）：自动打开浏览器完成授权，登录态写入 ~/.easywork/user-token.json（全局共享、自动刷新），登录一次长期有效。任何 tb_* 工具返回鉴权失败时调用本工具。',
      inputSchema: {},
    },
    async () => call(() => loginTeambition()),
  )

  server.registerTool(
    'tb_get_task',
    {
      description: `按短编号查询 Teambition 任务详情。返回 content（标题）、note（描述）、sprintId、tfsId（当前状态）、customfields、任务类型 sfcName 与前台链接 link；默认自动通过富文本接口拉取描述与富文本自定义字段中的内嵌图片（不再仅显示 [图片] 占位符），并以原生 MCP 图片块随结果返回。需要任务内容/字段/状态时调用；taskId 可用于其他 tb_* 工具。${LOGIN_HINT}`,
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
    'tb_add_task_comment',
    {
      description: `在指定 Teambition 任务下发表评论（markdown）。用于任务留痕、进展同步等场景。MR 留痕格式建议：**MR**: [!iid](web_url)、**分支**： <branch>、**合并人**： @<name>（信息从 gl_create_mr 返回的 web_url/iid/source_branch/assignee.name 取）。注意：需要提醒合并人评审时，直接在「合并人」行用 @ 提及（配合 mentionUserIds 触发钉钉私信），不要在正文开头重复 at；仅当被 at 人不是合并人时才在正文相应位置 at。tbId 与 taskId 至少提供一个。${LOGIN_HINT}`,
      inputSchema: {
        tbId: z.string().optional().describe(`任务短编号（形如 LTNQ-19995）`),
        taskId: z
          .string()
          .optional()
          .describe('任务长 id（tb_get_task 返回的 taskId，优先于 tbId）'),
        content: z.string().describe('评论正文（支持 markdown）'),
        mentionUserIds: z
          .array(z.string())
          .optional()
          .describe(
            '被 @ 的用户 ID 列表（可选，Teambition userId）。@ 成员时默认同时钉钉私聊提醒对方（isDingtalkPM）',
          ),
      },
    },
    async ({ tbId, taskId, content, mentionUserIds }) =>
      call(() => addTaskCommentTool({ tbId, taskId, content, mentionUserIds })),
  )

  server.registerTool(
    'tb_update_task_status',
    {
      description: `流转 Teambition 任务状态（如「阻塞」「开发中」「已完成」，需为该任务流程中的可用状态名）。可选附带一条说明评论（note）。tbId 与 taskId 至少提供一个。状态不确定时可用 list 模式查询可用状态。MR 提交后关联任务通常流转到「阻塞」，与 tb_add_task_comment 组合完成 MR 提交留痕。${LOGIN_HINT}`,
      inputSchema: {
        tbId: z.string().optional().describe(`任务短编号（形如 LTNQ-19995）`),
        taskId: z
          .string()
          .optional()
          .describe('任务长 id（tb_get_task 返回的 taskId，优先于 tbId）'),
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
    'tb_update_defect_reason',
    {
      description: `回写缺陷任务的「缺陷原因和修复方案」自定义字段（富文本）。适用于缺陷修复完成后向 Teambition 归档根因与方案。tbId 与 taskId 至少提供一个。${LOGIN_HINT}`,
      inputSchema: {
        tbId: z.string().optional().describe('缺陷任务短编号（形如 LTNQ-19995）'),
        taskId: z
          .string()
          .optional()
          .describe('任务长 id（tb_get_task 返回的 taskId，优先于 tbId）'),
        reason: z
          .string()
          .describe('缺陷原因和修复方案（markdown 文本：根因分析 + 修复思路/改动点）'),
      },
    },
    async ({ tbId, taskId, reason }) =>
      call(() => updateDefectReasonTool({ tbId, taskId, reason })),
  )
}
