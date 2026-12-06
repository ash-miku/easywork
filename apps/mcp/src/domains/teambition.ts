/**
 * teambition 域工具（5 个）：登录、任务查询、评论、状态流转、缺陷原因回写。
 * 核心逻辑直接 import 脚本模块（进程内调用，无子进程）。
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
        shortIds: z.string().describe('任务短编号（形如 LTNQ-19995），多个用英文逗号分隔'),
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
      description: `在指定 Teambition 任务下发表评论。用于任务留痕、进展同步、MR 链接回写等场景。${LOGIN_HINT}`,
      inputSchema: {
        tbId: z.string().describe('任务短编号（形如 LTNQ-19995）'),
        content: z.string().describe('评论正文（支持 markdown）'),
        mentionUserIds: z.array(z.string()).optional().describe('被 @ 的用户 ID 列表（可选）'),
      },
    },
    async ({ tbId, content, mentionUserIds }) =>
      call(() => addTaskCommentTool({ tbId, content, mentionUserIds })),
  )

  server.registerTool(
    'tb_update_task_status',
    {
      description: `流转 Teambition 任务状态（tfsId 对应的状态名，如「开发中」「已完成」）。可选附带一条说明评论（note）。${LOGIN_HINT}`,
      inputSchema: {
        tbId: z.string().describe('任务短编号'),
        status: z.string().describe('目标状态名（Teambition 看板上的状态，如 开发中/已完成）'),
        note: z.string().optional().describe('流转时附带的说明（可选，会作为评论发表）'),
      },
    },
    async ({ tbId, status, note }) => call(() => updateTaskStatus({ tbId, status, note })),
  )

  server.registerTool(
    'tb_update_defect_reason',
    {
      description: `回写缺陷任务的「缺陷原因和修复方案」自定义字段（富文本）。适用于缺陷修复完成后向 Teambition 归档根因与方案。${LOGIN_HINT}`,
      inputSchema: {
        tbId: z.string().describe('缺陷任务短编号'),
        reason: z
          .string()
          .describe('缺陷原因和修复方案（markdown 文本：根因分析 + 修复思路/改动点）'),
      },
    },
    async ({ tbId, reason }) => call(() => updateDefectReasonTool({ tbId, reason })),
  )
}
