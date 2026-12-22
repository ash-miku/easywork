#!/usr/bin/env node
/**
 * 发表任务评论（CLI 调试入口 + 核心函数）。
 * 用法: node addTaskComment.js --tb-id <短编号> --content <评论内容>
 */
import {
  getTaskDetail,
  addTaskComment,
  createUploadToken,
  ossFormUpload,
  guessMimeType,
} from '@easywork/teambition'

/** 评论附件（调用方提供文件名与 base64 内容，server 侧上传）。 */
export interface CommentFileInput {
  /** 文件名（含扩展名，用于推断 mimeType 与上传凭证） */
  filename: string
  /** 文件内容（base64 编码） */
  contentBase64: string
}

/** addTaskComment 工具 options。 */
export interface AddTaskCommentOptions {
  taskId?: string
  tbId?: string
  content?: string
  renderMode?: string
  fileTokens?: string[]
  /** 可选。附件内容列表（截图/附件），逐个上传为评论附件并合并进 fileTokens */
  files?: CommentFileInput[]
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
 * @param options.fileTokens 可选，附件文件 token 列表（已上传的 TB 文件 token）
 * @param options.files 可选，附件内容列表（filename + contentBase64），逐个上传为评论附件
 * @param options.mentionUserIds 可选，需要 @ 的用户 id 列表
 * @param options.isDingtalkPM 可选，是否钉钉私聊提醒被 @ 成员（默认 true）
 * @returns 评论发送结果对象 + uploadedTokens（本次由 files 上传得到的 token）
 */
export async function addTaskCommentTool(options: AddTaskCommentOptions): Promise<unknown> {
  const {
    taskId: taskIdArg,
    tbId,
    content,
    renderMode,
    fileTokens,
    files,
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

  // 附件内容先上传为评论附件（category=attachment），与显式 fileTokens 合并
  const uploadedTokens: string[] = []
  if (files !== undefined && files.length > 0) {
    for (const file of files) {
      const filename = String(file?.filename ?? '').trim()
      const body = Buffer.from(String(file?.contentBase64 ?? ''), 'base64')
      if (!filename || body.byteLength === 0) {
        throw new Error('files 项必须包含非空 filename 与 contentBase64')
      }
      const cred = await createUploadToken({
        scope: `task:${taskId}`,
        fileName: filename,
        fileSize: body.byteLength,
        fileType: guessMimeType(filename),
        category: 'attachment',
      })
      await ossFormUpload(cred, body)
      uploadedTokens.push(cred.token)
      console.error(`已上传附件：${filename} → ${cred.token}`)
    }
  }
  const allTokens = [...(fileTokens ?? []), ...uploadedTokens]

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
  if (allTokens.length > 0) payload.fileTokens = allTokens
  if (mentionUserIds !== undefined) {
    payload.mentionUserIds = mentionUserIds
    // @ 成员时显式开启钉钉私聊提醒（接口文档默认 true，但应用身份下实测可能不推送）
    payload.isDingtalkPM = isDingtalkPM !== undefined ? isDingtalkPM : true
  }

  const result = (await addTaskComment(taskId, payload)) as Record<string, unknown>
  return uploadedTokens.length > 0 ? { ...result, uploadedTokens } : result
}
