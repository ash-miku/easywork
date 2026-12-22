/**
 * htmlToMarkdown — Teambition 富文本 html 片段转 markdown（零依赖）。
 *
 * 面向 getRtfRender 返回的 <article> 片段与富文本评论正文：块级标签映射标题/列表/
 * 引用/表格/代码块，行内标签映射加粗/斜体/删除线/链接，<img> 可经 attachments
 * 映射（{ 路径key: 签名地址 }）解析出可下载 src。未识别标签按透明容器处理。
 */

/** 元素节点。 */
interface HtmlElement {
  type: 'element'
  name: string
  attrs: Record<string, string>
  children: HtmlNode[]
}

/** html 节点：文本或元素。 */
type HtmlNode = { type: 'text'; value: string } | HtmlElement

/** 无子元素的自闭合标签。 */
const VOID_TAGS: Record<string, true> = {
  img: true,
  br: true,
  hr: true,
  input: true,
  meta: true,
  link: true,
  source: true,
  wbr: true,
}

/** 内容不参与转换的标签（序列化时整棵丢弃）。 */
const DROPPED_TAGS: Record<string, true> = {
  style: true,
  script: true,
  head: true,
  title: true,
}

/** 命名实体（nbsp 直接归一为空格，随空白折叠）。 */
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

/** 解码 html 实体（命名 + 十进制/十六进制数字）。 */
const decodeEntities = (input: string): string =>
  input.replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (raw, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : raw
    }
    return NAMED_ENTITIES[body] ?? raw
  })

/** 解析属性串 { name: value }（无值属性置空串）。 */
const parseAttrs = (raw: string): Record<string, string> => {
  const attrs: Record<string, string> = {}
  const re = /([a-zA-Z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    attrs[m[1]!.toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? ''
  }
  return attrs
}

/** 容差解析 html 片段为节点树：未闭合标签在栈回退时收口，孤立闭合标签忽略。 */
const parseHtml = (html: string): HtmlNode[] => {
  const root: HtmlElement = { type: 'element', name: '', attrs: {}, children: [] }
  const stack: HtmlElement[] = [root]
  const top = (): HtmlElement => stack[stack.length - 1]!
  const pushText = (value: string) => {
    if (value) top().children.push({ type: 'text', value })
  }

  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>)]*?)>)/g
  let pos = 0
  for (;;) {
    const lt = html.indexOf('<', pos)
    if (lt < 0) break
    // 注释整体跳过；非标签的 '<' 按字面文本
    if (html.startsWith('<!--', lt)) {
      pushText(html.slice(pos, lt))
      const end = html.indexOf('-->', lt + 4)
      pos = end < 0 ? html.length : end + 3
      continue
    }
    tagRe.lastIndex = lt
    const m = tagRe.exec(html)
    if (!m || m.index !== lt) {
      pushText(html.slice(pos, lt + 1))
      pos = lt + 1
      continue
    }
    pushText(html.slice(pos, lt))
    const [, closing, rawName, rawAttrs] = m
    const name = rawName!.toLowerCase()
    if (!closing && name in VOID_TAGS) {
      top().children.push({
        type: 'element',
        name,
        attrs: parseAttrs(rawAttrs ?? ''),
        children: [],
      })
    } else if (closing) {
      for (let i = stack.length - 1; i > 0; i--) {
        const node = stack[i]!
        if (node.name === name) {
          stack.length = i
          break
        }
      }
    } else {
      const el: HtmlElement = {
        type: 'element',
        name,
        attrs: parseAttrs(rawAttrs ?? ''),
        children: [],
      }
      top().children.push(el)
      stack.push(el)
    }
    pos = lt + m[0].length
  }
  pushText(html.slice(pos))
  return root.children
}

/** 序列化上下文。 */
interface SerializeCtx {
  pre: boolean
  lists: Array<{ ordered: boolean; index: number }>
  attachments?: Record<string, string>
}

/** <img src> 经 attachments 映射解析：精确 key → 路径后缀 → 原样返回。 */
const resolveImageSrc = (src: string, attachments: Record<string, string> | undefined): string => {
  if (!attachments) return src
  if (attachments[src]) return attachments[src]!
  for (const [key, url] of Object.entries(attachments)) {
    if (src && (key.endsWith(src) || src.endsWith(key))) return url
  }
  return src
}

/** 文本节点：解码实体；pre 外折叠连续空白。 */
const textOf = (value: string, ctx: SerializeCtx): string => {
  const decoded = decodeEntities(value)
  return ctx.pre ? decoded : decoded.replace(/[\t\r\n ]+/g, ' ')
}

/** 解析 <img> 的 markdown 形态。 */
const imageMd = (attrs: Record<string, string>, ctx: SerializeCtx): string => {
  const src = resolveImageSrc(attrs.src ?? '', ctx.attachments)
  if (!src) return ''
  const alt = (attrs.alt ?? '').replace(/[[\]]/g, '')
  return `![${alt}](${src})`
}

/** 行内扁平化：去块级空行（** 标记不能跨行），换行折叠为空格。 */
const flattenInline = (md: string): string =>
  md
    .replace(/\n{2,}/g, '\n')
    .replace(/\n/g, ' ')
    .trim()

/** 序列化列表（支持嵌套：子列表续行随父项缩进）。 */
const serializeList = (children: HtmlNode[], ordered: boolean, ctx: SerializeCtx): string => {
  ctx.lists.push({ ordered, index: 0 })
  const item = ctx.lists[ctx.lists.length - 1]!
  const indent = '  '.repeat(ctx.lists.length - 1)
  const lines: string[] = []
  for (const child of children) {
    if (child.type !== 'element' || child.name !== 'li') continue
    item.index++
    const marker = ordered ? `${item.index}. ` : '- '
    // 紧凑列表：项内空行折叠为单换行（嵌套子列表/段落直接接续）
    const body = serializeNodes(child.children, ctx)
      .trim()
      .replace(/\n{2,}/g, '\n')
    const bodyLines = body.split('\n')
    lines.push(`${indent}${marker}${bodyLines[0]!.trim()}`)
    for (const line of bodyLines.slice(1)) {
      lines.push(line ? `${indent}  ${line.trim()}` : '')
    }
  }
  ctx.lists.pop()
  return lines.join('\n')
}

/** 序列化表格为管道表（首行全 th 时补表头分隔行）。 */
const serializeTable = (children: HtmlNode[], ctx: SerializeCtx): string => {
  const rows: Array<{ cells: string[]; header: boolean }> = []
  for (const tr of children) {
    if (tr.type !== 'element' || tr.name !== 'tr') continue
    const cells: string[] = []
    let header = true
    for (const cell of tr.children) {
      if (cell.type !== 'element' || (cell.name !== 'td' && cell.name !== 'th')) continue
      if (cell.name !== 'th') header = false
      cells.push(flattenInline(serializeNodes(cell.children, ctx)).replace(/\|/g, '\\|'))
    }
    if (cells.length) rows.push({ cells, header })
  }
  if (!rows.length) return ''
  const toLine = (cells: string[]) => `| ${cells.join(' | ')} |`
  const lines = [toLine(rows[0]!.cells)]
  if (rows[0]!.header) lines.push(`|${rows[0]!.cells.map(() => ' --- ').join('|')}|`)
  for (const row of rows.slice(rows[0]!.header ? 1 : 0)) lines.push(toLine(row.cells))
  return lines.join('\n')
}

/** 序列化节点列表。 */
const serializeNodes = (nodes: HtmlNode[], ctx: SerializeCtx): string =>
  nodes
    .map((node) => {
      if (node.type === 'text') return textOf(node.value, ctx)
      const { name, attrs, children } = node
      if (name in DROPPED_TAGS) return ''
      switch (name) {
        case 'h1':
        case 'h2':
        case 'h3':
        case 'h4':
        case 'h5':
        case 'h6': {
          const inline = flattenInline(serializeNodes(children, ctx))
          return inline ? `\n\n${'#'.repeat(Number(name[1]))} ${inline}\n\n` : ''
        }
        case 'p':
        case 'div':
        case 'section':
        case 'figure':
        case 'figcaption':
          return `\n\n${serializeNodes(children, ctx).trim()}\n\n`
        case 'br':
          return '\n'
        case 'strong':
        case 'b': {
          const inner = flattenInline(serializeNodes(children, ctx))
          return inner ? `**${inner}**` : ''
        }
        case 'em':
        case 'i': {
          const inner = flattenInline(serializeNodes(children, ctx))
          return inner ? `*${inner}*` : ''
        }
        case 'del':
        case 's':
        case 'strike': {
          const inner = flattenInline(serializeNodes(children, ctx))
          return inner ? `~~${inner}~~` : ''
        }
        case 'code':
          return ctx.pre ? serializeNodes(children, ctx) : `\`${serializeNodes(children, ctx)}\``
        case 'pre':
          return `\n\n\`\`\`\n${serializeNodes(children, { ...ctx, pre: true }).replace(/\n+$/, '')}\n\`\`\`\n\n`
        case 'a': {
          const inner = flattenInline(serializeNodes(children, ctx))
          const href = attrs.href ?? ''
          return href ? `[${inner}](${href})` : inner
        }
        case 'img':
          return imageMd(attrs, ctx)
        case 'ul':
        case 'ol':
          return `\n\n${serializeList(children, name === 'ol', ctx)}\n\n`
        case 'li':
          // 孤立 li（父不是 ul/ol）按无序列表项兜底
          return `\n\n${serializeList([node], false, ctx)}\n\n`
        case 'blockquote':
          return `\n\n${serializeNodes(children, ctx)
            .trim()
            .split('\n')
            .map((line) => (line ? `> ${line}` : '>'))
            .join('\n')}\n\n`
        case 'table':
          return `\n\n${serializeTable(children, ctx)}\n\n`
        case 'hr':
          return '\n\n---\n\n'
        default:
          // article/body/span 等未识别标签：透明容器
          return serializeNodes(children, ctx)
      }
    })
    .join('')

/**
 * html 片段转 markdown。
 * @param html 富文本 html（rtf 渲染片段或富文本评论正文）
 * @param options.attachments { 路径key: 签名地址 }，用于把 <img src> 的路径 key 换成可下载链接
 * @returns markdown 文本（首尾空白已去；连续空行折叠为一个空行）
 */
export const htmlToMarkdown = (
  html: string,
  options: { attachments?: Record<string, string> } = {},
): string =>
  serializeNodes(parseHtml(html), { pre: false, lists: [], attachments: options.attachments })
    .replace(/\n{3,}/g, '\n\n')
    .trim()
