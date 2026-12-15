#!/usr/bin/env node
/**
 * 发表任务评论（CLI 调试入口 + 核心函数）。
 * 用法: node addTaskComment.js --tb-id <短编号> --content <评论内容>
 */
import { getTaskDetail, addTaskComment } from '@easywork/teambition'

/** addTaskComment 工具 options。 */
export interface AddTaskCommentOptions {
  taskId?: string
  tbId?: string
  content?: string
  renderMode?: string
  fileTokens?: string[]
  mentionUserIds?: string[]
  isDingtalkPM?: boolean
}

const MENTION_LIMIT = 30

/** extractTaskId — 从 getTaskDetail 返回提取 taskId（兼容 {result:[...]} 与裸数组，id/taskId 双兜底）。 */
function extractTaskId(raw: unknown): string | null {
  let arr: unknown[] | null = null
  if (raw && typeof raw === 'object') {
    const r = raw as { result?: unknown[] }
    if (Array.isArray(r.result)) arr = r.result
    else if (Array.isArray(raw)) arr = raw
  }
  const t = (arr?.[0] ?? null) as Record<string, unknown> | null
  if (!t) return null
  return (t.taskId as string) || (t.id as string) || null
}

/**
 * 解析 taskId：优先直传 taskId，否则按 tbId 短编号实时查询。
 */
async function resolveTaskId(taskIdArg: string | undefined, tbId: string | undefined) {
  if (taskIdArg) return taskIdArg
  if (!tbId) throw new Error('必须提供 tbId 或 taskId 之一')
  const taskId = extractTaskId(await getTaskDetail(tbId))
  if (!taskId) throw new Error(`按短编号 ${tbId} 未查到任务`)
  return taskId
}

/**
 * 发表任务评论核心函数。
 * @param options.taskId 可选，任务长 id
 * @param options.tbId 可选，任务短编号（如 LTNQ-19995）
 * @param options.content 必填，评论内容（支持 markdown）
 * @param options.renderMode 可选，评论渲染格式（默认 markdown）
 * @param options.fileTokens 可选，附件文件 token 列表
 * @param options.mentionUserIds 可选，需要 @ 的用户 id 列表
 * @param options.isDingtalkPM 可选，是否钉钉私聊提醒被 @ 成员（默认 true）
 * @returns 评论发送结果对象（由 @easywork/teambition addTaskComment 返回）
 */
export async function addTaskCommentTool(options: AddTaskCommentOptions): Promise<unknown> {
  const {
    taskId: taskIdArg,
    tbId,
    content,
    renderMode,
    fileTokens,
    mentionUserIds,
    isDingtalkPM,
  } = options

  if (!content) {
    throw new Error('缺少必填参数：--content（评论内容）')
  }
  if (mentionUserIds && mentionUserIds.length > MENTION_LIMIT) {
    throw new Error(`mentionUserIds 超过单次上限 ${MENTION_LIMIT}（当前 ${mentionUserIds.length}）`)
  }

  const taskId = await resolveTaskId(taskIdArg, tbId)

  const payload: {
    content: string
    renderMode: string
    fileTokens?: string[]
    mentionUserIds?: string[]
    isDingtalkPM?: boolean
  } = {
    content,
    renderMode: renderMode !== undefined ? renderMode : 'markdown',
  }
  if (fileTokens !== undefined) payload.fileTokens = fileTokens
  if (mentionUserIds !== undefined) {
    payload.mentionUserIds = mentionUserIds
    // @ 成员时显式开启钉钉私聊提醒（接口文档默认 true，但应用身份下实测可能不推送）
    payload.isDingtalkPM = isDingtalkPM !== undefined ? isDingtalkPM : true
  }

  return addTaskComment(taskId, payload)
}
