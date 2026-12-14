import {
  resolveComponent,
  normalizeName,
  type Registry,
  type RegistryNode,
  type ResolvedComponent,
  type LayoutConfig,
  type NodeTypeHint,
} from './figmaRegistry'

/** 黑盒化时附带的子树摘要（供调用方判断「是否黑盒掉了大块内容」）。 */
export interface ChildrenSummary {
  /** 子树内部 TEXT 字符（去重，最多 20 条）。 */
  texts: string[]
  /** 直接子 INSTANCE 名称及数量（去重）。 */
  instanceNames: string[]
  /** 子树节点总数。 */
  totalNodes: number
  /** 超过阈值（50）时给 warning。 */
  warning?: string
}

/** 瘦身后的节点（codegen 中间表示）。 */
export interface SimplifiedNode {
  id: string
  name: string
  type: string
  visible?: boolean
  /** TEXT 文本内容。 */
  text?: string
  /** 字号（TEXT 节点，待启发式用）。 */
  fontSize?: number
  /** 字重关键词（TEXT 节点，序列化为 span 样式用）。 */
  fontWeight?: 'normal' | 'bold'
  /** 布局边界（取自 absoluteBoundingBox）。 */
  layout?: { x: number; y: number; w: number; h: number }
  /** auto-layout 信息（容器节点布局用）。 */
  flex?: FlexLayout
  /** 极简样式（散装兜底用）。 */
  style?: { bg?: string; radius?: number }
  /** IMAGE 填充引用的 Figma imageRef（用于还原真实图片资源而非空 div 占位）。 */
  imageRef?: string
  /** 命中 registry 的解析结果（黑盒）。 */
  resolved?: ResolvedComponent
  /** 黑盒节点的内部子树摘要（判断是否误收大块内容）。 */
  childrenSummary?: ChildrenSummary
  /** 子节点（命中 registry 的节点无 children）。 */
  children?: SimplifiedNode[]
}

/** auto-layout（映射 antd Flex）。 */
export interface FlexLayout {
  direction: 'vertical' | 'horizontal'
  gap?: number
  justify?: string
  align?: string
  paddingTop?: number
  paddingRight?: number
  paddingBottom?: number
  paddingLeft?: number
}

/** 原始 figma 节点（宽松类型）。 */
type RawNode = Record<string, unknown>

/** 把 rgba(0-1) 转 hex。 */
function rgbaToHex(r: number, g: number, b: number): string {
  const h = (n: number) =>
    Math.round(n * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${h(r)}${h(g)}${h(b)}`
}

/** 提取 auto-layout → FlexLayout（无 layoutMode 返回 undefined）。 */
function extractFlex(raw: RawNode): FlexLayout | undefined {
  const mode = raw.layoutMode
  if (!mode || mode === 'NONE') return undefined
  return {
    direction: mode === 'VERTICAL' ? 'vertical' : 'horizontal',
    gap: typeof raw.itemSpacing === 'number' ? raw.itemSpacing : undefined,
    justify: mapAxis(raw.primaryAxisAlignItems as string),
    align: mapCrossAxis(raw.counterAxisAlignItems as string),
    paddingTop: raw.paddingTop as number,
    paddingRight: raw.paddingRight as number,
    paddingBottom: raw.paddingBottom as number,
    paddingLeft: raw.paddingLeft as number,
  }
}
function mapAxis(v?: string): string | undefined {
  return (
    { MIN: 'start', CENTER: 'center', MAX: 'end', SPACE_BETWEEN: 'space-between' } as Record<
      string,
      string
    >
  )[v ?? '']
}
function mapCrossAxis(v?: string): string | undefined {
  return (
    { MIN: 'start', CENTER: 'center', MAX: 'end', BASELINE: 'baseline' } as Record<string, string>
  )[v ?? '']
}

/** 提取可见的 IMAGE 填充的 imageRef（Figma 图片资源引用）。 */
function extractImageRef(raw: RawNode): string | undefined {
  const fills = raw.fills as RawNode[] | undefined
  if (!Array.isArray(fills)) return undefined
  for (const fill of fills) {
    if (fill?.visible === false) continue
    if (fill?.type === 'IMAGE' && typeof fill.imageRef === 'string' && fill.imageRef) {
      return fill.imageRef
    }
  }
  return undefined
}

/** 提取极简样式（SOLID 背景色 + 圆角）。 */
function extractStyle(raw: RawNode): { bg?: string; radius?: number } | undefined {
  const out: { bg?: string; radius?: number } = {}
  const fills = raw.fills as RawNode[] | undefined
  if (Array.isArray(fills) && fills[0]?.type === 'SOLID') {
    const c = fills[0].color as { r: number; g: number; b: number }
    if (c) out.bg = rgbaToHex(c.r, c.g, c.b)
  }
  if (typeof raw.cornerRadius === 'number' && raw.cornerRadius !== 0) out.radius = raw.cornerRadius
  return Object.keys(out).length > 0 ? out : undefined
}

/** 递归把 TEXT 子节点的字符拼出来（黑盒 children 取值用）。 */
function firstText(node: RawNode): string | undefined {
  if (node.type === 'TEXT') return node.characters as string
  for (const c of (node.children as RawNode[] | undefined) ?? []) {
    const t = firstText(c)
    if (t !== undefined) return t
  }
  return undefined
}

/**
 * 把原始 figma children 映射成 RegistryNode 树（仅保留 name/type/characters/children）。
 * 规则⑨ 的 findTextByName / childValue 需在 RegistryNode 上递归遍历真实子节点。
 */
function toRegistryChildren(children: RawNode[] | undefined): RegistryNode[] | undefined {
  if (!children?.length) return undefined
  return children.map((c) => ({
    name: c.name as string | undefined,
    type: c.type as string | undefined,
    characters: c.characters as string | undefined,
    children: toRegistryChildren(c.children as RawNode[] | undefined),
  }))
}

/**
 * 把 figma 数值字重转 CSS 关键词：≥500 → bold；其余 → normal。
 * （CSS font-weight 仅有 normal/bold 关键字；500 无对应词，并入 bold。）
 */
function fontWeightKeyword(fw: number): 'normal' | 'bold' {
  return fw >= 500 ? 'bold' : 'normal'
}

/** 判断节点是否被 _layout 壳层剔除规则命中（type 精确匹配 / 归一化 name 子串包含）。 */
function isExcluded(node: RawNode, layout?: LayoutConfig): boolean {
  if (!layout) return false
  if (layout.excludeTypes?.includes(node.type as string)) return true
  if (layout.excludeNames?.length) {
    const name = normalizeName(node.name as string)
    if (layout.excludeNames.some((n) => name.includes(normalizeName(n)))) return true
  }
  return false
}

/** 黑盒子树节点数 warning 阈值。 */
export const CHILDREN_SUMMARY_WARNING_THRESHOLD = 50

/**
 * 统计黑盒节点的内部子树摘要：TEXT 字符、子 INSTANCE 名称、节点总数。
 * @param raw 原始 figma 节点
 */
export function summarizeChildren(raw: RawNode): ChildrenSummary {
  const texts = new Set<string>()
  const instanceNames = new Set<string>()
  let totalNodes = 0
  const walk = (n: RawNode): void => {
    totalNodes++
    if (n.type === 'TEXT' && n.characters) texts.add(String(n.characters))
    if (n.type === 'INSTANCE' && n.name) instanceNames.add(String(n.name))
    for (const c of (n.children as RawNode[] | undefined) ?? []) walk(c)
  }
  for (const c of (raw.children as RawNode[] | undefined) ?? []) walk(c)
  const out: ChildrenSummary = {
    texts: [...texts].slice(0, 20),
    instanceNames: [...instanceNames],
    totalNodes,
  }
  if (totalNodes > CHILDREN_SUMMARY_WARNING_THRESHOLD) {
    out.warning = `黑盒节点内部子树含 ${totalNodes} 个节点，可能黑盒掉了大块内容，请人工核对`
  }
  return out
}

/**
 * 瘦身原始 figma 节点：砍字段 + 命中 registry 黑盒化（裁内部子树）。
 * @param raw Figma API 原始节点
 * @param registry 项目 figma2codeMap.json（已加载）
 * @param layout 页面壳层剔除配置；仅作用于传入节点的直接子节点（页面外壳），递归子层不剔除
 * @returns SimplifiedNode；visible=false 返回 null
 */
export function simplifyTree(
  raw: RawNode,
  registry: Registry,
  layout?: LayoutConfig,
): SimplifiedNode | null {
  if (raw.visible === false) return null
  // 截图（RECTANGLE）一律丢弃：不参与 codegen、不进规格输出
  if (raw.type === 'RECTANGLE') return null

  const box = raw.absoluteBoundingBox as RawNode | undefined
  const boxLayout = box
    ? {
        x: Math.round(box.x as number),
        y: Math.round(box.y as number),
        w: Math.round(box.width as number),
        h: Math.round(box.height as number),
      }
    : undefined

  // 命中 registry → 黑盒化（不保留 children，附 childrenSummary 供误收排查）。
  // 匹配收紧：INSTANCE 优先按 componentId 匹配、再按 name；FRAME 仅 entry.matchFrame=true 才命中
  // （防止普通容器 FRAME 因名字恰同 registry 条目被整块收空，如列表 FRAME 恰好叫 card）。
  if (raw.type === 'INSTANCE' || raw.type === 'FRAME') {
    const nodeType = raw.type as NodeTypeHint
    const regNode: RegistryNode = {
      name: raw.name as string,
      componentProperties: raw.componentProperties as RegistryNode['componentProperties'],
      text: firstText(raw), // 预提取内部第一个 TEXT 子节点的 characters（规则②用）
      children: toRegistryChildren(raw.children as RawNode[] | undefined), // 规则⑨ 子节点取值用
      layout: boxLayout ? { w: boxLayout.w, h: boxLayout.h } : undefined,
    }
    const resolved = resolveComponent(regNode, registry, {
      nodeType,
      ...(raw.componentId ? { componentId: String(raw.componentId) } : {}),
    })
    if (resolved) {
      return {
        id: raw.id as string,
        name: raw.name as string,
        type: raw.type as string,
        layout: boxLayout,
        resolved,
        childrenSummary: summarizeChildren(raw),
      }
    }
  }

  const out: SimplifiedNode = {
    id: raw.id as string,
    name: raw.name as string,
    type: raw.type as string,
    ...(raw.visible !== undefined ? { visible: raw.visible as boolean } : {}),
    ...(boxLayout ? { layout: boxLayout } : {}),
  }

  if (raw.type === 'TEXT') {
    out.text = raw.characters as string
    const textStyle = raw.style as RawNode | undefined
    if (textStyle?.fontSize) out.fontSize = textStyle.fontSize as number
    if (typeof textStyle?.fontWeight === 'number') {
      out.fontWeight = fontWeightKeyword(textStyle.fontWeight)
    }
    return out
  }

  const flex = extractFlex(raw)
  if (flex) out.flex = flex
  const style = extractStyle(raw)
  if (style) out.style = style
  const imageRef = extractImageRef(raw)
  if (imageRef) out.imageRef = imageRef

  // 子节点遍历：_layout 壳层剔除（Menu/Sidebar/RECTANGLE 等）在所有递归层统一生效。
  let rawChildren = (raw.children as RawNode[] | undefined)?.filter((c) => !isExcluded(c, layout))
  // 无 auto-layout 的容器（GROUP 或 layoutMode 未定义）：子节点是绝对定位，按视觉坐标排序（y 从上到下，y 相同按 x 从左到右）。
  // 有 auto-layout 的容器保持节点树原序（auto-layout 已定义视觉顺序）。
  const hasAutoLayout = raw.layoutMode && raw.layoutMode !== 'NONE'
  if (rawChildren && !hasAutoLayout) {
    rawChildren = [...rawChildren].sort((a, b) => {
      const ay = (a.absoluteBoundingBox as { y?: number } | undefined)?.y ?? 0
      const by = (b.absoluteBoundingBox as { y?: number } | undefined)?.y ?? 0
      if (Math.abs(ay - by) > 1) return ay - by
      const ax = (a.absoluteBoundingBox as { x?: number } | undefined)?.x ?? 0
      const bx = (b.absoluteBoundingBox as { x?: number } | undefined)?.x ?? 0
      return ax - bx
    })
  }
  const children = rawChildren
    ?.map((c) => simplifyTree(c, registry, layout))
    .filter((c): c is SimplifiedNode => c !== null)
  if (children && children.length > 0) out.children = children

  return out
}
