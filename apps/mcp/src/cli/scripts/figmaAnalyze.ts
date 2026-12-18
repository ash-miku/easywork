#!/usr/bin/env node
/**
 * figmaAnalyze — Figma 链接分析（单入口，按文件夹自动路由）。
 *
 * figmaAnalyze：解析链接 → 缓存层拿节点树 + folder_name →
 *   - 原型（folder_name 含「原型」）：提取子树内全部 Dev Mode 注释（annotations）
 *     及关联节点位置（id / 坐标 / 父链），并生成需求变更说明 markdown → type: 'prototype'
 *   - 设计稿：画板清单 + 结构摘要（类型统计 / 文本预览）→ type: 'design'
 * 结构化结果直接返回，不落盘。
 */
import { request } from '@easywork/figma'
import { parseFigmaUrl } from './figmaToCode'
import { isPrototypeFolder, loadNodeTree } from '../utils/figmaCache'

/** 注释条目（含关联节点位置）。 */
export interface AnnotationEntry {
  /** 注释原文。 */
  label: string
  /** 注释所在节点 id。 */
  nodeId: string
  /** 注释所在节点名。 */
  nodeName: string
  /** 注释所在节点类型。 */
  nodeType: string
  /** 绝对坐标（absoluteBoundingBox）。 */
  box?: { x: number; y: number; width: number; height: number }
  /** 从链接根节点到注释节点的父链（name 链，方便定位 UI 位置）。 */
  parentChain: string[]
}

/** 设计稿结构摘要条目。 */
export interface FrameSummaryEntry {
  id: string
  name: string
  type: string
  box?: { x: number; y: number; width: number; height: number }
  /** 子树内节点类型统计。 */
  childTypes: Record<string, number>
  /** 子树内文本节点内容（前 20 条，快速预览文案）。 */
  texts: string[]
}

/** 分析出参（按 type 区分两种形态）。 */
export interface AnalyzeResult {
  fileKey: string
  nodeId: string
  /** 文件所在文件夹名。 */
  folderName: string
  /** 判定结果：原型 | 设计稿。 */
  type: 'prototype' | 'design'
  /** 根节点名（画布/页面名）。 */
  rootName: string
  /** 本次数据对应的文件版本号（缓存快照，TTL 内可信）。 */
  version: string
  /** 原型形态：注释清单；设计稿形态为空数组。 */
  annotations: AnnotationEntry[]
  /** 设计稿形态：画板摘要；原型形态为空数组。 */
  frames: FrameSummaryEntry[]
  /** 原型形态：需求变更说明 markdown 内容；设计稿形态缺省。 */
  summary?: string
}

/** 分析入参。 */
export interface AnalyzeOptions {
  url: string
}

/** 从根节点开始收集子树内全部 annotations（含父链与坐标；父链含根节点名，不重复）。 */
export function collectAnnotations(root: Record<string, unknown>): AnnotationEntry[] {
  const out: AnnotationEntry[] = []
  ;(function walk(node: Record<string, unknown>, chain: string[]) {
    const name = String(node.name ?? '')
    const chainNow = [...chain, name]
    const annotations = node.annotations as Array<{ label?: string }> | undefined
    if (Array.isArray(annotations)) {
      for (const a of annotations) {
        const label = String(a.label ?? '').trim()
        if (!label) continue
        const box = node.absoluteBoundingBox as
          { x: number; y: number; width: number; height: number } | undefined
        out.push({
          label,
          nodeId: String(node.id),
          nodeName: name,
          nodeType: String(node.type ?? ''),
          ...(box ? { box } : {}),
          parentChain: chainNow,
        })
      }
    }
    for (const c of (node.children as Record<string, unknown>[] | undefined) ?? []) {
      walk(c, chainNow)
    }
  })(root, [])
  return out
}

/** 生成原型需求变更说明 markdown（注释逐条附父链与坐标）。 */
function buildPrototypeSummary(
  url: string,
  rootName: string,
  folderName: string,
  annotations: AnnotationEntry[],
): string {
  return [
    `# 原型需求说明 — ${rootName}`,
    '',
    `来源：${url}`,
    `文件夹：${folderName}`,
    '',
    ...annotations.flatMap((a, i) => [
      `## ${i + 1}. ${a.parentChain.join(' / ')}`,
      `- 节点：${a.nodeName}（${a.nodeType}，id=${a.nodeId}${a.box ? `，@(${Math.round(a.box.x)},${Math.round(a.box.y)}) ${Math.round(a.box.width)}×${Math.round(a.box.height)}` : ''}）`,
      '',
      a.label,
      '',
    ]),
  ].join('\n')
}

/** 生成子节点类型统计与文本预览。 */
export function summarizeFrame(node: Record<string, unknown>): FrameSummaryEntry {
  const box = node.absoluteBoundingBox as
    { x: number; y: number; width: number; height: number } | undefined
  const childTypes: Record<string, number> = {}
  const texts: string[] = []
  ;(function walk(n: Record<string, unknown>, depth: number) {
    const type = String(n.type ?? '')
    if (n !== node) childTypes[type] = (childTypes[type] ?? 0) + 1
    if (type === 'TEXT') {
      const chars = String(n.characters ?? '').trim()
      if (chars && texts.length < 20) texts.push(chars)
    }
    if (depth > 8) return
    for (const c of (n.children as Record<string, unknown>[] | undefined) ?? []) walk(c, depth + 1)
  })(node, 0)
  return {
    id: String(node.id),
    name: String(node.name ?? ''),
    type: String(node.type ?? ''),
    ...(box ? { box } : {}),
    childTypes,
    texts,
  }
}

/** 列顶层画板：FRAME 单节点只含自身，否则列可见直接子节点。 */
export function listFrameSummaries(root: Record<string, unknown>): FrameSummaryEntry[] {
  const children = (root.children as Record<string, unknown>[] | undefined) ?? []
  if (root.type === 'FRAME' || children.length === 0) return [summarizeFrame(root)]
  return children.filter((c) => c.visible !== false).map(summarizeFrame)
}

/**
 * 分析 Figma 链接：按 folder_name 自动路由原型/设计稿两种产出，结果直接返回不落盘。
 * @param opts url
 * @param fetcher 请求函数（默认真实 Figma API，测试注入用）
 */
export async function figmaAnalyze(
  opts: AnalyzeOptions,
  fetcher: typeof request = request,
): Promise<AnalyzeResult> {
  if (!opts.url) throw new Error('缺少参数：必须传入 Figma URL')
  const { fileKey, nodeId } = parseFigmaUrl(opts.url)
  const { tree, folderName, version } = await loadNodeTree(fileKey, nodeId, fetcher)
  if (!tree.document) throw new Error('未找到目标节点')

  const rootName = String(tree.document.name ?? '')

  if (isPrototypeFolder(folderName)) {
    // ── 原型：annotations + 需求说明 ──
    const annotations = collectAnnotations(tree.document)
    return {
      fileKey,
      nodeId,
      folderName,
      type: 'prototype',
      rootName,
      version,
      annotations,
      frames: [],
      summary: buildPrototypeSummary(opts.url, rootName, folderName, annotations),
    }
  }

  // ── 设计稿：画板清单 + 结构摘要 ──
  const frames = listFrameSummaries(tree.document)
  return {
    fileKey,
    nodeId,
    folderName,
    type: 'design',
    rootName,
    version,
    annotations: [],
    frames,
  }
}
