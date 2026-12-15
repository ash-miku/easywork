/**
 * figmaSemanticInput — 语义层的输入加载：项目规范（conventions）与组件库清单。
 *
 * 语义选型由宿主 agent（LLM）完成；本模块只负责把两份确定性输入准备好：
 * - conventions：figma2codeMap.json 的 `_conventions` 键（禁用/偏好 import、风格约定）
 * - componentCatalog：从 `_conventions.catalogFile` 指向的 Markdown 提取组件清单
 *   （按 `#### 组件名 - 描述` / `### N. 分类` 粗粒度解析，供 LLM 选型参考）
 * 全部纯函数或文件读取，不做任何语义判断。
 */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { loadRegistry } from './figmaRegistry'

/** 项目规范（figma2codeMap.json 的 `_conventions` 键）。 */
export interface Conventions {
  /** 禁止的 import：命中即违规，如 [{ from: 'antd', names: ['Form'] }]。 */
  forbidImports?: { from: string; names: string[] }[]
  /** 偏好的组件来源与组件名（原样回显给 LLM）。 */
  preferImport?: Record<string, string[]>
  /** 样式约定（如 'inline'）。 */
  style?: string
  /** 表单方案（如 'formik'）。 */
  form?: string
  /** 其他备注（原样回显）。 */
  notes?: string[]
  /** 组件库清单文件路径（相对项目根），如 '.claude/skills/components/antd-yq.md'。 */
  catalogFile?: string
}

/** 组件库清单条目。 */
export interface CatalogEntry {
  /** 组件名（如 TableActionColumn）。 */
  name: string
  /** 一句话描述（如「表格行内操作列」）。 */
  description?: string
  /** 所属分类（如「表格类」）。 */
  category?: string
}

/** 加载 `_conventions`；缺失返回空对象（向后兼容：无 _conventions 的映射表正常运行）。 */
export function loadConventions(): Conventions {
  const reg = loadRegistry() as unknown as Record<string, unknown>
  const c = reg._conventions
  if (c && typeof c === 'object') return c as Conventions
  return {}
}

/**
 * 从组件库 Markdown 提取组件清单。
 * 解析规则（antd-yq.md 风格）：
 * - `### N. 分类名` / `## 分类` → 当前分类
 * - `#### 组件名 - 描述` 或 `#### 组件名` → 条目
 * @param markdown 组件库文档全文
 */
export function parseComponentCatalog(markdown: string): CatalogEntry[] {
  const out: CatalogEntry[] = []
  let category: string | undefined
  for (const line of markdown.split('\n')) {
    if (line.startsWith('####')) {
      const comp = line.match(/^####\s+([A-Za-z][A-Za-z0-9.]*)\s*(?:[-—:：]\s*(.+?))?\s*$/)
      if (comp) {
        const entry: CatalogEntry = { name: comp[1]! }
        if (comp[2]) entry.description = comp[2]!.trim()
        if (category) entry.category = category
        out.push(entry)
      }
      continue
    }
    const cat = line.match(/^#{2,3}\s+(?:\d+[.、]\s*)?(.+?)\s*$/)
    if (cat) {
      const name = cat[1]!.trim()
      if (!/^(概述|基本配置|导入方式|使用场景|入口处配置)/.test(name)) category = name
    }
  }
  return out
}

/** 检查 import 是否违反 forbidImports。 */
export function checkConventions(
  imports: { source: string; names: string[] }[],
  conventions: Conventions,
): { violation: string }[] {
  if (!conventions.forbidImports) return []
  const out: { violation: string }[] = []
  for (const imp of imports) {
    for (const rule of conventions.forbidImports) {
      if (imp.source !== rule.from) continue
      for (const n of imp.names) {
        if (rule.names.includes(n)) {
          out.push({ violation: `禁止从 '${imp.source}' 导入 ${n}` })
        }
      }
    }
  }
  return out
}

/**
 * 加载项目根下的组件库清单（conventions.catalogFile）。
 * 文件缺失或未配置返回空数组（不阻断）。
 */
export function loadComponentCatalog(conventions: Conventions): CatalogEntry[] {
  if (!conventions.catalogFile) return []
  const root = process.env.YQ_PROJECT_ROOT ?? process.cwd()
  const file = join(root, conventions.catalogFile)
  if (!existsSync(file)) return []
  return parseComponentCatalog(readFileSync(file, 'utf8'))
}
