import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

/** 一条 props 推导规则（8 种形态之一）。 */
export type PropRule =
  | {
      from: string
      map?: Record<string, string>
      default?: string | boolean | number
      unless?: string | number | boolean
    } // ① 枚举映射（default 可为布尔，如 default:true；unless 命中则不输出，用于省略组件默认值）
  | { text: true } // ② 取文本（递归找内部第一个 TEXT 子节点）；用专用 flag，避免与名为 text 的属性 key 冲突
  | { from: 'placeholder'; value: string } // ③ 占位符
  | { from: string; type: 'boolean'; trueValues?: string[]; falseValues?: string[] } // ④ 布尔
  | { from: string; case: 'lower' | 'upper' } // ⑤ 大小写
  | { when: Record<string, unknown>; value: unknown } // ⑥ 条件派生
  | { when: Record<string, unknown>; object: Record<string, PropRule> } // ⑦ 条件嵌套对象（空 when={} 始终通过，实现无条件嵌套包装如 { config: { ... } }）
  | { from: 'bounds'; field: 'width' | 'height' } // ⑧ 布局边界取值
  | { from: 'childText'; childName: string } // ⑨a 递归找 name 含 childName 的 TEXT 子节点，取 characters
  | { from: 'childValue' } // ⑨b 直接 TEXT 子节点取值（siblings 中的 value 文本）

/** registry 里单个组件的映射条目。 */
export interface RegistryEntry {
  /** React 组件名，如 Button / Input.Search。 */
  component: string
  /** import 来源：antd / antd-yq / @/components/...。 */
  import: string
  /** 属性 key 容错映射（归一化后），如 { dander: 'danger' }。 */
  keyAliases?: Record<string, string>
  /** 同义 name 列表（归一化后），让一个 entry 匹配多个 Figma name，如 ['tagcolorful', 'tag/colorful']。 */
  nameAliases?: string[]
  /** props 推导规则（可选）。 */
  props?: Record<string, PropRule>
  /** 必须解析成功的 prop 名（任一为 undefined 则该 entry 不匹配，返回 null）。
   *  用于区分同名容器与真实组件，如 DetailRow 容器取不到 label → 不黑盒。 */
  require?: string[]
  /** 泛型参数名（如 Table 需要泛型 → 输出 <Table<RecordType> ...>，agent 替换为业务类型）。 */
  generic?: string
  /** 允许 FRAME 节点按 name 命中本条目（默认仅 INSTANCE 参与 name 匹配，防止普通容器 FRAME 误命中黑盒）。 */
  matchFrame?: boolean
  /** 可匹配的 Figma componentId 列表（INSTANCE 优先按此匹配，跨文件比 name 稳定）。 */
  componentIds?: string[]
  /** 组件级条件切换（如 Table→ResizableTable）。 */
  alternatives?: Array<{
    when: Record<string, unknown>
    component: string
    import: string
  }>
}

/** registry 全表：归一化 name → entry。 */
export type Registry = Record<string, RegistryEntry>

/** nodeType 参与匹配的类别（黑盒匹配收紧用）。 */
export type NodeTypeHint = 'INSTANCE' | 'FRAME' | 'OTHER'

/** registry 查找上下文：除 name 外可提供 nodeType 与 componentId 以收紧匹配。 */
export interface LookupContext {
  /** Figma 节点类型（INSTANCE / FRAME / 其他）。 */
  nodeType?: NodeTypeHint
  /** 节点的 componentId（INSTANCE 携带）。 */
  componentId?: string
}

/** 页面壳层剔除配置（registry JSON 的 `_layout` 键，与组件映射同级）。 */
export interface LayoutConfig {
  /** 归一化后 name 子串匹配命中即剔除（如 ["Menu","Sidebar","导航"]）。 */
  excludeNames?: string[]
  /** Figma 节点 type 精确匹配命中即剔除（如 ["RECTANGLE"]）。 */
  excludeTypes?: string[]
}

/** 文本组件映射（registry JSON 的 `_text` 键，与组件映射同级）。
 * 配置后，序列化器把所有 TEXT 节点输出为该组件而非 `<span>`。 */
export interface TextComponentConfig {
  /** React 组件名，如 Text。 */
  component: string
  /** import 来源，如 @/components/Text。 */
  import: string
  /** 文本内容写入的 prop 名（默认 value）。 */
  valueProp?: string
}

/** 已解析出的组件信息（黑盒节点用）。 */
export interface ResolvedComponent {
  component: string
  import: string
  props: Record<string, unknown>
  /** 泛型参数名（来自 entry.generic），序列化时输出 <Component<GenericName> ...>。 */
  generic?: string
}

/**
 * 归一化组件名：去空格 + 小写。用于 registry 查表。
 * 真实数据验证：componentId 跨文件不稳定，用 name 归一化做匹配键。
 */
export function normalizeName(name: string): string {
  return String(name ?? '')
    .replace(/\s+/g, '')
    .toLowerCase()
}

/**
 * 归一化属性 key：去 #hash 后缀 + 去空格 + 小写 + 容错映射。
 * 真实数据：Figma 属性 key 形如 'Button Text#293:20'，需归一化后才能匹配规则的 from。
 * @param key 原始属性 key
 * @param aliases 可选容错映射（如 { dander: 'danger' }）
 */
export function normalizePropKey(key: string, aliases?: Record<string, string>): string {
  const normalized = String(key ?? '')
    .replace(/#.*$/, '')
    .replace(/\s+/g, '')
    .replace(/[^a-zA-Z0-9_]/g, '')
    .toLowerCase()
  return aliases?.[normalized] ?? normalized
}

let cached: Registry | null = null
/** name 归一化 → entry 的查找索引（含 nameAliases 反查）。 */
let nameIndex: Map<string, RegistryEntry> | null = null
/** componentId → entry 的查找索引（INSTANCE 优先匹配用）。 */
const componentIdIndex: Map<string, RegistryEntry> | null = null

/** 构建 name 查找索引：主 name + 所有 nameAliases 都指向同一 entry。 */
function buildNameIndex(reg: Registry): Map<string, RegistryEntry> {
  const idx = new Map<string, RegistryEntry>()
  for (const [key, entry] of Object.entries(reg)) {
    if (key.startsWith('_')) continue // 跳过 _comment 等元数据键
    idx.set(normalizeName(key), entry)
    for (const alias of entry.nameAliases ?? []) idx.set(normalizeName(alias), entry)
  }
  return idx
}

/** 构建 componentId 查找索引。 */
function buildComponentIdIndex(reg: Registry): Map<string, RegistryEntry> {
  const idx = new Map<string, RegistryEntry>()
  for (const entry of Object.values(reg)) {
    for (const cid of entry.componentIds ?? []) idx.set(cid, entry)
  }
  return idx
}

/** 惰性取索引（显式 registry 时现建，未显式时用缓存）。 */
function indexes(registry?: Registry): {
  byName: Map<string, RegistryEntry>
  byComponentId: Map<string, RegistryEntry>
} {
  const reg = registry ?? cached ?? loadRegistry()
  const byName = registry ? buildNameIndex(registry) : (nameIndex ?? buildNameIndex(reg))
  const byComponentId = registry
    ? buildComponentIdIndex(registry)
    : (componentIdIndex ?? buildComponentIdIndex(reg))
  return { byName, byComponentId }
}

/**
 * 加载项目根目录的 figma2codeMap.json。文件缺失返回空对象。
 * 缓存首次结果；测试可通过重置 YQ_PROJECT_ROOT 触发重载。
 */
export function loadRegistry(): Registry {
  const root = process.env.YQ_PROJECT_ROOT ?? process.cwd()
  const filePath = join(root, 'figma2codeMap.json')
  if (!existsSync(filePath)) {
    cached = {}
    nameIndex = new Map()
    return cached
  }
  const content = readFileSync(filePath, 'utf8')
  cached = JSON.parse(content) as Registry
  nameIndex = buildNameIndex(cached)
  return cached
}

/** 按归一化 name 查表（含 nameAliases）。需先调 loadRegistry。 */
export function lookupComponent(name: string): RegistryEntry | undefined {
  return (nameIndex ?? buildNameIndex(cached ?? loadRegistry())).get(normalizeName(name))
}

/**
 * 读取 registry JSON 中的 `_layout` 壳层剔除配置（与组件映射同级键）。
 * `_layout` 不参与 name 匹配（buildNameIndex 跳过 `_` 前缀键）；缺失返回空对象。
 */
export function loadLayoutConfig(): LayoutConfig {
  const reg = cached ?? loadRegistry()
  const layout = (reg as unknown as Record<string, unknown>)._layout
  if (layout && typeof layout === 'object') return layout as LayoutConfig
  return {}
}

/**
 * 读取 registry JSON 中的 `_text` 文本组件配置（与组件映射同级键）。
 * 配置后序列化器把 TEXT 节点输出为该组件（如 `<Text value="..." />`）；缺失返回 undefined。
 */
export function loadTextConfig(): TextComponentConfig | undefined {
  const reg = cached ?? loadRegistry()
  const text = (reg as unknown as Record<string, unknown>)._text
  if (text && typeof text === 'object' && (text as TextComponentConfig).component) {
    return text as TextComponentConfig
  }
  return undefined
}

/** 引擎消费的最小节点结构（与 figmaSimplify 解耦）。 */
export interface RegistryNode {
  name?: string
  type?: string
  characters?: string
  componentProperties?: Record<string, { value: string | boolean; type: string }>
  children?: RegistryNode[]
  text?: string
  layout?: { w?: number; h?: number; width?: number; height?: number }
}

/** 递归找实例内部第一个 TEXT 子节点的 characters（规则②取文本用）。 */
function firstText(node: RegistryNode): string | undefined {
  if (node.text) return node.text
  for (const c of node.children ?? []) {
    const t = firstText(c)
    if (t !== undefined) return t
  }
  return undefined
}

/**
 * 浅层版：仅搜索节点的直接子节点及其直接子节点（深度≤2）。
 * 用于 childText 规则，避免把同名嵌套容器深处的 label 文本误当成本节点 label。
 * @param node 起始节点（不检查自身，只查其子树深度≤2）
 * @param childName 待匹配的子节点名（归一化子串包含）
 */
function findTextByNameShallow(node: RegistryNode, childName: string): string | undefined {
  const target = normalizeName(childName)
  for (const c of node.children ?? []) {
    if (c.type === 'TEXT' && normalizeName(c.name ?? '').includes(target)) return c.characters
    for (const cc of c.children ?? []) {
      if (cc.type === 'TEXT' && normalizeName(cc.name ?? '').includes(target)) return cc.characters
    }
  }
  return undefined
}

/**
 * 构建归一化属性索引：原始 componentProperties → Map<归一化key, value>。
 * 真实数据属性 key 带 #hash 后缀（'Button Text#293:20'），归一化后才能被规则 from 命中。
 * 保留 value 原始类型：BOOLEAN → 真 boolean；VARIANT/TEXT → 字符串。规则通过 toBool 统一判定真值。
 */
function buildPropIndex(
  node: RegistryNode,
  aliases?: Record<string, string>,
): Map<string, unknown> {
  const index = new Map<string, unknown>()
  for (const [k, v] of Object.entries(node.componentProperties ?? {})) {
    const nk = normalizePropKey(k, aliases)
    index.set(nk, v.value)
  }
  return index
}

/**
 * 把任意值归一为布尔真值。BOOLEAN 原生 boolean 直接返回；
 * 字符串 "true"/"True"/"yes"/"on"/"1" → true，"false"/"no"/"off"/"0" → false；其余 → undefined。
 * 让 VARIANT（"True"/"Yes"）与 BOOLEAN（true）在 when 条件 / anyOfTrue / 布尔规则中判定一致。
 */
function toBool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v
  if (typeof v === 'string') {
    const n = v.toLowerCase()
    if (['true', 'yes', 'on', '1'].includes(n)) return true
    if (['false', 'no', 'off', '0'].includes(n)) return false
  }
  return undefined
}

/** 判断规则 ⑥/⑦ 的 when 条件是否满足（用归一化索引查值，类型无关地比较）。 */
function matchWhen(condition: Record<string, unknown>, index: Map<string, unknown>): boolean {
  for (const [k, v] of Object.entries(condition)) {
    if (k === 'anyOfTrue') {
      const keys = v as string[]
      if (!keys.some((kk) => toBool(index.get(normalizePropKey(kk))) === true)) return false
    } else if (typeof v === 'boolean') {
      if (toBool(index.get(normalizePropKey(k))) !== v) return false
    } else if (String(index.get(normalizePropKey(k))) !== String(v)) {
      return false
    }
  }
  return true
}

/** 对单条规则取值（递归处理规则 ⑦ 的 object）。 */
function evalRule(rule: PropRule, node: RegistryNode, index: Map<string, unknown>): unknown {
  // ② 文本（递归找内部 TEXT 子节点）；专用 text flag，不与名为 text 的属性 key 冲突
  if ('text' in rule && rule.text === true) return firstText(node)
  // ③ 占位符
  if ('from' in rule && rule.from === 'placeholder' && 'value' in rule) return rule.value
  // ⑧ 布局边界
  if ('from' in rule && rule.from === 'bounds' && 'field' in rule) {
    return rule.field === 'width'
      ? (node.layout?.w ?? node.layout?.width)
      : (node.layout?.h ?? node.layout?.height)
  }
  // ⑨a childText：在直接子节点及其子节点（深度≤2）内找 name 含 childName 的 TEXT，取 characters。
  // 限深避免误匹配同名嵌套容器（section 容器深处的 label 不该被外层行命中）。
  if ('from' in rule && rule.from === 'childText' && 'childName' in rule) {
    return findTextByNameShallow(node, rule.childName)
  }
  // ⑨b childValue：直接 TEXT 子节点（siblings 中的 value 文本）的 characters
  if ('from' in rule && rule.from === 'childValue') {
    return (node.children ?? []).find((c) => c.type === 'TEXT')?.characters
  }
  // ⑥ 条件派生（⑦ 由 'object' in rule 区分，'value' in rule 已排除 ⑦，无需再取反 'object'）
  if ('when' in rule && 'value' in rule) {
    return matchWhen(rule.when, index) ? rule.value : undefined
  }
  // ⑦ 条件嵌套对象
  if ('when' in rule && 'object' in rule) {
    if (!matchWhen(rule.when, index)) return undefined
    const out: Record<string, unknown> = {}
    for (const [k, r] of Object.entries(rule.object)) {
      const v = evalRule(r, node, index)
      if (v !== undefined) out[k] = v
    }
    return out
  }
  // ①④⑤ 的其余 from 规则（经归一化索引取值，value 保留原生类型）
  if ('from' in rule) {
    const raw = index.get(normalizePropKey(rule.from))
    if (raw === undefined) return 'default' in rule ? rule.default : undefined
    // ④ 布尔
    if ('type' in rule && rule.type === 'boolean') {
      if (typeof raw === 'boolean') return raw
      if (rule.trueValues || rule.falseValues) {
        const t = (rule.trueValues ?? []).map((s) => s.toLowerCase())
        const f = (rule.falseValues ?? []).map((s) => s.toLowerCase())
        const n = String(raw).toLowerCase()
        if (t.includes(n)) return true
        if (f.includes(n)) return false
      }
      return toBool(raw)
    }
    // ① 枚举 map
    if ('map' in rule && rule.map) return rule.map[String(raw)] ?? rule.default
    // ⑤ 大小写
    if ('case' in rule) {
      const s = String(raw)
      return rule.case === 'lower' ? s.toLowerCase() : s.toUpperCase()
    }
    // unless：取到的值等于指定值时不输出，用于省略组件默认值（如 MonacoEditor title.config.label 默认 'SQL 语句'）
    if ('unless' in rule && raw === rule.unless) return undefined
    return raw
  }
  return undefined
}

/**
 * 按 node.name 查 registry，命中则用 8 规则确定性推导 props。
 * 匹配收紧（黑盒误命中防护）：
 * - INSTANCE：优先按 componentId 匹配（ctx.componentId），再按 name；
 * - FRAME：仅当 entry.matchFrame === true 才允许 name 命中（默认 FRAME 不参与匹配）；
 * - 其他类型：不参与匹配。
 * @param node 含 name / componentProperties / children / layout 的节点
 * @param registry 显式传入（测试用）；默认调 loadRegistry
 * @param ctx 节点类型与 componentId 上下文（可选）
 * @returns 命中返回 ResolvedComponent，未命中返回 null
 */
export function resolveComponent(
  node: RegistryNode,
  registry?: Registry,
  ctx?: LookupContext,
): ResolvedComponent | null {
  if (!node.name) return null
  const { byName, byComponentId } = indexes(registry)
  const nodeType = ctx?.nodeType ?? 'INSTANCE' // 未提供上下文时按 INSTANCE 语义（name 匹配），保持向后兼容

  let entry: RegistryEntry | undefined
  if (nodeType === 'INSTANCE') {
    if (ctx?.componentId) entry = byComponentId.get(ctx.componentId)
    if (!entry) entry = byName.get(normalizeName(node.name))
  } else if (nodeType === 'FRAME') {
    const candidate = byName.get(normalizeName(node.name))
    if (candidate?.matchFrame) entry = candidate
  }
  if (!entry) return null

  // 构建归一化属性索引（应用 keyAliases 容错）
  const index = buildPropIndex(node, entry.keyAliases)

  // alternatives 组件级条件切换
  if (entry.alternatives) {
    for (const alt of entry.alternatives) {
      if (matchWhen(alt.when, index)) {
        entry = { ...entry, component: alt.component, import: alt.import }
        break
      }
    }
  }

  const props: Record<string, unknown> = {}
  if (entry.props) {
    for (const [propName, rule] of Object.entries(entry.props)) {
      const v = evalRule(rule, node, index)
      if (v !== undefined && v !== null) props[propName] = v
    }
  }
  // require 检查：必填 prop 未解析成功 → 视为不匹配（区分同名容器与真实组件）
  if (entry.require?.some((req) => props[req] === undefined)) return null
  return {
    component: entry.component,
    import: entry.import,
    props,
    ...(entry.generic ? { generic: entry.generic } : {}),
  }
}
