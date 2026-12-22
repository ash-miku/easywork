/**
 * getTaskComments — 拉取 Teambition 任务评论（正文 markdown、创建人、时间、附件信息）。
 *
 * 原子工具：只拉评论列表，附件信息（fileToken 等）作为评论字段直接返回，不落盘；
 * 附件下载由调用方按 fileToken 自行处理（tb_download_comment_files）。
 * 富文本评论的 html 正文自动转 markdown（省 token）；markdown 评论原样返回。
 */
import { getTaskDetail, getTaskComments } from '@easywork/teambition'
import type { TbTaskComment } from '@easywork/teambition'
import { htmlToMarkdown } from '../utils/htmlToMarkdown'

/** getTaskComments options。 */
export interface GetTaskCommentsOptions {
  /** 必填。任务短编号（形如 LTNQ-19995） */
  task: string
}

/** 依赖注入（测试替换用；缺省绑定 @easywork/teambition 实现）。 */
export interface GetTaskCommentsDeps {
  getDetail?: typeof getTaskDetail
  getComments?: typeof getTaskComments
}

/** 富文本正文嗅探：命中常见块级/行内标签才做 html→markdown 转换（markdown 评论可能含字面 <）。 */
const LOOKS_HTML =
  /<\/?(p|div|article|h[1-6]|ul|ol|li|table|blockquote|pre|br|strong|b|em|i|img|a)\b/i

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
  deps: GetTaskCommentsDeps = {},
): Promise<GetTaskCommentsResult> {
  const task = String(options.task ?? '').trim()
  if (!task) {
    throw new Error('缺少必填参数：task（任务短编号，形如 LTNQ-19995）')
  }

  const getDetail = deps.getDetail ?? getTaskDetail
  const getComments = deps.getComments ?? getTaskComments
  const detail = (await getDetail(task)) as { result?: Record<string, unknown>[] }
  const task0 = detail?.result?.[0]
  if (!task0?.taskId) {
    throw new Error(`未命中任务：${task}`)
  }
  const taskId = String(task0.taskId)
  console.error(`taskId : ${taskId}`)

  const raw = await getComments(taskId)
  const comments: TbTaskComment[] = raw.map((c) =>
    LOOKS_HTML.test(c.content) ? { ...c, content: htmlToMarkdown(c.content) } : c,
  )
  console.error(`评论数 : ${comments.length}`)

  return { taskId, count: comments.length, comments }
}
