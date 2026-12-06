#!/usr/bin/env node
/**
 * figmaToCode — Figma 设计稿 → React JSX（确定性优先管道）。
 *
 * 用法：node figmaToCode.js <figmaUrl>
 *
 * 管道：request 拿完整节点树 → loadRegistry → simplifyTree → serializeTree → stdout JSON。
 * 确定性部分（映射/黑盒/散装转换/序列化）全在此完成，不调 LLM。
 */
import { request } from '@easywork/figma'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadRegistry, loadLayoutConfig, loadTextConfig } from '../utils/figmaRegistry'
import { simplifyTree, type SimplifiedNode } from '../utils/figmaSimplify'
import { serializeTree, type SerializeResult } from '../utils/figmaJsxSerializer'
import { detectRepeatGroups } from '../utils/figmaRepeatDetect'
import { resolveWorkflowRoot } from '../utils/projectRoot'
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
const FILE_REQUEST_TIMEOUT = 180000

/**
 * 为缓存回写定位任务目录：优先 YUNQUDEV_TASK_DIR 环境变量（devFlow figma 注入），
 * 否则扫描 workflow 下各任务的 figma-links.json 匹配 fileKey+nodeId。
 * @param fileKey Figma fileKey
 * @param nodeId 冒号格式 nodeId（与 figma-links.json 落盘格式一致）
 * @param workflowRoot workflow 根目录
 * @returns 任务目录绝对路径；未定位到返回 undefined
 */
function resolveTaskDirForCache(
  fileKey: string,
  nodeId: string,
  workflowRoot: string,
): string | undefined {
  const envDir = process.env.YUNQUDEV_TASK_DIR
  if (envDir && existsSync(envDir)) return envDir
  try {
    for (const entry of readdirSync(workflowRoot)) {
      const linksPath = resolve(workflowRoot, entry, 'figma-links.json')
      if (!existsSync(linksPath)) continue
      try {
        const links = JSON.parse(readFileSync(linksPath, 'utf8')) as Array<{
          fileKey?: string
          nodeId?: string
        }>
        if (links.some((l) => l.fileKey === fileKey && l.nodeId === nodeId)) {
          return resolve(workflowRoot, entry)
        }
      } catch {
        // 单个清单解析失败跳过该任务目录
      }
    }
  } catch {
    // workflow 目录不存在或不可读
  }
  return undefined
}

/**
 * 加载 Figma 节点树。优先从落盘 .figma.json 读取（fetchDocsFromNote 已落盘到
 * `.yunqudev/workflow/<tbId>/.meta/figma/<nodeId>.figma.json`），不存在才兜底请求 API。
 * 兜底成功后把原始响应回写缓存（任务目录定位：YUNQUDEV_TASK_DIR 环境变量 → 扫描
 * figma-links.json 匹配），避免重跑重复拉取大文件再次超时；同时返回 taskDir 让
 * figma-out 产物也能落盘。
 * figmaToCode 作为独立脚本调用、不知道当前 tbId，故遍历 workflow 下所有任务子目录查找匹配文件。
 * @param _input 原始输入 URL（保留签名兼容；nodeId 已由调用方解析，不再需要从此截断哈希）
 * @param fileKey Figma fileKey
 * @param nodeId 冒号格式 nodeId（落盘文件名与兜底请求均使用）
 * @param fetcher 请求函数（默认真实 Figma API，测试注入用）
 * @returns document 为节点树根；taskDir 为命中的任务目录（未定位到时为 undefined）
 */
export async function loadFigmaNodeTree(
  _input: string,
  fileKey: string,
  nodeId: string,
  fetcher: typeof request = request,
): Promise<{ document: Record<string, unknown> | undefined; taskDir?: string }> {
  const safeId = nodeId.replace(/:/g, '-')
  const fileName = `${safeId}.figma.json`

  const workflowRoot = resolveWorkflowRoot()
  try {
    for (const entry of readdirSync(workflowRoot)) {
      const candidate = resolve(workflowRoot, entry, '.meta', 'figma', fileName)
      if (existsSync(candidate)) {
        process.stderr.write(`从落盘文件读取：${candidate}\n`)
        const data = JSON.parse(readFileSync(candidate, 'utf8')) as {
          nodes?: Record<string, { document?: Record<string, unknown> }>
        }
        return {
          document: data.nodes ? Object.values(data.nodes)[0]?.document : undefined,
          taskDir: resolve(workflowRoot, entry),
        }
      }
    }
  } catch {
    // workflow 目录不存在或不可读 → 兜底 API
  }

  // 兜底：文件不存在才请求 API（大文件超时放大到 3 分钟）
  process.stderr.write('落盘文件不存在，请求 Figma API...\n')
  const data = (await fetcher(`/files/${fileKey}/nodes`, {
    query: { ids: nodeId },
    timeout: FILE_REQUEST_TIMEOUT,
  })) as { nodes?: Record<string, { document?: Record<string, unknown> }> }

  // API 成功后回写缓存，重跑直接读盘不再拉取
  const taskDir = resolveTaskDirForCache(fileKey, nodeId, workflowRoot)
  if (taskDir) {
    try {
      const dir = resolve(taskDir, '.meta', 'figma')
      mkdirSync(dir, { recursive: true })
      writeFileSync(resolve(dir, fileName), JSON.stringify(data), 'utf8')
      process.stderr.write(`已回写缓存：${resolve(dir, fileName)}\n`)
    } catch (err) {
      process.stderr.write(`回写缓存失败（非阻断）：${(err as Error).message}\n`)
    }
  } else {
    process.stderr.write('未定位到任务目录，跳过缓存回写\n')
  }
  return {
    document: data.nodes ? Object.values(data.nodes)[0]?.document : undefined,
    taskDir,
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

/** figmaToCode 可选参数。 */
export interface FigmaToCodeOptions {
  /** 是否调用 Figma Images API 拉取目标节点 PNG 预览图并以原生 MCP 图片块返回（默认 true） */
  includePreview?: boolean
  /** Figma API 请求函数（测试注入用） */
  fetcher?: typeof request
  /** 图片二进制下载函数（测试注入用） */
  imageFetcher?: typeof fetch
}

/**
 * 核心入口：解析 Figma URL 并生成 React JSX 代码，默认附带目标节点渲染预览图供多模态核对。
 * @param input Figma 设计稿 URL（须含 /design/<fileKey>/ 与 node-id）
 * @param options 可选配置（includePreview 默认 true）
 * @returns 落盘成功时 { tsx, metaFile, meta }；落盘失败回退时 { tsxSource, componentName, imports, unresolved, meta }（含预览图时经 MediaResult 附带 MCP image block）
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

  // 1. 拿完整节点树：优先从落盘 .figma.json 读取（fetchDocsFromNote 已落盘到 .meta/figma/），
  //    不存在才请求 API。文件名按 nodeId（横线格式）匹配，不再用 sha256 哈希。
  const { document: root, taskDir } = await loadFigmaNodeTree(input, fileKey, nodeId, apiFetcher)
  if (!root) throw new Error('未找到目标节点')

  // 2. 加载 registry + 壳层剔除配置 + 文本组件配置 + 瘦身
  const registry = loadRegistry()
  const layout = loadLayoutConfig()
  const textComponent = loadTextConfig()
  const simplified = simplifyTree(root, registry, layout)
  if (!simplified) {
    return { tsx: '', imports: [], unresolved: [], meta: { error: '根节点不可见' } }
  }

  // 2.5. 若节点树中存在 IMAGE 填充，按 fileKey 解析 imageRef → 图片 URL（非阻断）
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

  // 3. 序列化（传入文本组件配置 + 图片 URL 映射）
  const result = serializeTree(simplified, textComponent, imageUrls)

  // 3.5. 拉取目标节点渲染预览图（供多模态模型直接比对视觉效果，非阻断）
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

  // 4. 中间产物落盘到任务级目录——stdout 不稳定可能被截断，通过文件交接给 AI
  const repeatGroups = detectRepeatGroups(simplified)
  const meta = {
    figmaName: root.name,
    resolvedNodes: countResolved(simplified),
    unresolvedNodes: result.unresolved.length,
    ...(repeatGroups.length > 0 ? { repeatGroups } : {}),
    ...(imageUrls ? { imageAssets: imageUrls } : {}),
    ...(previewImageMeta ? { previewImage: previewImageMeta } : {}),
  }
  const componentName = toComponentName(String(root.name ?? ''), nodeId.replace(/:/g, '-'))
  let paths: { tsxArtifact: string; metaArtifact: string } | null = null
  if (taskDir) {
    try {
      paths = dumpFigmaArtifacts(taskDir, nodeId, simplified, result, meta, componentName)
      process.stderr.write(`中间产物已落盘到：${resolve(taskDir, 'figma-out')}\n`)
    } catch (err) {
      process.stderr.write(`中间产物落盘失败（非阻断）：${(err as Error).message}\n`)
    }
  } else {
    process.stderr.write('未关联任务目录，跳过中间产物落盘\n')
  }

  // 5. 输出：落盘成功则返回 .tsx 路径 + 伴随 meta JSON 路径；落盘失败则 fallback 全量返回源码
  const payload = paths
    ? { tsx: paths.tsxArtifact, metaFile: paths.metaArtifact, meta }
    : {
        tsxSource: buildTsxSource(result.imports, result.tsx, componentName),
        componentName,
        imports: result.imports,
        unresolved: result.unresolved,
        meta,
      }

  if (previewAttachment.length > 0) {
    return withImages(payload, previewAttachment)
  }
  return payload
}

/**
 * 把 figma-to-react 中间产物落盘到任务级目录 `workflow/<tbId>/figma-out/`。
 * - `figma-tree-<nodeId>.json`：simplifyTree 产出的 SimplifiedNode 树
 * - `figma-code-<nodeId>.tsx`：**完整可运行的组件文件**（import 块 + export default function + 序列化 jsx）
 * - `figma-meta-<nodeId>.json`：伴随元信息（componentName / imports / unresolved / meta），供 AI 处理未解析节点
 * 文件名带 nodeId 以区分同一任务的多个设计稿。
 * @param taskDir 任务目录（.yunqudev/workflow/<tbId>）
 * @param nodeId 冒号格式 nodeId（如 781:21071），文件名转为横线格式
 * @param simplified simplifyTree 产出的树
 * @param code serializeTree 产出的结果（tsx / imports / unresolved）
 * @param meta 统计 meta（figmaName / resolvedNodes / unresolvedNodes / repeatGroups）
 * @param componentName 派生的组件名（写入函数声明）
 */
export function dumpFigmaArtifacts(
  taskDir: string,
  nodeId: string,
  simplified: SimplifiedNode,
  code: SerializeResult,
  meta: Record<string, unknown>,
  componentName: string,
): { tsxArtifact: string; metaArtifact: string; treeArtifact: string } {
  const outDir = resolve(taskDir, 'figma-out')
  const id = nodeId.replace(/:/g, '-')
  mkdirSync(outDir, { recursive: true })
  const treeArtifact = resolve(outDir, `figma-tree-${id}.json`)
  const tsxArtifact = resolve(outDir, `figma-code-${id}.tsx`)
  const metaArtifact = resolve(outDir, `figma-meta-${id}.json`)
  writeFileSync(treeArtifact, JSON.stringify(simplified, null, 2) + '\n', 'utf8')
  writeFileSync(tsxArtifact, buildTsxSource(code.imports, code.tsx, componentName), 'utf8')
  writeFileSync(
    metaArtifact,
    JSON.stringify(
      { componentName, imports: code.imports, unresolved: code.unresolved, meta },
      null,
      2,
    ) + '\n',
    'utf8',
  )
  return { tsxArtifact, metaArtifact, treeArtifact }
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
