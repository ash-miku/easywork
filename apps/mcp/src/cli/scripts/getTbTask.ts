import { writeFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  getTaskDetail,
  getRtfRenders,
  searchScenarioFieldConfig,
  type TbRtfRenderEntry,
} from '@easywork/teambition'
import { buildTaskUrl } from '../utils/buildTaskUrl'
import { resolveWorkflowRoot } from '../utils/projectRoot'
import { taskFilePath, ensureMetaDir } from '../utils/taskMeta'
import {
  extractImageUrls,
  fetchImagesBatch,
  withImages,
  type FetchImageItem,
  type ImageMeta,
} from '../utils/imageFetch'

/** 只保留需要的字段，其余丢弃，避免上下文浪费 */
interface PickedTask {
  ancestorIds?: string[]
  content?: string
  customfields?: unknown
  note?: string
  projectId?: string
  sfcId?: string
  sprintId?: string
  taskId?: string
  tfsId?: string
}
const pickFields = (task: Record<string, unknown>): PickedTask => {
  const { ancestorIds, content, customfields, note, projectId, sfcId, sprintId, taskId, tfsId } =
    task
  return {
    ancestorIds,
    content,
    customfields,
    note,
    projectId,
    sfcId,
    sprintId,
    taskId,
    tfsId,
  } as PickedTask
}

/** 从 URL 中取去查询参数后的路径部分用于去重（防止 html 与 attachments 同一 OSS 对象不同签名重复）。 */
function urlPathKey(url: string): string {
  try {
    const u = new URL(url)
    return `${u.origin}${u.pathname}`
  } catch {
    return url.split('?')[0] ?? url
  }
}

/**
 * 从 Teambition 富文本渲染条目提取图片预签名 URL（按 HTML 出现顺序优先，再用 rtfValueToken.attachments 兜底去重）。
 * @param entry `/v3/task/rtf/render` 单条返回
 * @returns 去重且保序的图片下载 URL 列表
 */
export function extractRtfImageUrls(entry: TbRtfRenderEntry): string[] {
  const urls: string[] = []
  const seenKeys = new Set<string>()
  const pushUrl = (u: string): void => {
    const trimmed = u.trim()
    if (!/^https?:\/\//i.test(trimmed)) return
    const key = urlPathKey(trimmed)
    if (seenKeys.has(key)) return
    seenKeys.add(key)
    urls.push(trimmed)
  }

  // 1. 优先从渲染 HTML 抽 <img src="...">，保证图片顺序与正文一致
  if (entry.html) {
    for (const ref of extractImageUrls(entry.html)) {
      pushUrl(ref.url)
    }
  }

  // 2. 兜底从 rtfValueToken.attachments 补齐未在 HTML 出现的附件图
  if (entry.rtfValueToken) {
    try {
      const parsed = JSON.parse(entry.rtfValueToken) as {
        attachments?: Record<string, unknown>
      }
      if (parsed.attachments && typeof parsed.attachments === 'object') {
        for (const val of Object.values(parsed.attachments)) {
          if (typeof val === 'string') pushUrl(val)
        }
      }
    } catch {
      // rtfValueToken 非 JSON 时忽略
    }
  }

  return urls
}

/** 从任务的 customfields 中收集非空富文本字段的 cfId 列表。 */
function collectRtfCustomfieldIds(customfields: unknown): string[] {
  if (!Array.isArray(customfields)) return []
  const ids: string[] = []
  for (const cf of customfields) {
    if (!cf || typeof cf !== 'object') continue
    const rec = cf as { cfId?: unknown; type?: unknown; value?: unknown }
    if (
      rec.type === 'rtf' &&
      typeof rec.cfId === 'string' &&
      rec.cfId &&
      Array.isArray(rec.value) &&
      rec.value.length > 0
    ) {
      ids.push(rec.cfId)
    }
  }
  return ids
}

/** getTbTask options。 */
export interface GetTbTasksOptions {
  /** 必填。逗号分隔的任务短编号列表（如 LTNQ-19995,LTNQ-19996） */
  shortIds: string
  /** 可选。为 true 时按短编号写入 workflow/<shortId>/task.json（一任务一目录），否则返回结果对象 */
  out?: boolean
  /** 可选。是否拉取任务描述及富文本自定义字段里的图片并作为多模态图片块返回（默认 !out 时为 true） */
  includeImages?: boolean
}

/**
 * 查询 Teambition 任务详情：提取白名单字段、映射任务类型名（sfcName）、拼接前台链接，
 * 并可选自动拉取富文本内嵌图片（解决纯文本 note 仅显示 `[图片]` 占位符的问题）。
 * @param options.shortIds 必填，逗号分隔的短编号
 * @param options.out 可选，写入文件模式开关
 * @param options.includeImages 可选，是否拉取内嵌图片（非 out 模式默认 true）
 * @returns 不带 out：单任务返回对象、多任务返回数组（有图片时经 MediaResult 附带 MCP image blocks）；带 out：{ written: string[] }
 */
export async function getTbTasks(options: GetTbTasksOptions): Promise<unknown> {
  const { shortIds: shortIdsRaw, out } = options
  const includeImages = options.includeImages ?? !out

  // 1. 必填校验
  if (shortIdsRaw === undefined || shortIdsRaw === null) {
    throw new Error('缺少必填参数：shortIds')
  }

  // 2. 逗号分隔的 shortIds 拆成数组（兼容空格）
  const shortIds = String(shortIdsRaw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (shortIds.length === 0) {
    throw new Error(`shortIds 不能为空：${shortIdsRaw}`)
  }

  // 3. 查询任务详情（过程信息走 stderr）
  console.error(`shortIds : ${shortIds.join(', ')}`)

  const detail = (await getTaskDetail(shortIds)) as { result?: Record<string, unknown>[] }
  const tasks: Record<string, unknown>[] = Array.isArray(detail?.result) ? detail.result : []
  console.error(`命中任务 : ${tasks.length}`)

  // 4. 只提取白名单字段
  const picked = tasks.map(pickFields)

  // 5. 按任务涉及的项目查询任务类型（scenariofieldconfig），
  //    构建 sfcId -> name 映射表（跨项目时各查一次，避免错误映射）
  const projectIds = [...new Set(picked.map((t) => t.projectId).filter(Boolean))] as string[]
  const sfcNameMap: Record<string, string> = {}
  for (const projectId of projectIds) {
    const sfcRes = (await searchScenarioFieldConfig(projectId)) as {
      result?: Array<{ id: string; name: string }>
    }
    for (const sfc of sfcRes?.result || []) {
      sfcNameMap[sfc.id] = sfc.name
    }
  }

  // 6. 用 sfcId 映射出任务类型名 sfcName，拼到结果上
  const missing = new Set<string>()
  const result: Array<
    PickedTask & { sfcName: string | null; link: string | null; images?: ImageMeta[] }
  > = picked.map((t) => {
    const sfcName = t.sfcId ? sfcNameMap[t.sfcId] : undefined
    if (t.sfcId && sfcName === undefined) missing.add(t.sfcId)
    // 拼接任务前台链接（缺 id 时留空，不影响主流程）
    let link: string | null
    try {
      link = buildTaskUrl(t.projectId || '', t.sprintId || '', t.taskId || '')
    } catch {
      link = null
    }
    return { ...t, sfcName: sfcName ?? null, link }
  })

  if (missing.size) {
    console.error(`未匹配到任务类型的 sfcId：${[...missing].join(', ')}`)
  }

  // 6.5. 拉取任务富文本（note + type=rtf 的 customfields）中的真实图片
  let loadedAttachments: Awaited<ReturnType<typeof fetchImagesBatch>>['attachments'] = []
  if (includeImages && result.length > 0) {
    const rtfFields: string[] = []
    for (const t of result) {
      if (!t.taskId) continue
      if (t.note && t.note.trim().length > 0) {
        rtfFields.push(`${t.taskId}:note`)
      }
      for (const cfId of collectRtfCustomfieldIds(t.customfields)) {
        rtfFields.push(`${t.taskId}:cf:${cfId}`)
      }
    }

    const rtfByTask = new Map<string, TbRtfRenderEntry[]>()
    if (rtfFields.length > 0) {
      try {
        const entries = await getRtfRenders(rtfFields)
        for (const entry of entries) {
          const list = rtfByTask.get(entry.taskId) ?? []
          list.push(entry)
          rtfByTask.set(entry.taskId, list)
        }
      } catch (err) {
        console.error(
          `拉取 Teambition 富文本图片失败（已降级为纯文本）：${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }

    // 按任务汇总所有待拉取的图片 URL
    const fetchItems: Array<FetchImageItem & { taskIndex: number }> = []
    for (let i = 0; i < result.length; i++) {
      const t = result[i]!
      const taskLabel = t.content ? `${t.content}` : (t.taskId ?? `task-${i + 1}`)
      const seenPathKeys = new Set<string>()
      const addUrl = (url: string, source: string): void => {
        const key = urlPathKey(url)
        if (seenPathKeys.has(key)) return
        seenPathKeys.add(key)
        fetchItems.push({
          taskIndex: i,
          url,
          source,
          label: `${taskLabel} (${source})`,
        })
      }

      const entries = t.taskId ? (rtfByTask.get(t.taskId) ?? []) : []
      for (const entry of entries) {
        for (const url of extractRtfImageUrls(entry)) {
          addUrl(url, entry.rtfField || 'note')
        }
      }

      // 兜底提取纯文本 note 里直接写的外链图片
      if (t.note) {
        for (const ref of extractImageUrls(t.note)) {
          if (/^https?:\/\//i.test(ref.url)) {
            addUrl(ref.url, 'note')
          }
        }
      }
    }

    if (fetchItems.length > 0) {
      const { attachments, metas } = await fetchImagesBatch(fetchItems)
      loadedAttachments = attachments
      const metaByUrl = new Map<string, ImageMeta>()
      for (const m of metas) {
        if (m.url) metaByUrl.set(m.url, m)
      }
      for (let i = 0; i < result.length; i++) {
        const taskMetas = fetchItems
          .filter((item) => item.taskIndex === i)
          .map((item) => metaByUrl.get(item.url))
          .filter((m): m is ImageMeta => m !== undefined)
        if (taskMetas.length > 0) {
          result[i]!.images = taskMetas
        }
      }
    }
  }

  // 7. 输出
  //    带 out 时：一个 shortId 一个文件，文件内容为该任务对象（不套数组）；
  //               未命中该 shortId 的文件不生成，并在 stderr 提示。
  //    不带 out 时：返回结果，单任务输出对象、多任务输出数组。
  if (out) {
    // 固定写入插件根目录下的 workflow/<shortId>/，一个 shortId 一个子目录（流程实例）
    const outDir = resolveWorkflowRoot()
    // shortId（如 LTNQ-19995）的数字部分等于任务的 uniqueId（如 19995），
    // 按数字对齐，不依赖后端是否返回 shortId/前缀，也不受返回顺序影响
    const byNumber = new Map<string, (typeof result)[number]>(
      tasks.map((raw, i) => [String(raw.uniqueId), result[i]!]),
    )
    const written: string[] = []
    for (const shortId of shortIds) {
      const num = shortId.split('-').pop()!
      const item = byNumber.get(num)
      if (!item) {
        console.error(`未命中 ${shortId}，跳过写文件`)
        continue
      }
      const taskDir = resolve(outDir, shortId)
      mkdirSync(taskDir, { recursive: true })
      ensureMetaDir(taskDir)
      const file = taskFilePath(taskDir, 'task.json')
      writeFileSync(file, JSON.stringify(item, null, 2) + '\n', 'utf8')
      written.push(file)
      console.error(`已写入：${file}`)
    }
    return { written }
  }

  const payload = result.length === 1 ? result[0] : result
  if (loadedAttachments.length > 0) {
    return withImages(payload, loadedAttachments)
  }
  return payload
}
