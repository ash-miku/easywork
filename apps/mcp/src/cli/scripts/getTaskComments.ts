/**
 * getTaskComments — 拉取 Teambition 任务评论（正文 markdown/html、创建人、时间、附件信息）。
 *
 * 原子工具：只拉评论列表，附件信息（fileToken 等）作为评论字段直接返回，不落盘；
 * 附件下载由调用方按 fileToken 自行处理。
 */
import { getTaskDetail, getTaskComments } from '@easywork/teambition'
import type { TbTaskComment } from '@easywork/teambition'

/** getTaskComments options。 */
export interface GetTaskCommentsOptions {
  /** 必填。任务短编号（形如 LTNQ-19995） */
  task: string
}

/** getTaskComments 返回（评论列表）。 */
export interface GetTaskCommentsResult {
  taskId: string
  /** 评论数 */
  count: number
  comments: TbTaskComment[]
}

/**
 * 拉取任务评论：短编号换 taskId → 活动流拉全部评论。
 * 过程信息走 stderr；结果以返回值交给域层。
 * @param options 见 GetTaskCommentsOptions
 */
export async function getTaskCommentsForTask(
  options: GetTaskCommentsOptions,
): Promise<GetTaskCommentsResult> {
  const task = String(options.task ?? '').trim()
  if (!task) {
    throw new Error('缺少必填参数：task（任务短编号，形如 LTNQ-19995）')
  }

  const detail = (await getTaskDetail(task)) as { result?: Record<string, unknown>[] }
  const task0 = detail?.result?.[0]
  if (!task0?.taskId) {
    throw new Error(`未命中任务：${task}`)
  }
  const taskId = String(task0.taskId)
  console.error(`taskId : ${taskId}`)

  const comments = await getTaskComments(taskId)
  console.error(`评论数 : ${comments.length}`)

  return { taskId, count: comments.length, comments }
}
