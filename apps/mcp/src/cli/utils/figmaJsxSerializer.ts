import type { SimplifiedNode } from './figmaSimplify'
import type { TextComponentConfig } from './figmaRegistry'

/** 序列化结果。 */
export interface SerializeResult {
  tsx: string
  imports: string[]
  unresolved: UnresolvedNode[]
}

/** 未解析节点（交给 LLM 兜底）。 */
export interface UnresolvedNode {
  id: string
  name: string
  type: string
  reason: string
}

/** 判断字符串是否为合法 JS 标识符（合法则对象字面量 key 不带引号）。 */
function isIdentifier(k: string): boolean {
  return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k)
}

/**
 * 把 JS 值序列化为 JSX 表达式内的字面量（对象 key 不带引号、字符串用单引号、布尔/数字原样、递归嵌套）。
 * 用于对象/数组属性（如 title={{ config: { showFormat: false } }}），替代 JSON.stringify 的双引号风格。
 * undefined/null 值在对象内跳过（避免 { a: undefined }）。
 */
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
    const inner = entries
      .map(([k, val]) => `${isIdentifier(k) ? k : `'${k}'`}: ${jsxLiteral(val)}`)
      .join(', ')
    return `{ ${inner} }`
  }
  return 'null'
}

/**
 * 把 props 对象序列化成 JSX 属性串（children 单独处理）。
 * 规则：undefined/null 跳过；true → 裸属性名（不带 `=`）；false → `k={false}`；
 * string → `k="..."`（转义双引号）；number → `k={n}`；object/array → `k={{...}}`（JSX 表达式容器包对象字面量）。
 */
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

/** FlexLayout → JSX 属性串（无有意义属性时返回空串，回落到 div）。 */
function flexToAttrs(flex: NonNullable<SimplifiedNode['flex']>): string {
  const parts: string[] = []
  if (flex.direction === 'vertical') parts.push('vertical')
  if (typeof flex.gap === 'number') parts.push(`gap={${flex.gap}}`)
  if (flex.justify) parts.push(`justify="${flex.justify}"`)
  if (flex.align) parts.push(`align="${flex.align}"`)
  return parts.length > 0 ? ` ${parts.join(' ')}` : ''
}

/** 注册 import（按源合并组件名）。 */
function addImport(imports: Map<string, Set<string>>, source: string, component: string): void {
  const base = source
  if (!imports.has(base)) imports.set(base, new Set())
  imports.get(base)!.add(component)
}

/** 多行缩进。 */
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

/** 把节点序列化成 JSX 字符串（无缩进），收集 import 与 unresolved。 */
function serialize(
  node: SimplifiedNode,
  ctx: {
    imports: Map<string, Set<string>>
    unresolved: UnresolvedNode[]
    textComponent?: TextComponentConfig
    imageUrls?: Record<string, string>
  },
): string | null {
  // 黑盒节点
  if (node.resolved) {
    const { component, import: imp, props, generic } = node.resolved
    addImport(ctx.imports, imp, component)
    const { attrs, childJsx } = propsToAttrs(props)
    const tag = generic ? `${component}<${generic}>` : component
    return childJsx !== null ? `<${tag}${attrs}>${childJsx}</${tag}>` : `<${tag}${attrs} />`
  }

  switch (node.type) {
    case 'TEXT': {
      const styleParts: string[] = []
      if (typeof node.fontSize === 'number') styleParts.push(`fontSize: ${node.fontSize}`)
      if (node.fontWeight && node.fontWeight !== 'normal') {
        styleParts.push(`fontWeight: '${node.fontWeight}'`)
      }
      const text = node.text ?? ''

      // 配置了 _text 组件时，统一用该组件输出（省略号等能力由组件提供）
      const tc = ctx.textComponent
      if (tc) {
        addImport(ctx.imports, tc.import, tc.component)
        const valueProp = tc.valueProp ?? 'value'
        const escaped = text.replace(/"/g, '&quot;')
        const attrs = [` ${valueProp}="${escaped}"`]
        if (styleParts.length > 0) attrs.push(` style={{ ${styleParts.join(', ')} }}`)
        return `<${tc.component}${attrs.join('')} />`
      }

      // 无 _text 配置：有字号/字重时包 <span style>，纯文本原样输出
      if (styleParts.length === 0) return text
      const style = `{{ ${styleParts.join(', ')} }}`
      return `<span style=${style}>${text}</span>`
    }
    case 'VECTOR':
    case 'LINE':
      ctx.unresolved.push({
        id: node.id,
        name: node.name,
        type: node.type,
        reason: '装饰性图形，第一版不转换',
      })
      return null
    case 'RECTANGLE':
    case 'ELLIPSE': {
      const styleParts: string[] = []
      if (node.layout) styleParts.push(`width: ${node.layout.w}`, `height: ${node.layout.h}`)
      if (node.imageRef) {
        if (node.style?.radius) styleParts.push(`borderRadius: ${node.style.radius}`)
        styleParts.push("objectFit: 'cover'")
        const src = ctx.imageUrls?.[node.imageRef]
        const alt = (node.name ?? '').replace(/"/g, '&quot;')
        const style = `{{ ${styleParts.join(', ')} }}`
        if (src) {
          return `<img src="${src.replace(/"/g, '&quot;')}" alt="${alt}" style=${style} />`
        }
        return `<img data-figma-image-ref="${node.imageRef}" alt="${alt}" style=${style} />`
      }
      if (node.style?.bg) styleParts.push(`background: '${node.style.bg}'`)
      if (node.style?.radius) styleParts.push(`borderRadius: ${node.style.radius}`)
      const style = `{{ ${styleParts.join(', ')} }}`
      return `<div style=${style} />`
    }
    default: {
      // FRAME / GROUP / INSTANCE（未命中）/ SECTION
      // 仅当 flex 有可表达属性（vertical/gap/justify/align）时才用 <Flex>，否则回落 div（不引入 Flex import）。
      const flexAttrs = node.flex ? flexToAttrs(node.flex) : ''
      if (flexAttrs) addImport(ctx.imports, 'antd', 'Flex')
      const children = (node.children ?? [])
        .map((c) => serialize(c, ctx))
        .filter((c): c is string => c !== null)
      if (children.length === 0 && !node.flex && node.imageRef) {
        const styleParts: string[] = []
        if (node.layout) styleParts.push(`width: ${node.layout.w}`, `height: ${node.layout.h}`)
        if (node.style?.radius) styleParts.push(`borderRadius: ${node.style.radius}`)
        styleParts.push("objectFit: 'cover'")
        const src = ctx.imageUrls?.[node.imageRef]
        const alt = (node.name ?? '').replace(/"/g, '&quot;')
        const style = `{{ ${styleParts.join(', ')} }}`
        if (src) {
          return `<img src="${src.replace(/"/g, '&quot;')}" alt="${alt}" style=${style} />`
        }
        return `<img data-figma-image-ref="${node.imageRef}" alt="${alt}" style=${style} />`
      }
      if (children.length === 0 && !node.flex) {
        ctx.unresolved.push({
          id: node.id,
          name: node.name,
          type: node.type,
          reason: '无子节点且无 flex，散装无法转换',
        })
        return null
      }
      if (flexAttrs) {
        if (children.length === 0) return `<Flex${flexAttrs} />`
        return `<Flex${flexAttrs}>\n${indent(children, '  ')}\n</Flex>`
      }
      const tag = node.type === 'SECTION' ? 'section' : 'div'
      if (children.length === 0) return `<${tag} />`
      return `<${tag}>\n${indent(children, '  ')}\n</${tag}>`
    }
  }
}

/**
 * 把简化树序列化成 JSX 字符串 + 合并 import + 收集 unresolved。
 * @param root SimplifiedNode 根节点
 * @param textComponent 文本组件配置（registry `_text` 键），配置后 TEXT 节点输出为该组件
 * @param imageUrls 可选的 Figma imageRef → 下载 URL 映射表
 */
export function serializeTree(
  root: SimplifiedNode,
  textComponent?: TextComponentConfig,
  imageUrls?: Record<string, string>,
): SerializeResult {
  const imports = new Map<string, Set<string>>()
  const unresolved: UnresolvedNode[] = []
  const tsx = serialize(root, { imports, unresolved, textComponent, imageUrls }) ?? ''
  const importLines = [...imports.entries()].map(([source, comps]) => {
    const names = [...comps].sort().join(', ')
    return `import { ${names} } from '${source}'`
  })
  return { tsx, imports: importLines, unresolved }
}
