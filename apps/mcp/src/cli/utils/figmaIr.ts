/**
 * Figma IR（中间表示）类型定义。
 *
 * 设计原则：IR 只包含从 Figma 元数据**确定性提取的事实**（是什么），
 * 不包含任何「该用什么组件」的语义判断——组件选型由 LLM 语义层
 * 结合组件库清单与项目规范完成，产出 SemanticTree（见 figmaSemantic.ts）。
 *
 * 层次：Figma 原始树 →(figmaIrExtract)→ IrNode 树 →(LLM)→ SemanticNode 树 →(figmaIrRender)→ TSX。
 */

/** 尺寸模式（Figma auto-layout sizing）。 */
export type SizingMode = 'FILL' | 'HUG' | 'FIXED'

/** 重复结构组（同一父节点下连续同构子节点）。 */
export interface IrRepeatGroup {
  /** 连续重复子节点起始下标。 */
  startIndex: number
  /** 重复次数（≥2）。 */
  count: number
}

/** 层级信号（缩进阶梯 + 折叠开关暗示的树形结构，只报事实不判定组件）。 */
export interface IrIndentTree {
  /** 行节点 id → 相对层级（0 起）。 */
  levels: Record<string, number>
  /** 行节点 id → 是否含折叠开关类子实例（name 含 collapse/expand/arrow/chevron 等）。 */
  hasToggle: Record<string, boolean>
}

/** 组件事实：INSTANCE 节点的组件身份信息。 */
export interface IrComponentFact {
  /** Figma componentId。 */
  componentId: string
  /** 主组件名（来自 components 映射，如 "State=默认, Position=Top"）。 */
  mainComponentName?: string
  /** 所属组件集名（来自 componentSets 映射，如 "NavigationBar"）。 */
  componentSetName?: string
}

/** IR 节点：从原始 Figma 节点确定性提取的事实集合。 */
export interface IrNode {
  id: string
  name: string
  type: string
  visible?: boolean
  /** 相对根节点的几何边界（x/y 相对画板原点，取整）。 */
  box?: { x: number; y: number; w: number; h: number }
  /** auto-layout 尺寸模式（缺省视为 FIXED）。 */
  sizing?: { h?: SizingMode; v?: SizingMode }
  /** auto-layout 布局事实。 */
  flex?: {
    direction: 'vertical' | 'horizontal'
    gap?: number
    justify?: string
    align?: string
    padding?: [number, number, number, number]
  }
  /** 视觉样式事实。 */
  style?: {
    bg?: string
    border?: string
    radius?: number
  }
  /** TEXT 节点保真事实。 */
  text?: {
    characters: string
    fontSize?: number
    fontWeight?: number
    lineHeightPx?: number
    textAlignVertical?: string
    /** 全文仅含占位/标点时的码点标注（如 "U+002D"），避免 — 与 - 肉眼混淆。 */
    codepointHint?: string
  }
  /** INSTANCE 组件事实。 */
  component?: IrComponentFact
  /** Figma variant 属性（componentProperties 中 VARIANT/TEXT 类型的归一化键值）。 */
  variantProps?: Record<string, string | boolean>
  /** 同一父节点下的重复结构信号（本节点为重复组第一个元素时标注，含自身长度）。 */
  repeatGroup?: IrRepeatGroup
  /** 层级树信号（命中时挂在识别出的容器节点上）。 */
  indentTree?: IrIndentTree
  children?: IrNode[]
}

/** IR 根：画板级产物（落盘 `.yunqudev/figma/<fileKey>/ir-<nodeId>.json`）。 */
export interface IrFrame {
  /** 画板 nodeId（冒号格式）。 */
  frameId: string
  frameName: string
  /** IR 树根。 */
  root: IrNode
}

/** componentId → { name, componentSetId } 映射（来自 Figma 响应 components 字段）。 */
export type FigmaComponentsMap = Record<
  string,
  { key: string; name: string; componentSetId?: string }
>

/** componentSetId → { key, name } 映射（来自 Figma 响应 componentSets 字段）。 */
export type FigmaComponentSetsMap = Record<string, { key: string; name: string }>
