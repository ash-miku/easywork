/**
 * figma_inspect 规格文本格式化纯函数。
 * 把 Figma 原始节点树逐节点输出为文本行（相对坐标、尺寸、填充/描边色、圆角、间距、内边距、文字规格），
 * 供设计稿还原时核对样式数值与排查文案笔误。与 I/O 解耦，便于单测。
 */

/** 原始 figma 节点（宽松类型）。 */
export type RawNode = Record<string, unknown>

export interface BoundingBox {
  x: number
  y: number
  width: number
  height: number
}

/** 颜色（Figma 0-1 浮点制）。 */
export interface FigmaColor {
  r: number
  g: number
  b: number
  a?: number
}

/** formatSpecLines 的行为选项。 */
export interface SpecOptions {
  /** 坐标原点（画板 absoluteBoundingBox），坐标换算为相对画板。 */
  origin: { x: number; y: number }
  /** 跳过壳层区域（如左侧导航 left=190、顶栏 top=70）：子节点命中即只裁该节点、不递归其子树外输出。 */
  skipRegion?: { left?: number; top?: number }
  /** 递归深度上限（根为 0 层），超过不再展开。 */
  maxDepth?: number
  /** 只输出 TEXT 行（快速抓文案）。 */
  textOnly?: boolean
}

/**
 * rgba(0-1) 颜色转 `#rrggbb`；alpha×opacity 合成 < 1 时追加 `/0.xx` 后缀。
 * @param c Figma 颜色
 * @param opacity 节点 fill/stroke 自带 opacity（默认 1），与 color.a 相乘合成
 */
export function colorToHex(c: FigmaColor, opacity = 1): string {
  const h = (n: number) =>
    Math.round(n * 255)
      .toString(16)
      .padStart(2, '0')
  const alpha = (c.a ?? 1) * opacity
  const hex = `#${h(c.r)}${h(c.g)}${h(c.b)}`
  return alpha < 1 ? `${hex}/${alpha.toFixed(2)}` : hex
}

/** 取第一个可见的 SOLID paint。 */
function solidPaint(paints: unknown): { color: FigmaColor; opacity?: number } | undefined {
  if (!Array.isArray(paints)) return undefined
  const p = paints.find(
    (x) => (x as RawNode).type === 'SOLID' && (x as RawNode).visible !== false,
  ) as RawNode | undefined
  if (!p) return undefined
  return {
    color: p.color as FigmaColor,
    ...(typeof p.opacity === 'number' ? { opacity: p.opacity } : {}),
  }
}

/** 生成单个节点的位置串 `(x,y wxh)`（相对原点、取整）。 */
function posStr(b: BoundingBox, origin: { x: number; y: number }): string {
  return `(${Math.round(b.x - origin.x)},${Math.round(b.y - origin.y)} ${Math.round(b.width)}x${Math.round(b.height)})`
}

/** 生成容器节点一行（非 TEXT）。 */
function containerLine(n: RawNode, b: BoundingBox, opts: SpecOptions): string {
  const parts: string[] = [
    String(n.type),
    JSON.stringify(String(n.name ?? '')).slice(0, 40),
    posStr(b, opts.origin),
  ]
  const fill = solidPaint(n.fills)
  if (fill) parts.push(`bg${colorToHex(fill.color, fill.opacity ?? 1)}`)
  const stroke = solidPaint(n.strokes)
  if (stroke)
    parts.push(`bd${colorToHex(stroke.color, stroke.opacity ?? 1)}/${n.strokeWeight ?? 1}`)
  if (typeof n.cornerRadius === 'number' && n.cornerRadius !== 0) parts.push(`r${n.cornerRadius}`)
  if (n.itemSpacing != null) parts.push(`gap${n.itemSpacing}`)
  if (n.paddingLeft != null)
    parts.push(`p${n.paddingTop}/${n.paddingRight}/${n.paddingBottom}/${n.paddingLeft}`)
  return parts.filter(Boolean).join('  ')
}

/** 生成 TEXT 节点一行。 */
function textLine(n: RawNode, b: BoundingBox, opts: SpecOptions): string {
  const s = (n.style ?? {}) as RawNode
  const fill = solidPaint(n.fills)
  const chars = JSON.stringify(String(n.characters ?? '')).slice(0, 60)
  const parts = ['T', chars, posStr(b, opts.origin)]
  if (s.fontSize != null) parts.push(String(s.fontSize))
  if (s.fontWeight != null) parts.push(String(s.fontWeight))
  if (s.fontFamily) parts.push(String(s.fontFamily))
  if (fill) parts.push(colorToHex(fill.color, fill.opacity ?? 1))
  return parts.filter(Boolean).join('  ')
}

/**
 * 递归遍历节点树，产出规格文本行数组（缩进表层级）。
 * 规则：visible=false 跳过；VECTOR / BOOLEAN_OPERATION 输出自身但不展开子树；
 * skipRegion 命中的节点（相对坐标在 left 左侧或 top 上方）跳过。
 * @param node 原始节点（画板或其子树）
 * @param opts origin 必填；其余可选
 * @param depth 当前深度（内部递归用，默认 0）
 */
export function formatSpecLines(node: RawNode, opts: SpecOptions, depth = 0): string[] {
  if (node.visible === false) return []
  // 截图（RECTANGLE）一律丢弃：不输出规格行
  if (depth > 0 && node.type === 'RECTANGLE') return []
  const b = node.absoluteBoundingBox as BoundingBox | undefined
  if (!b) return []
  const out: string[] = []
  const rx = b.x - opts.origin.x
  const ry = b.y - opts.origin.y
  const inSkipRegion =
    (opts.skipRegion?.left != null && rx < opts.skipRegion.left) ||
    (opts.skipRegion?.top != null && ry < opts.skipRegion.top)
  const isText = node.type === 'TEXT'
  if (!inSkipRegion && (!opts.textOnly || isText)) {
    const indent = ' '.repeat(depth)
    out.push(indent + (isText ? textLine(node, b, opts) : containerLine(node, b, opts)))
  }
  if (opts.maxDepth != null && depth >= opts.maxDepth) return out
  if (node.type === 'VECTOR' || node.type === 'BOOLEAN_OPERATION') return out
  const children = (node.children as RawNode[] | undefined) ?? []
  for (const c of children) out.push(...formatSpecLines(c, opts, depth + 1))
  return out
}

/** 单画板统计摘要。 */
export interface FrameSummary {
  lines: number
  textCount: number
  /** 去重后的颜色列表（bg/bd/文字色，`#rrggbb[/a]`）。 */
  colors: string[]
  /** 去重后的字号列表。 */
  fontSizes: number[]
}

/**
 * 统计画板规格文本摘要：行数、TEXT 数、去重颜色/字号。
 * @param specLines formatSpecLines 的产出
 */
export function summarizeSpecLines(specLines: string[]): FrameSummary {
  const colors = new Set<string>()
  const fontSizes = new Set<number>()
  let textCount = 0
  for (const line of specLines) {
    if (/^\s*T /.test(line)) {
      textCount++
      // 行形如 `T "文本"  (x,y wxh)  <fontSize> <fontWeight> <fontFamily> <color>`
      const m = line.match(/^\s*T\s+\S+\s+\([^)]*\)\s+(\d+(?:\.\d+)?)(?:\s|$)/)
      if (m) fontSizes.add(Number(m[1]))
    }
    for (const c of line.match(/#[0-9a-f]{6}(?:\/0\.\d+)?/gi) ?? []) colors.add(c)
  }
  return {
    lines: specLines.length,
    textCount,
    colors: [...colors],
    fontSizes: [...fontSizes].sort((a, b) => a - b),
  }
}
