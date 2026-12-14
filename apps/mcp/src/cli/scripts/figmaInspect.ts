#!/usr/bin/env node
/**
 * figmaInspect — 读取 Figma 设计稿节点的视觉规格。
 *
 * 拉取节点树 → 列顶层画板清单 → 逐画板递归输出规格文本（相对坐标、尺寸、填充/描边色、
 * 圆角、间距、内边距、文字字号/字重/颜色）→ 规格文本落盘 `.yunqudev/figma/<fileKey>/`。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { request } from '@easywork/figma'
import { parseFigmaUrl, loadFigmaNodeTree } from './figmaToCode'
import {
  formatSpecLines,
  summarizeSpecLines,
  type RawNode,
  type FrameSummary,
} from '../utils/figmaSpec'
import { resolveProjectRoot } from '../utils/projectRoot'

/** 画板清单条目。 */
export interface FrameInfo {
  id: string
  name: string
  type: string
  x: number
  y: number
  w: number
  h: number
}

/** figmaInspect 入参。 */
export interface InspectOptions {
  /** Figma URL（含 fileKey 与 node-id）。 */
  url: string
  /** 只输出指定画板（nodeId 冒号或横线格式均可）。 */
  frameIds?: string[]
  /** 跳过壳层区域（相对坐标：left 左侧 / top 上方的节点被裁掉）。 */
  skipRegion?: { left?: number; top?: number }
  /** 递归深度上限。 */
  maxDepth?: number
  /** 只输出 TEXT 行（快速抓文案）。 */
  textOnly?: boolean
}

/** figmaInspect 出参。 */
export interface InspectResult {
  /** 顶层画板清单（传入节点为 FRAME 时只含自身）。 */
  frames: FrameInfo[]
  /** 各画板规格文本落盘路径。 */
  specFiles: { frameId: string; file: string }[]
  /** 各画板摘要（行数 / TEXT 数 / 颜色 / 字号）。 */
  summary: Record<string, FrameSummary>
}

/**
 * 找 box：传入节点本身是 FRAME 等单节点时清单只含自身；否则列直接子节点。
 * @param node 传入的节点树根
 */
export function listFrames(node: RawNode): FrameInfo[] {
  const toInfo = (n: RawNode): FrameInfo => {
    const b = (n.absoluteBoundingBox ?? {}) as Record<string, number>
    return {
      id: String(n.id),
      name: String(n.name ?? ''),
      type: String(n.type ?? ''),
      x: Math.round(b.x ?? 0),
      y: Math.round(b.y ?? 0),
      w: Math.round(b.width ?? 0),
      h: Math.round(b.height ?? 0),
    }
  }
  const children = (node.children as RawNode[] | undefined) ?? []
  if (node.type === 'FRAME' || !children.length) return [toInfo(node)]
  return children.map(toInfo)
}

/**
 * 核心：读取 Figma 节点视觉规格，逐画板输出规格文本并落盘。
 * @param opts url / frameIds / skipRegion / maxDepth / textOnly
 * @param fetcher 请求函数（默认真实 Figma API，测试注入用）
 */
export async function figmaInspect(
  opts: InspectOptions,
  fetcher: typeof request = request,
): Promise<InspectResult> {
  if (!opts.url) throw new Error('缺少参数：必须传入 Figma URL')
  const { fileKey, nodeId } = parseFigmaUrl(opts.url)
  process.stderr.write(`正在读取视觉规格：fileKey=${fileKey}, nodeId=${nodeId}...\n`)

  const { document: root } = await loadFigmaNodeTree(opts.url, fileKey, nodeId, fetcher)
  if (!root) throw new Error('未找到目标节点')

  const frames = listFrames(root as RawNode)
  const selected = opts.frameIds?.length
    ? frames.filter((f) => opts.frameIds!.some((id) => id.replace(/-/g, ':') === f.id))
    : frames

  const baseDir = resolve(resolveProjectRoot(), '.yunqudev', 'figma', fileKey)
  mkdirSync(baseDir, { recursive: true })

  const specFiles: InspectResult['specFiles'] = []
  const summary: InspectResult['summary'] = {}
  for (const f of selected) {
    const node = findNodeById(root as RawNode, f.id)
    if (!node) continue
    const box = (node.absoluteBoundingBox ?? {}) as Record<string, number>
    const lines = formatSpecLines(node, {
      origin: { x: box.x ?? 0, y: box.y ?? 0 },
      ...(opts.skipRegion ? { skipRegion: opts.skipRegion } : {}),
      ...(opts.maxDepth != null ? { maxDepth: opts.maxDepth } : {}),
      ...(opts.textOnly != null ? { textOnly: opts.textOnly } : {}),
    })
    const file = resolve(baseDir, `${f.id.replace(/:/g, '-')}.spec.txt`)
    writeFileSync(file, lines.join('\n') + '\n', 'utf8')
    specFiles.push({ frameId: f.id, file })
    summary[f.id] = summarizeSpecLines(lines)
  }

  return { frames, specFiles, summary }
}

/** 在节点树中按 id 查找节点。 */
function findNodeById(node: RawNode, id: string): RawNode | undefined {
  if (String(node.id) === id) return node
  for (const c of (node.children as RawNode[] | undefined) ?? []) {
    const r = findNodeById(c, id)
    if (r) return r
  }
  return undefined
}
