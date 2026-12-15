/**
 * figmaIrRender — 语义树 → JSX 渲染器（确定性，无 LLM）。
 *
 * 输入 SemanticFrame（宿主 agent 基于 IR 做出的组件选型决策树）+ IrFrame（事实），
 * 输出完整 .tsx 源码。确定性转换包括：
 * - FILL 尺寸 → style={{ width: '100%' }}（纵向 FILL 在纵向 Flex 中 → flex: 1）
 * - 黑盒组件注入尺寸 style
 * - auto-layout → antd Flex
 * - TEXT → 文本组件或 span（带 fontSize/lineHeight）
 * 同时产出 checklist（unresolved 节点、违规 import）。
 */
import type { IrFrame, IrNode } from './figmaIr'
import type { SemanticFrame, SemanticNode } from './figmaIrExtract'
import type { Conventions } from './figmaSemanticInput'
import { checkConventions } from './figmaSemanticInput'
import type { TextComponentConfig } from './figmaRegistry'

/** 渲染结果。 */
export interface RenderResult {
  /** JSX 片段（无外层函数）。 */
  tsx: string
  /** import 语句行（按源合并）。 */
  imports: string[]
  /** 未解决节点（语义层显式标记 unresolved 的），实现时必须处理或说明。 */
  unresolved: { irId: string; intent: string; reason: string; candidates?: string[] }[]
  /** 违反项目规范的地方（对语义树声明的 imports 预检）。 */
  violations: { violation: string }[]
}

/** 渲染上下文。 */
interface RenderCtx {
  imports: Map<string, Set<string>>
  unresolved: RenderResult['unresolved']
  textComponent?: TextComponentConfig
}

/** 判断合法 JS 标识符。 */
function isIdentifier(k: string): boolean {
  return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k)
}

/** JS 值 → JSX 字面量（单引号字符串、对象 key 不带引号）。 */
function jsxLiteral(v: unknown): string {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'boolean') return String(v)
  if (typeof v === 'number') return String(v)
  if (typeof v === 'string') return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
  if (Array.isArray(v)) return `[${v.map(jsxLiteral).join(', ')}]`
  if (typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>).filter(
      ([, val]) => val !== undefined && val !== null,
    )
    if (entries.length === 0) return '{}'
    return `{ ${entries.map(([k, val]) => `${isIdentifier(k) ? k : `'${k}'`}: ${jsxLiteral(val)}`).join(', ')} }`
  }
  return 'null'
}

/** props 对象 → JSX 属性串。 */
function propsToAttrs(props: Record<string, unknown>): { attrs: string; childJsx: string | null } {
  const { children, ...rest } = props
  const parts: string[] = []
  for (const [k, v] of Object.entries(rest)) {
    if (v === undefined || v === null) continue
    if (v === true) parts.push(k)
    else if (v === false) parts.push(`${k}={false}`)
    else if (typeof v === 'string') parts.push(`${k}="${v.replace(/"/g, '&quot;')}"`)
    else if (typeof v === 'number') parts.push(`${k}={${v}}`)
    else parts.push(`${k}={${jsxLiteral(v)}}`)
  }
  return {
    attrs: parts.length ? ` ${parts.join(' ')}` : '',
    childJsx: typeof children === 'string' ? children : null,
  }
}

/** 注册 import。 */
function addImport(imports: Map<string, Set<string>>, source: string, component: string): void {
  if (!imports.has(source)) imports.set(source, new Set())
  imports.get(source)!.add(component)
}

/** 缩进。 */
function indent(lines: string[], pad: string): string {
  return lines
    .map((l) =>
      l
        .split('\n')
        .map((seg) => pad + seg)
        .join('\n'),
    )
    .join('\n')
}

/** IR 节点的尺寸 → style 对象条目（语义层未指定组件时也用于 div/Flex 兜底）。 */
function sizingToEntries(ir: IrNode | undefined): [string, unknown][] {
  if (!ir) return []
  const entries: [string, unknown][] = []
  if (ir.sizing?.h === 'FILL') entries.push(['width', '100%'])
  if (ir.sizing?.v === 'FILL') entries.push(['flex', 1])
  return entries
}

/** auto-layout → Flex 属性。 */
function flexToAttrs(ir: IrNode | undefined): string {
  if (!ir?.flex) return ''
  const parts: string[] = []
  if (ir.flex.direction === 'vertical') parts.push('vertical')
  if (typeof ir.flex.gap === 'number') parts.push(`gap={${ir.flex.gap}}`)
  if (ir.flex.justify) parts.push(`justify="${ir.flex.justify}"`)
  if (ir.flex.align) parts.push(`align="${ir.flex.align}"`)
  return parts.length ? ` ${parts.join(' ')}` : ''
}

/** 找 IR 节点（按 id）。 */
function findIr(ir: IrNode | undefined, id: string): IrNode | undefined {
  if (!ir) return undefined
  if (ir.id === id) return ir
  for (const c of ir.children ?? []) {
    const r = findIr(c, id)
    if (r) return r
  }
  return undefined
}

/** 序列化单个语义节点。 */
function serializeSemantic(sem: SemanticNode, irRoot: IrNode, ctx: RenderCtx): string | null {
  const ir = findIr(irRoot, sem.irId)

  // 语义层显式标记 unresolved → 不渲染，进 checklist
  if (sem.unresolved) {
    ctx.unresolved.push({
      irId: sem.irId,
      intent: sem.intent,
      reason: sem.unresolved.reason,
      ...(sem.unresolved.candidates ? { candidates: sem.unresolved.candidates } : {}),
    })
    return null
  }

  // 有组件选型 → 黑盒渲染
  if (sem.component && sem.import) {
    addImport(ctx.imports, sem.import, sem.component)
    const sizingEntries = sizingToEntries(ir)
    const props = { ...(sem.props ?? {}) }
    if (sizingEntries.length > 0) {
      props.style = Object.assign(
        {},
        (props.style as Record<string, unknown> | undefined) ?? {},
        Object.fromEntries(sizingEntries),
      )
    }
    const { attrs, childJsx } = propsToAttrs(props)
    if (childJsx !== null) return `<${sem.component}${attrs}>${childJsx}</${sem.component}>`
    const kids = (sem.children ?? [])
      .map((c: SemanticNode) => serializeSemantic(c, irRoot, ctx))
      .filter((c): c is string => c !== null)
    if (kids.length === 0) return `<${sem.component}${attrs} />`
    return `<${sem.component}${attrs}>\n${indent(kids, '  ')}\n</${sem.component}>`
  }

  // 无选型 → 按 IR 事实兜底渲染（Flex / div / TEXT）
  const kids = (sem.children ?? [])
    .map((c: SemanticNode) => serializeSemantic(c, irRoot, ctx))
    .filter((c): c is string => c !== null)

  // TEXT 节点兜底
  if (ir?.type === 'TEXT' && ir.text) {
    const styleParts = sizingToEntries(ir).map(
      ([k, v]) => `${k}: ${typeof v === 'string' ? `'${v}'` : v}`,
    )
    if (typeof ir.text.fontSize === 'number') styleParts.push(`fontSize: ${ir.text.fontSize}`)
    if (typeof ir.text.lineHeightPx === 'number')
      styleParts.push(`lineHeight: '${ir.text.lineHeightPx}px'`)
    const tc = ctx.textComponent
    if (tc) {
      addImport(ctx.imports, tc.import, tc.component)
      const valueProp = tc.valueProp ?? 'value'
      const escaped = ir.text.characters.replace(/"/g, '&quot;')
      const attrs = [` ${valueProp}="${escaped}"`]
      if (styleParts.length > 0) attrs.push(` style={{ ${styleParts.join(', ')} }}`)
      return `<${tc.component}${attrs.join('')} />`
    }
    if (styleParts.length === 0) return ir.text.characters
    return `<span style={{ ${styleParts.join(', ')} }}>${ir.text.characters}</span>`
  }

  const flexAttrs = flexToAttrs(ir)
  const styleEntries = sizingToEntries(ir).map(
    ([k, v]) => `${k}: ${typeof v === 'string' ? `'${v}'` : v}`,
  )
  const styleAttr = styleEntries.length > 0 ? ` style={{ ${styleEntries.join(', ')} }}` : ''
  if (flexAttrs) {
    addImport(ctx.imports, 'antd', 'Flex')
    if (kids.length === 0) return `<Flex${flexAttrs}${styleAttr} />`
    return `<Flex${flexAttrs}${styleAttr}>\n${indent(kids, '  ')}\n</Flex>`
  }
  if (kids.length === 0 && styleAttr) return `<div${styleAttr} />`
  if (kids.length === 0) return null
  return `<div${styleAttr}>\n${indent(kids, '  ')}\n</div>`
}

/**
 * 渲染语义树为 JSX。
 * @param sem 语义树（LLM 产出）
 * @param ir 对应的 IR 帧（事实来源）
 * @param conventions 项目规范（预检 sem 中声明的 imports）
 * @param textComponent 文本组件配置（registry `_text`）
 */
export function renderSemantic(
  sem: SemanticFrame,
  ir: IrFrame,
  conventions?: Conventions,
  textComponent?: TextComponentConfig,
): RenderResult {
  const imports = new Map<string, Set<string>>()
  const unresolved: RenderResult['unresolved'] = []
  const tsx = serializeSemantic(sem.root, ir.root, { imports, unresolved, textComponent }) ?? ''

  // 对语义树声明过的 import 预检规范（在渲染收集的 imports 上做）
  const declared = [...imports.entries()].map(([source, names]) => ({ source, names: [...names] }))
  const violations = conventions ? checkConventions(declared, conventions) : []

  const importLines = declared
    .map(({ source, names }) => ({ source, names: [...names].sort() }))
    .sort((a, b) => a.source.localeCompare(b.source))
    .map(({ source, names }) => `import { ${names.join(', ')} } from '${source}'`)
  return { tsx, imports: importLines, unresolved, violations }
}

/**
 * 组装完整 .tsx 源码（import 块 + export default function）。
 */
export function buildTsxFromSemantic(result: RenderResult, componentName: string): string {
  const head = result.imports.length > 0 ? `${result.imports.join('\n')}\n\n` : ''
  const body = result.tsx || '{/* TODO: 根节点无可见内容 */}'
  const padded = body
    .split('\n')
    .map((line) => (line.length > 0 ? `    ${line}` : line))
    .join('\n')
  return `${head}export default function ${componentName}() {\n  return (\n${padded}\n  )\n}\n`
}
