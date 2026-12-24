#!/usr/bin/env node
/**
 * 发表任务评论（CLI 调试入口 + 核心函数）。
 * 用法: node addTaskComment.js --tb-id <短编号> --content <评论内容>
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import {
  getTaskDetail,
  addTaskComment,
  createUploadToken,
  ossFormUpload,
  guessMimeType,
  type AddTaskCommentPayload,
  type UploadToken,
} from '@easywork/teambition'

/** 评论附件：支持传 base64 内容，或本地文件路径 filePath（stdio 模式下推荐，避免大截图撑爆上下文）。 */
export type CommentFileInput =
  | {
      /** 文件名（含扩展名，用于推断 mimeType 与上传凭证） */
      filename: string
      /** 文件内容（base64 编码） */
      contentBase64: string
      filePath?: undefined
    }
  | {
      /** 本地文件绝对/相对路径（优先使用，自动读取文件体并校验大小） */
      filePath: string
      /** 可选，覆盖上传时的展示文件名（缺省取 filePath basename） */
      filename?: string
      contentBase64?: undefined
    }

/** addTaskComment 工具 options。 */
export interface AddTaskCommentOptions {
  taskId?: string
  tbId?: string
  content?: string
  renderMode?: string
  fileTokens?: string[]
  /** 可选。附件列表（base64 或本地 filePath），逐个上传为评论附件并合并进 fileTokens */
  files?: CommentFileInput[]
  mentionUserIds?: string[]
  isDingtalkPM?: boolean
}

/** 外部依赖集合（用于单元测试注入）。 */
export interface AddTaskCommentDeps {
  getTaskDetail: (shortIds: string | string[]) => Promise<unknown>
  addTaskComment: (taskId: string, payload: AddTaskCommentPayload) => Promise<unknown>
  createUploadToken: (params: {
    scope: string
    fileName: string
    fileSize: number
    fileType: string
    category?: string
  }) => Promise<UploadToken>
  ossFormUpload: (cred: Pick<UploadToken, 'upload' | 'form'>, body: Buffer) => Promise<void>
}

const DEFAULT_DEPS: AddTaskCommentDeps = {
  getTaskDetail,
  addTaskComment,
  createUploadToken,
  ossFormUpload,
}

const MENTION_LIMIT = 30
/** 单附件体积上限（20 MB），防止误传超大文件撑爆内存/请求。 */
const MAX_UPLOAD_FILE_BYTES = 20 * 1024 * 1024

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
async function resolveTaskId(
  taskIdArg: string | undefined,
  tbId: string | undefined,
  deps: AddTaskCommentDeps,
) {
  if (taskIdArg) return taskIdArg
  if (!tbId) throw new Error('必须提供 tbId 或 taskId 之一')
  const taskId = extractTaskId(await deps.getTaskDetail(tbId))
  if (!taskId) throw new Error(`按短编号 ${tbId} 未查到任务`)
  return taskId
}

/** 读取单条附件入参为 { filename, body }，兼容 filePath 与 contentBase64 两种形态。 */
function resolveCommentFile(file: CommentFileInput): { filename: string; body: Buffer } {
  const filePath = typeof file?.filePath === 'string' ? file.filePath.trim() : ''
  if (filePath) {
    if (!existsSync(filePath)) {
      throw new Error(`附件文件不存在：${filePath}`)
    }
    const stat = statSync(filePath)
    if (!stat.isFile()) {
      throw new Error(`附件路径不是普通文件：${filePath}`)
    }
    if (stat.size === 0) {
      throw new Error(`附件文件为空：${filePath}`)
    }
    if (stat.size > MAX_UPLOAD_FILE_BYTES) {
      throw new Error(
        `附件文件超过大小上限 ${MAX_UPLOAD_FILE_BYTES / (1024 * 1024)}MB：${filePath}（${stat.size} 字节）`,
      )
    }
    const filename = String(file.filename ?? '').trim() || basename(filePath)
    return { filename, body: readFileSync(filePath) }
  }

  const filename = String(file?.filename ?? '').trim()
  const body = Buffer.from(String(file?.contentBase64 ?? ''), 'base64')
  if (!filename || body.byteLength === 0) {
    throw new Error(
      'files 项必须提供有效的 { filePath, filename? } 或非空的 { filename, contentBase64 }',
    )
  }
  if (body.byteLength > MAX_UPLOAD_FILE_BYTES) {
    throw new Error(
      `附件内容超过大小上限 ${MAX_UPLOAD_FILE_BYTES / (1024 * 1024)}MB：${filename}（${body.byteLength} 字节）`,
    )
  }
  return { filename, body }
}

/**
 * 发表任务评论核心函数。
 * @param options.taskId 可选，任务长 id
 * @param options.tbId 可选，任务短编号（如 LTNQ-19995）
 * @param options.content 必填，评论内容（支持 markdown）
 * @param options.renderMode 可选，评论渲染格式（默认 markdown）
 * @param options.fileTokens 可选，附件文件 token 列表（已上传的 TB 文件 token）
 * @param options.files 可选，附件列表（支持 { filePath, filename? } 或 { filename, contentBase64 }），逐个上传为评论附件
 * @param options.mentionUserIds 可选，需要 @ 的用户 id 列表
 * @param options.isDingtalkPM 可选，是否钉钉私聊提醒被 @ 成员（默认 true）
 * @param deps 可选，依赖注入（单测用）
 * @returns 评论发送结果对象 + uploadedTokens（本次由 files 上传得到的 token）
 */
export async function addTaskCommentTool(
  options: AddTaskCommentOptions,
  deps: AddTaskCommentDeps = DEFAULT_DEPS,
): Promise<unknown> {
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

  const taskId = await resolveTaskId(taskIdArg, tbId, deps)

  // 附件内容先上传为评论附件（category=attachment），与显式 fileTokens 合并
  const uploadedTokens: string[] = []
  if (files !== undefined && files.length > 0) {
    for (const file of files) {
      const { filename, body } = resolveCommentFile(file)
      const cred = await deps.createUploadToken({
        scope: `task:${taskId}`,
        fileName: filename,
        fileSize: body.byteLength,
        fileType: guessMimeType(filename),
        category: 'attachment',
      })
      await deps.ossFormUpload(cred, body)
      uploadedTokens.push(cred.token)
      console.error(`已上传附件：${filename} → ${cred.token}`)
    }
  }
  const allTokens = [...(fileTokens ?? []), ...uploadedTokens]

  const payload: AddTaskCommentPayload = {
    content,
    renderMode: renderMode !== undefined ? renderMode : 'markdown',
  }
  if (allTokens.length > 0) payload.fileTokens = allTokens
  if (mentionUserIds !== undefined) {
    payload.mentionUserIds = mentionUserIds
    // @ 成员时显式开启钉钉私聊提醒（接口文档默认 true，但应用身份下实测可能不推送）
    payload.isDingtalkPM = isDingtalkPM !== undefined ? isDingtalkPM : true
  }

  const result = (await deps.addTaskComment(taskId, payload)) as Record<string, unknown>
  return uploadedTokens.length > 0 ? { ...result, uploadedTokens } : result
}
