#!/usr/bin/env node
/**
 * figmaToCode — Figma 设计稿 → React JSX（确定性优先管道）。
 *
 * 用法：node figmaToCode.js <figmaUrl>
 *
 * 管道：request 拿完整节点树 → loadRegistry → simplifyTree → serializeTree → 返回 { tsx, meta, ir }。
 * 确定性部分（映射/黑盒/散装转换/序列化）全在此完成，不调 LLM；全部产物以内容形式返回，不落盘。
 */
import { request } from '@easywork/figma'
import { loadRegistry, loadLayoutConfig, loadTextConfig } from '../utils/figmaRegistry'
import { simplifyTree, type SimplifiedNode } from '../utils/figmaSimplify'
import { serializeTree, type SerializeResult } from '../utils/figmaJsxSerializer'
import { detectRepeatGroups, type RepeatGroup } from '../utils/figmaRepeatDetect'
import { extractIrFrame } from '../utils/figmaIrExtract'
import type { FigmaComponentsMap, FigmaComponentSetsMap } from '../utils/figmaIr'
import { isPrototypeFolder, loadNodeTree } from '../utils/figmaCache'
import { fetchImagesBatch, withImages, type ImageMeta } from '../utils/imageFetch'

/** 解析 Figma URL → { fileKey, nodeId }。 */
export function parseFigmaUrl(input: string): { fileKey: string; nodeId: string } {
  const url = new URL(input)
  const segments = url.pathname.split('/').filter(Boolean)
  if (segments.length < 2 || segments[0]!.toLowerCase() !== 'design') {
    throw new Error(`path 格式非法，期望 /design/<fileKey>/...，实际：${url.pathname}`)
  }
  const fileKey = segments[1]!
  const nodeIdRaw = url.searchParams.get('node-id') ?? extractNodeIdFromHash(url.hash)
  if (!nodeIdRaw) throw new Error('缺少 node-id 参数，无法定位节点')
  return { fileKey, nodeId: nodeIdRaw.replace(/-/g, ':') }
}

export function extractNodeIdFromHash(hash: string): string | null {
  if (!hash) return null
  const h = hash.startsWith('#') ? hash.slice(1) : hash
  const eqMatch = h.match(/node-id=([^&]+)/i)
  if (eqMatch) return eqMatch[1]!
  if (/^\d+-\d+$/.test(h)) return h
  return null
}

/** Figma 文件下载类请求超时：大文件（v6.0.0+）实测 2 分钟以上，60s 会误报超时。 */
export const FILE_REQUEST_TIMEOUT = 180000

/**
 * 加载 Figma 节点树（版本感知缓存，见 figmaCache.loadNodeTree）+ 设计稿校验。
 * 缓存落 `<项目根>/.yunqudev/figma/<fileKey>/<nodeId>/tree.json`，文件更新（version/
 * lastModified 变化）后自动失效重拉。文件夹名为「原型」时抛错拦截（原型不走转码）。
 * @param _input 原始输入 URL（保留签名兼容）
 * @param fileKey Figma fileKey
 * @param nodeId 冒号格式 nodeId
 * @param fetcher 请求函数（默认真实 Figma API，测试注入用）
 * @returns document 为节点树根；components/componentSets 为 Figma 响应自带的组件映射
 */
export async function loadFigmaNodeTree(
  _input: string,
  fileKey: string,
  nodeId: string,
  fetcher: typeof request = request,
): Promise<{
  document: Record<string, unknown> | undefined
  components?: FigmaComponentsMap
  componentSets?: FigmaComponentSetsMap
}> {
  const { tree, folderName } = await loadNodeTree(fileKey, nodeId, fetcher)
  if (isPrototypeFolder(folderName)) {
    throw new Error(
      `该文件所在文件夹为「${folderName}」，属于原型，不做代码转换。` +
        `请用 figma_analyze 提取需求注释，并提供设计稿链接后用 figma_to_code。`,
    )
  }
  return {
    document: tree.document,
    ...(tree.components ? { components: tree.components as FigmaComponentsMap } : {}),
    ...(tree.componentSets ? { componentSets: tree.componentSets as FigmaComponentSetsMap } : {}),
  }
}

/** 递归收集简化树中的所有唯一 Figma imageRef。 */
function collectImageRefs(node: SimplifiedNode, out = new Set<string>()): Set<string> {
  if (node.imageRef) out.add(node.imageRef)
  for (const child of node.children ?? []) {
    collectImageRefs(child, out)
  }
  return out
}

/**
 * 画板拆分判定：传入节点是 CANVAS / SECTION，或直接子节点含 ≥2 个 FRAME 时按画板拆分。
 * @param root 节点树根
 * @returns 是否需要拆分
 */
export function shouldSplitFrames(root: Record<string, unknown>): boolean {
  const type = String(root.type ?? '')
  if (type === 'CANVAS' || type === 'SECTION') return true
  const children = (root.children as Record<string, unknown>[] | undefined) ?? []
  return children.filter((c) => String(c.type ?? '') === 'FRAME').length >= 2
}

/** figmaToCode 可选参数。 */
export interface FigmaToCodeOptions {
  /** 单画板时是否调用 Figma Images API 拉取目标节点 PNG 预览图并以原生 MCP 图片块返回（默认 true） */
  includePreview?: boolean
  /** Figma API 请求函数（测试注入用） */
  fetcher?: typeof request
  /** 图片二进制下载函数（测试注入用） */
  imageFetcher?: typeof fetch
}

/** 单画板的伴随元信息（统计 + 组件名 + imports + 未解析节点）。 */
interface FrameMeta {
  componentName: string
  imports: string[]
  unresolved: SerializeResult['unresolved']
  figmaName: string
  resolvedNodes: number
  unresolvedNodes: number
  repeatGroups?: RepeatGroup[]
  imageAssets?: Record<string, string>
  previewImage?: ImageMeta
  /** 画板不可见等生成失败原因。 */
  error?: string
}

/**
 * 核心入口：解析 Figma URL 并生成 React JSX 代码（确定性脚本转换，非 AI 生成），
 * 单画板时默认附带目标节点渲染预览图供多模态核对。
 * 画板感知：传入节点是 CANVAS / SECTION 或直接子节点含多个 FRAME 时按画板拆分，
 * 每个画板独立输出 tsx + meta；非 FRAME 顶层子节点（如参考截图）跳过并列入 skipped。
 * @param input Figma 设计稿 URL（须含 /design/<fileKey>/ 与 node-id）
 * @param options 可选配置（includePreview 默认 true）
 * @returns 单画板（未拆分）时 { tsx, meta, ir? }（含预览图时经 MediaResult 附带 MCP image block）；
 *          拆分时 { frames, outputs: [{ frameId, frameName, tsx, meta }], skipped? }
 */
export async function figmaToCode(
  input: string,
  options: FigmaToCodeOptions = {},
): Promise<unknown> {
  if (!input) throw new Error('缺少参数：必须传入 Figma URL')
  const includePreview = options.includePreview ?? true
  const apiFetcher = options.fetcher ?? request

  const { fileKey, nodeId } = parseFigmaUrl(input)
  process.stderr.write(`正在生成代码：fileKey=${fileKey}, nodeId=${nodeId}...\n`)

  // 1. 拿完整节点树：优先读缓存（.yunqudev/figma/<fileKey>/），不存在才请求 API。
  const {
    document: root,
    components,
    componentSets,
  } = await loadFigmaNodeTree(input, fileKey, nodeId, apiFetcher)
  if (!root) throw new Error('未找到目标节点')

  // 2. 加载 registry + 壳层剔除配置 + 文本组件配置
  const registry = loadRegistry()
  const layout = loadLayoutConfig()
  const textComponent = loadTextConfig()

  // 3. 画板拆分判定
  const rootRaw = root as Record<string, unknown>
  const split = shouldSplitFrames(rootRaw)

  if (split) {
    const children = ((rootRaw.children as Record<string, unknown>[] | undefined) ?? []).filter(
      (c) => c.visible !== false,
    )
    const frameNodes = children.filter((c) => String(c.type ?? '') === 'FRAME')
    const skipped = children
      .filter((c) => String(c.type ?? '') !== 'FRAME')
      .map((c) => ({ id: String(c.id), name: String(c.name ?? ''), type: String(c.type ?? '') }))
    const outputs = frameNodes.map((frame) => {
      const frameId = String(frame.id)
      const simplified = simplifyTree(frame, registry, layout)
      const result =
        simplified === null
          ? ({ tsx: '', imports: [], unresolved: [] } as SerializeResult)
          : serializeTree(simplified, textComponent)
      const componentName = toComponentName(String(frame.name ?? ''), frameId.replace(/:/g, '-'))
      const meta: FrameMeta = {
        componentName,
        imports: result.imports,
        unresolved: result.unresolved,
        figmaName: String(frame.name ?? ''),
        resolvedNodes: simplified ? countResolved(simplified) : 0,
        unresolvedNodes: result.unresolved.length,
        ...(simplified ? {} : { error: '画板不可见' }),
      }
      return {
        frameId,
        frameName: String(frame.name ?? ''),
        tsx: buildTsxSource(result.imports, result.tsx, componentName),
        meta,
      }
    })
    return {
      frames: frameNodes.map((f) => ({
        id: String(f.id),
        name: String(f.name ?? ''),
        type: String(f.type ?? ''),
      })),
      outputs,
      ...(skipped.length > 0 ? { skipped } : {}),
    }
  }

  // 4. 单画板（未拆分）路径：瘦身为根节点本身
  const simplified = simplifyTree(rootRaw, registry, layout)
  if (!simplified) {
    return { tsx: '', meta: { error: '根节点不可见' } }
  }
  // 4.1. 若节点树中存在 IMAGE 填充，按 fileKey 解析 imageRef → 图片 URL（非阻断）
  const imageRefs = collectImageRefs(simplified)
  let imageUrls: Record<string, string> | undefined
  if (imageRefs.size > 0) {
    try {
      const fillsRes = (await apiFetcher(`/files/${fileKey}/images`)) as {
        meta?: { images?: Record<string, string> }
      }
      const allMap = fillsRes?.meta?.images ?? {}
      const filtered: Record<string, string> = {}
      for (const ref of imageRefs) {
        if (allMap[ref]) filtered[ref] = allMap[ref]!
      }
      if (Object.keys(filtered).length > 0) imageUrls = filtered
    } catch (err) {
      process.stderr.write(
        `获取 Figma 图片填充 URL 失败（非阻断）：${err instanceof Error ? err.message : String(err)}\n`,
      )
    }
  }

  // 4.2. 序列化（传入文本组件配置 + 图片 URL 映射）
  const result = serializeTree(simplified, textComponent, imageUrls)

  // 4.3. 拉取目标节点渲染预览图（供多模态模型直接比对视觉效果，非阻断）
  let previewAttachment: Awaited<ReturnType<typeof fetchImagesBatch>>['attachments'] = []
  let previewImageMeta: ImageMeta | undefined
  if (includePreview) {
    try {
      const imgRes = (await apiFetcher(`/images/${fileKey}`, {
        query: { ids: nodeId, format: 'png', scale: 2 },
      })) as { images?: Record<string, string | null> }
      const previewUrl = imgRes?.images?.[nodeId] ?? Object.values(imgRes?.images ?? {})[0] ?? null
      if (previewUrl) {
        const { attachments, metas } = await fetchImagesBatch(
          [
            {
              url: previewUrl,
              source: `figma:${nodeId}`,
              label: `Figma 节点预览 ${String(root.name ?? nodeId)} (${nodeId})`,
            },
          ],
          { fetcher: options.imageFetcher },
        )
        previewAttachment = attachments
        previewImageMeta = metas[0]
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      process.stderr.write(`获取 Figma 节点预览图失败（非阻断）：${msg}\n`)
      previewImageMeta = { source: `figma:${nodeId}`, status: 'failed', reason: msg }
    }
  }

  // 5. IR 产物（确定性事实提取，供宿主 agent 做语义选型）：LLM 结合组件库清单与
  //    _conventions 决策出语义树后，可用 figmaIrRender 渲染回 TSX。
  let ir: unknown = null
  try {
    ir = extractIrFrame(rootRaw, components, componentSets)
  } catch (err) {
    process.stderr.write(`IR 提取失败（非阻断）：${(err as Error).message}\n`)
  }

  const repeatGroups = detectRepeatGroups(simplified)
  const componentName = toComponentName(String(rootRaw.name ?? ''), nodeId.replace(/:/g, '-'))
  const meta: FrameMeta = {
    componentName,
    imports: result.imports,
    unresolved: result.unresolved,
    figmaName: String(rootRaw.name ?? ''),
    resolvedNodes: countResolved(simplified),
    unresolvedNodes: result.unresolved.length,
    ...(repeatGroups.length > 0 ? { repeatGroups } : {}),
    ...(imageUrls ? { imageAssets: imageUrls } : {}),
    ...(previewImageMeta ? { previewImage: previewImageMeta } : {}),
  }
  const payload = {
    tsx: buildTsxSource(result.imports, result.tsx, componentName),
    meta,
    ...(ir ? { ir } : {}),
  }
  if (previewAttachment.length > 0) {
    return withImages(payload, previewAttachment)
  }
  return payload
}

/**
 * 组装完整可运行的 .tsx 源码：import 块 + 函数组件（return 序列化出的 jsx 片段）。
 * @param imports import 语句行（已去重合并）
 * @param tsx 序列化出的 jsx 片段（无外层函数）
 * @param componentName 组件名（PascalCase）
 */
export function buildTsxSource(imports: string[], tsx: string, componentName: string): string {
  const head = imports.length > 0 ? `${imports.join('\n')}\n\n` : ''
  const body = tsx || '{/* TODO: 根节点无可见内容 */}'
  const padded = body
    .split('\n')
    .map((line) => (line.length > 0 ? `    ${line}` : line))
    .join('\n')
  return `${head}export default function ${componentName}() {\n  return (\n${padded}\n  )\n}\n`
}

/**
 * 从 Figma 节点名生成合法的 PascalCase 组件名；提取不到有效字符时回退到 FigmaComponent_<id>。
 * @param raw Figma 节点原始名（可含中文/空格/符号）
 * @param nodeIdDash 横线格式 nodeId，用于回退命名
 */
export function toComponentName(raw: string, nodeIdDash: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9\u4e00-\u9fa5]+/g, ' ').trim()
  const parts = cleaned.split(/\s+/).filter(Boolean)
  let name = parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('')
  if (name && !/^[A-Za-z\u4e00-\u9fa5]/.test(name)) name = `Figma${name}`
  return name || `FigmaComponent_${nodeIdDash}`
}

/** 统计黑盒节点数。 */
function countResolved(node: { resolved?: unknown; children?: unknown[] }): number {
  let n = node.resolved ? 1 : 0
  if (Array.isArray(node.children))
    for (const c of node.children) n += countResolved(c as typeof node)
  return n
}
