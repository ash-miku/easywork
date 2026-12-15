/**
 * figmaIrExtract — 从 Figma 原始节点树确定性提取 IR（figmaIr.ts 类型）。
 *
 * 只提取事实，不做组件选型：
 * - 几何/auto-layout/尺寸模式（layoutSizingHorizontal/Vertical）
 * - 组件事实（componentId → components/componentSets 映射反查主组件名）
 * - 文本保真（逐字、lineHeight、占位符码点标注）
 * - 重复结构信号（复用 figmaRepeatDetect 的结构签名思路）
 * - 层级树信号（缩进阶梯 + 折叠开关，只报事实）
 * 与 I/O 解耦，全部纯函数，便于单测。
 */
import type {
  IrFrame,
  IrNode,
  IrRepeatGroup,
  IrIndentTree,
  FigmaComponentsMap,
  FigmaComponentSetsMap,
} from './figmaIr'

/** 原始 figma 节点（宽松类型）。 */
export type RawNode = Record<string, unknown>

/** 0-1 rgba → #rrggbb。 */
function rgbaToHex(c: { r: number; g: number; b: number }): string {
  const h = (n: number) =>
    Math.round(n * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`
}

/** 取第一个可见 SOLID paint 的颜色与 opacity。 */
function solidPaint(
  node: RawNode,
): { color: { r: number; g: number; b: number }; opacity: number } | undefined {
  const paints = node.fills as RawNode[] | undefined
  if (!Array.isArray(paints)) return undefined
  const p = paints.find((x) => x.type === 'SOLID' && x.visible !== false)
  if (!p) return undefined
  return {
    color: p.color as { r: number; g: number; b: number },
    opacity: typeof p.opacity === 'number' ? p.opacity : 1,
  }
}

/** 第一个可见 SOLID 描边 → border 串。 */
function borderStr(node: RawNode): string | undefined {
  const paints = node.strokes as RawNode[] | undefined
  if (!Array.isArray(paints)) return undefined
  const p = paints.find((x) => x.type === 'SOLID' && x.visible !== false)
  if (!p) return undefined
  const c = p.color as { r: number; g: number; b: number }
  const w = typeof node.strokeWeight === 'number' ? node.strokeWeight : 1
  return `${w}px solid ${rgbaToHex(c)}`
}

/** 提取尺寸模式（缺省 FIXED 可省略输出）。 */
function extractSizing(node: RawNode): IrNode['sizing'] | undefined {
  const h = node.layoutSizingHorizontal as string | undefined
  const v = node.layoutSizingVertical as string | undefined
  if (!h && !v) return undefined
  const out: IrNode['sizing'] = {}
  if (h === 'FILL' || h === 'HUG') out.h = h
  if (v === 'FILL' || v === 'HUG') out.v = v
  return Object.keys(out).length > 0 ? out : undefined
}

const AXIS_MAP: Record<string, string> = {
  MIN: 'start',
  CENTER: 'center',
  MAX: 'end',
  SPACE_BETWEEN: 'space-between',
  BASELINE: 'baseline',
}

/** 提取 auto-layout 布局事实。 */
function extractFlex(node: RawNode): IrNode['flex'] | undefined {
  const mode = node.layoutMode
  if (!mode || mode === 'NONE') return undefined
  const pad: [number, number, number, number] = [
    (node.paddingTop as number) ?? 0,
    (node.paddingRight as number) ?? 0,
    (node.paddingBottom as number) ?? 0,
    (node.paddingLeft as number) ?? 0,
  ]
  return {
    direction: mode === 'VERTICAL' ? 'vertical' : 'horizontal',
    ...(typeof node.itemSpacing === 'number' ? { gap: node.itemSpacing } : {}),
    ...(AXIS_MAP[node.primaryAxisAlignItems as string]
      ? { justify: AXIS_MAP[node.primaryAxisAlignItems as string] }
      : {}),
    ...(AXIS_MAP[node.counterAxisAlignItems as string]
      ? { align: AXIS_MAP[node.counterAxisAlignItems as string] }
      : {}),
    ...(pad.some((p) => p !== 0) ? { padding: pad } : {}),
  }
}

/** 提取视觉样式。 */
function extractStyle(node: RawNode): IrNode['style'] | undefined {
  const out: NonNullable<IrNode['style']> = {}
  const fill = solidPaint(node)
  if (fill && fill.opacity >= 1) out.bg = rgbaToHex(fill.color)
  const border = borderStr(node)
  if (border) out.border = border
  if (typeof node.cornerRadius === 'number' && node.cornerRadius !== 0) {
    out.radius = node.cornerRadius
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** 占位/标点类全文的码点标注（`-` → "U+002D"，避免 — 与 - 混淆）。 */
function codepointHint(chars: string): string | undefined {
  if (!/^[\s\-—–/\\|·.•_—]+$/.test(chars) || chars.length === 0) return undefined
  return [
    ...new Set(
      [...chars.replace(/\s/g, '')].map(
        (ch) => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`,
      ),
    ),
  ].join(',')
}

/** 提取 TEXT 保真事实。 */
function extractText(node: RawNode): IrNode['text'] | undefined {
  if (node.type !== 'TEXT') return undefined
  const s = (node.style ?? {}) as RawNode
  const chars = String(node.characters ?? '')
  return {
    characters: chars,
    ...(typeof s.fontSize === 'number' ? { fontSize: s.fontSize } : {}),
    ...(typeof s.fontWeight === 'number' ? { fontWeight: s.fontWeight } : {}),
    ...(typeof s.lineHeightPx === 'number' ? { lineHeightPx: s.lineHeightPx } : {}),
    ...(typeof s.textAlignVertical === 'string' && s.textAlignVertical !== 'TOP'
      ? { textAlignVertical: s.textAlignVertical as string }
      : {}),
    ...(codepointHint(chars) ? { codepointHint: codepointHint(chars) } : {}),
  }
}

/** 提取 INSTANCE 组件事实 + variant 归一化键值。 */
function extractComponent(
  node: RawNode,
  components?: FigmaComponentsMap,
  componentSets?: FigmaComponentSetsMap,
): { component?: IrNode['component']; variantProps?: Record<string, string | boolean> } {
  if (node.type !== 'INSTANCE') return {}
  const cid = String(node.componentId ?? '')
  const comp = cid ? components?.[cid] : undefined
  const component: IrNode['component'] | undefined = cid
    ? {
        componentId: cid,
        ...(comp?.name ? { mainComponentName: comp.name } : {}),
        ...(comp?.componentSetId && componentSets?.[comp.componentSetId]
          ? { componentSetName: componentSets[comp.componentSetId]!.name }
          : {}),
      }
    : undefined
  const variantProps: Record<string, string | boolean> = {}
  for (const [k, v] of Object.entries(
    (node.componentProperties as Record<string, RawNode> | undefined) ?? {},
  )) {
    const nk = String(k).replace(/#.*$/, '').trim()
    if (!nk) continue
    const val = v?.value
    if (typeof val === 'string' || typeof val === 'boolean') variantProps[nk] = val
  }
  return {
    ...(component ? { component } : {}),
    ...(Object.keys(variantProps).length > 0 ? { variantProps } : {}),
  }
}

/** 结构签名：只看骨架不看数据（复用 figmaRepeatDetect 思路，适配 IR）。 */
function structSignature(node: IrNode): string {
  const parts: string[] = [node.type]
  if (node.flex) parts.push(`F(${node.flex.direction},${node.flex.gap ?? ''})`)
  if (node.component)
    parts.push(`C:${node.component.componentSetName ?? node.component.componentId}`)
  if (node.type === 'TEXT') parts.push('T')
  if (node.children?.length) parts.push(`[${node.children.map(structSignature).join(',')}]`)
  return parts.join('|')
}

/** 标记同一父节点下连续同构子节点的重复组（挂到组内每个节点上，便于 LLM 看到成员全集）。 */
function markRepeats(children: IrNode[]): void {
  let i = 0
  while (i < children.length) {
    const sig = structSignature(children[i]!)
    let j = i + 1
    while (j < children.length && structSignature(children[j]!) === sig) j++
    if (j - i >= 2) {
      const group: IrRepeatGroup = { startIndex: i, count: j - i }
      for (let k = i; k < j; k++) children[k]!.repeatGroup = group
      i = j
    } else {
      i++
    }
  }
}

/** 折叠开关类实例名关键词。 */
const TOGGLE_WORDS = ['collapse', 'expand', 'arrow', 'chevron', 'caret', 'unfold', '折叠', '展开']

/** 节点子树（深度≤2）内是否含折叠开关类实例。 */
function hasToggleIn(node: IrNode, depth = 0): boolean {
  if (node.type === 'INSTANCE' && TOGGLE_WORDS.some((w) => node.name.toLowerCase().includes(w))) {
    return true
  }
  if (depth >= 2) return false
  return (node.children ?? []).some((c) => hasToggleIn(c, depth + 1))
}

/**
 * 层级树信号：同一父节点下结构近似的「行」序列，行首 TEXT 相对 x 呈阶梯缩进
 * 或行内含折叠开关 → 报 { levels, hasToggle }。只报事实，不判定组件。
 */
function detectIndentTree(parent: IrNode, children: IrNode[]): IrIndentTree | undefined {
  if (children.length < 3) return undefined
  // 找行首基准 x（第一个子节点的 x）
  const firstX = children[0]!.box?.x
  if (firstX == null) return undefined
  const levels: Record<string, number> = {}
  const toggles: Record<string, boolean> = {}
  let matched = 0
  for (const c of children) {
    if (!c.box || c.box.x == null) continue
    const dx = c.box.x - firstX
    // 16/24px 阶梯缩进（容差 8px）
    const level = Math.round(dx / 20)
    if (Math.abs(level * 20 - dx) <= 8 && level >= 0) {
      levels[c.id] = level
      toggles[c.id] = hasToggleIn(c)
      if (level > 0 || toggles[c.id] || structHasToggleWords(parent)) matched++
    }
  }
  // 至少 3 行匹配且存在缩进或开关才视为树形信号
  const leveled = Object.keys(levels).length
  if (leveled >= 3 && matched >= 1) {
    return { levels, hasToggle: toggles }
  }
  return undefined
}

/** 父节点 name/子树含树形语境词（目录/树/tree 等）。 */
function structHasToggleWords(parent: IrNode): boolean {
  const n = parent.name.toLowerCase()
  return /目录|树|tree|menu|菜单|nav/.test(n)
}

/**
 * 从原始 Figma 节点递归提取 IR 树。
 * @param raw 原始节点
 * @param origin 画板原点（坐标转相对）
 * @param components componentId → 主组件信息映射
 * @param componentSets componentSetId → 组件集信息映射
 * @param depth 递归深度（防失控上限 30）
 */
export function extractIrNode(
  raw: RawNode,
  origin: { x: number; y: number },
  components?: FigmaComponentsMap,
  componentSets?: FigmaComponentSetsMap,
  depth = 0,
): IrNode | null {
  if (raw.visible === false) return null
  if (raw.type === 'RECTANGLE') return null // 截图一律丢弃
  if (depth > 30) return null
  const b = raw.absoluteBoundingBox as
    { x?: number; y?: number; width?: number; height?: number } | undefined
  const { component, variantProps } = extractComponent(raw, components, componentSets)

  const out: IrNode = {
    id: String(raw.id),
    name: String(raw.name ?? ''),
    type: String(raw.type ?? ''),
    ...(b
      ? {
          box: {
            x: Math.round((b.x ?? 0) - origin.x),
            y: Math.round((b.y ?? 0) - origin.y),
            w: Math.round(b.width ?? 0),
            h: Math.round(b.height ?? 0),
          },
        }
      : {}),
  }
  const sizing = extractSizing(raw)
  if (sizing) out.sizing = sizing
  const flex = extractFlex(raw)
  if (flex) out.flex = flex
  const style = extractStyle(raw)
  if (style) out.style = style
  const text = extractText(raw)
  if (text) out.text = text
  if (component) out.component = component
  if (variantProps) out.variantProps = variantProps

  const rawChildren = (raw.children as RawNode[] | undefined) ?? []
  const children = rawChildren
    .map((c) => extractIrNode(c, origin, components, componentSets, depth + 1))
    .filter((c): c is IrNode => c !== null)
  if (children.length > 0) {
    markRepeats(children)
    out.children = children
    if (out.type !== 'TEXT') {
      const tree = detectIndentTree(out, children)
      if (tree) out.indentTree = tree
    }
  }
  return out
}

/**
 * 从画板节点提取 IR 帧产物。
 * @param frame 画板（FRAME 节点）
 * @param components/componentSets Figma 响应中的组件映射（缓存文件里有）
 */
export function extractIrFrame(
  frame: RawNode,
  components?: FigmaComponentsMap,
  componentSets?: FigmaComponentSetsMap,
): IrFrame | null {
  const b = frame.absoluteBoundingBox as { x?: number; y?: number } | undefined
  if (!b) return null
  const root = extractIrNode(frame, { x: b.x ?? 0, y: b.y ?? 0 }, components, componentSets)
  if (!root) return null
  return {
    frameId: String(frame.id),
    frameName: String(frame.name ?? ''),
    root,
  }
}

/** 语义树节点：LLM 在 IR 之上做的组件选型决策（由宿主 agent 产出，渲染器消费）。 */
export interface SemanticNode {
  /** 对应 IR 节点 id（一对一或经 repeat 展开多对一）。 */
  irId: string
  /** 该节点的视觉/结构意图（如「表格行内操作组」「表单行」）。 */
  intent: string
  /** 选定的 React 组件名；原生元素用 div/span/Flex；无对应组件时留空。 */
  component?: string
  /** import 来源（如 antd-yq / @/components/FormLayoutV2）。 */
  import?: string
  /** 选型依据（引用 IR 事实，如「重复行内 Link 实例 + Dropdown 变体」）。 */
  evidence?: string
  /** 确认无对应组件时的候选与缺口说明（进入 checklist）。 */
  unresolved?: { reason: string; candidates?: string[] }
  /** 组件 props（值可直接引用 IR 事实，如 { label: '⧹ir:1033-56309.childText' } 由渲染器解析）。 */
  props?: Record<string, unknown>
  /** 子语义节点。 */
  children?: SemanticNode[]
}

/** 语义树根：画板级语义决策产物（落盘 `.yunqudev/figma/<fileKey>/semantic-<nodeId>.json`）。 */
export interface SemanticFrame {
  frameId: string
  frameName: string
  root: SemanticNode
}
