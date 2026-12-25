#!/usr/bin/env node
/**
 * 更新 Teambition 任务/缺陷的标题与/或备注（原子工具核心函数）。
 * 支持 tbId / taskId 定位任务，至少传入 content 或 note 之一（未传字段保持原值不变）；
 * 非空 note 自动经 createRtfToken 转富文本渲染（失败静默降级纯文本），并在写后回查校验生效。
 */
import {
  createRtfToken,
  getTaskContentAndNote,
  getTaskDetail,
  updateTaskContent,
  updateTaskNote,
  type TaskContentAndNote,
  type UpdateTaskContentResult,
  type UpdateTaskNoteOptions,
  type UpdateTaskNoteResult,
} from '@easywork/teambition'

/** tb_update_task 工具入参。 */
export interface UpdateTaskToolOptions {
  /** 可选。任务短编号（如 PROJ-101）；与 taskId 至少提供一个 */
  tbId?: string
  /** 可选。任务长 id（优先于 tbId） */
  taskId?: string
  /** 可选。新任务标题（不可为空白；未传保持原值不变） */
  content?: string
  /** 可选。新任务描述/备注（支持 markdown；传 "" 清空备注；未传保持原值不变） */
  note?: string
}

/** tb_update_task 工具返回值。 */
export interface UpdateTaskToolResult {
  taskId: string
  tbId?: string
  updatedFields: Array<'content' | 'note'>
  content: string
  note: string
  noteRenderMode?: 'rtf' | 'plain'
  updated?: string
  verified: true
}

/** 外部依赖集合（用于单元测试注入）。 */
export interface UpdateTaskDeps {
  getTaskDetail: (shortIds: string | string[]) => Promise<unknown>
  createRtfToken: (scope: string, markdown: string) => Promise<string>
  updateTaskContent: (taskId: string, content: string) => Promise<UpdateTaskContentResult>
  updateTaskNote: (
    taskId: string,
    note: string,
    options?: UpdateTaskNoteOptions,
  ) => Promise<UpdateTaskNoteResult>
  getTaskContentAndNote: (taskId: string) => Promise<TaskContentAndNote>
}

const DEFAULT_DEPS: UpdateTaskDeps = {
  getTaskDetail,
  createRtfToken,
  updateTaskContent,
  updateTaskNote,
  getTaskContentAndNote,
}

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

async function resolveTaskId(
  taskIdArg: string | undefined,
  tbId: string | undefined,
  deps: UpdateTaskDeps,
): Promise<string> {
  const tid = taskIdArg?.trim()
  if (tid) return tid
  const shortId = tbId?.trim()
  if (!shortId) throw new Error('必须提供 tbId 或 taskId 之一')
  const taskId = extractTaskId(await deps.getTaskDetail(shortId))
  if (!taskId) throw new Error(`按短编号 ${shortId} 未查到任务`)
  return taskId
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

/**
 * 修改 Teambition 任务标题与/或备注并回查校验生效。
 * @param options 入参（tbId/taskId 至少一个；content/note 至少一个）
 * @param deps 可选依赖注入（测试用）
 */
export async function updateTaskTool(
  options: UpdateTaskToolOptions,
  deps: UpdateTaskDeps = DEFAULT_DEPS,
): Promise<UpdateTaskToolResult> {
  const hasContent = options.content !== undefined
  const hasNote = options.note !== undefined

  if (!hasContent && !hasNote) {
    throw new Error('至少需要提供一个待更新字段（content 或 note）')
  }

  let targetContent: string | undefined
  if (hasContent) {
    const trimmed = String(options.content).trim()
    if (!trimmed) {
      throw new Error('content 不能为空白')
    }
    targetContent = trimmed
  }

  const targetNote = hasNote ? String(options.note) : undefined

  const tbId = options.tbId?.trim() || undefined
  const taskId = await resolveTaskId(options.taskId, tbId, deps)

  const requestedFields: Array<'content' | 'note'> = [
    ...(hasContent ? (['content'] as const) : []),
    ...(hasNote ? (['note'] as const) : []),
  ]
  console.error(`updateTask taskId=${taskId} fields=${requestedFields.join(',')}`)

  const updatedFields: Array<'content' | 'note'> = []
  let latestUpdated: string | undefined
  let noteRenderMode: 'rtf' | 'plain' | undefined

  if (targetContent !== undefined) {
    const contentRes = await deps.updateTaskContent(taskId, targetContent)
    updatedFields.push('content')
    if (contentRes.updated) latestUpdated = contentRes.updated
  }

  if (targetNote !== undefined) {
    let rtfValueToken: string | undefined
    if (targetNote.trim()) {
      try {
        const tok = await deps.createRtfToken(`task:${taskId}`, targetNote)
        if (tok) rtfValueToken = tok
      } catch (err) {
        console.error(
          `生成备注富文本 token 失败（将降级纯文本 note 提交）：${err instanceof Error ? err.message : err}`,
        )
      }
    }

    try {
      const noteRes = await deps.updateTaskNote(
        taskId,
        targetNote,
        rtfValueToken ? { rtfValueToken } : undefined,
      )
      updatedFields.push('note')
      noteRenderMode = rtfValueToken ? 'rtf' : 'plain'
      if (noteRes.updated) latestUpdated = noteRes.updated
    } catch (err) {
      if (updatedFields.includes('content')) {
        const msg = err instanceof Error ? err.message : String(err)
        throw new Error(`任务标题已更新成功，但更新备注失败：${msg}`, { cause: err })
      }
      throw err
    }
  }

  const verified = await deps.getTaskContentAndNote(taskId)

  if (targetContent !== undefined && verified.content !== targetContent) {
    throw new Error(
      `修改任务标题后回查校验不一致：期望「${targetContent}」，实际「${verified.content}」`,
    )
  }

  if (
    targetNote !== undefined &&
    normalizeLineEndings(verified.note) !== normalizeLineEndings(targetNote)
  ) {
    throw new Error(
      `修改任务备注后回查校验不一致：期望长度 ${targetNote.length}，实际长度 ${verified.note.length}`,
    )
  }

  return {
    taskId,
    ...(tbId ? { tbId } : {}),
    updatedFields,
    content: verified.content,
    note: verified.note,
    ...(noteRenderMode ? { noteRenderMode } : {}),
    ...(latestUpdated ? { updated: latestUpdated } : {}),
    verified: true,
  }
}
