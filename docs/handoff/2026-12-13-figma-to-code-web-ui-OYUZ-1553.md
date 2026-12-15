# 交接：figma 工具链缺「组件语义 / 布局尺寸模式 / 项目规范 / 跨画板一致性」——web-ui OYUZ-1553 还原问题复盘（2026-12-13）

> 来源：web-ui OYUZ-1553「资产发现」页（Figma `WnVtVYKBnWgar4AhLjF1Xy`，node `1033-56309`）还原。agent 只用了 `figma_inspect` 规格文本 + `figma_export_image` PNG 手写代码，**完全没走 `figma_to_code`**；用户验收时提出下列 10 个问题。
> 行号基于 `main` @ `83a6b03`（easywork-mcp 0.3.1）。web-ui 侧映射表为 `web-ui/figma2codeMap.json`（`_layout` / `_text` + 组件条目，按归一化 name 或 `componentIds` 匹配）。
> 状态：**未开始**。本文档只记录现象、根因、改动方案与验收标准，不含实现。

## 总览

| #   | 现象（用户反馈）                                                     | 根因归类                         | 涉及 easywork 位置                                                                      | 优先级 |
| --- | -------------------------------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------- | ------ |
| 1   | 表格操作列没用 antd-yq `TableActionColumn`，手写 Link + Dropdown     | spec 只有视觉，无组件语义        | `figmaSpec.ts` `containerLine`；`loadFigmaNodeTree` 丢弃 `components` 映射              | P0     |
| 2   | 抽屉表单 label 对齐 / 必填星号位置错；一度用了 antd Form             | 无表单行复合模式映射；无项目规范 | `figmaRegistry.ts` 仅单节点匹配；figma 工具不读项目 AGENTS.md                           | P0     |
| 3   | 表单控件没横向撑满                                                   | 不输出 auto-layout 尺寸模式      | `figmaSpec.ts` `containerLine`；`figmaSimplify.ts` `extractFlex`                        | P0     |
| 4   | 目录树操作链接与设计稿不一致（设计稿自相矛盾）                       | 无跨画板 / 重复结构一致性检查    | `figmaRepeatDetect.ts` 只在单树内找连续重复；`figmaInspect` 无诊断输出                  | P1     |
| 5   | Alert 缺边框                                                         | 映射组件无「主题默认样式」基线   | `RegistryEntry` 无 baseline 字段；黑盒化后丢样式                                        | P1     |
| 6   | Drawer 宽度需用户追问才确认                                          | 摘要不列容器尺寸                 | `summarizeSpecLines` 只统计颜色 / 字号                                                  | P2     |
| 7   | 「上级目录」值用了 `—` 而非 `-`；值比 label 高约 5px                 | 文本截断/转写不保真；无行内对齐  | `textLine` 不输出 lineHeight / 父级 counterAxisAlignItems                               | P2     |
| 8   | 树展开图标用错（PlusSquare/MinusSquare）                             | `Table / Collapse` 实例未映射    | `figma2codeMap.json` 无条目；未命中 INSTANCE 静默落成 div                               | P1     |
| 9   | 目录树手写，未用 antd `Tree`                                         | 无层级结构识别                   | `figmaRepeatDetect.ts` 无缩进层级 / 折叠开关识别                                        | P1     |
| 10  | 流程根因：agent 完全绕过 `figma_to_code`，组件映射与规范都没进入代码 | 映射路径非默认、未命中不显式     | `domains/figma.ts` 工具 description；`figmaJsxSerializer.ts:160` 未命中 INSTANCE 不报告 | P0     |

---

## 1. 表格操作列未使用 `TableActionColumn`

- **现象**：设计稿「操作」列为 `Link` +「更多▾」Dropdown（Dropdown/Menu 画板 `1421:121573`、`1421:121707`），agent 手写 `Typography.Link` + `Dropdown`，而项目约定用 antd-yq `TableActionColumn`（web-ui 已有映射条目 `figma2codeMap.json` 的 `tableactioncolumn`）。
- **根因**：
  1. `figma_inspect` 的规格行（`apps/mcp/src/cli/utils/figmaSpec.ts:71 containerLine`）只有 `type/name/坐标/颜色/间距`，INSTANCE 不输出**主组件名 / componentSet 名 / variant 属性**，agent 无法把视觉块对上项目组件。
  2. `loadFigmaNodeTree`（`apps/mcp/src/cli/scripts/figmaToCode.ts:54`）只返回 `nodes[id].document`，同一响应里的 `components` / `componentSets`（componentId → `{ key, name, componentSetId }`）被丢弃，导致实例改名后（如图层名是「操作栏」「Frame 123」）就再也匹配不到 registry。
  3. 映射表按 **name** 命中（`figmaRegistry.ts:365 resolveComponent`）；设计稿里操作列不是一个叫 `TableActionColumn` 的实例，而是「Link 实例 + Dropdown 实例」的组合，单节点匹配无法识别这个模式。
  4. 附带 bug：`figmaRegistry.ts:122` `componentIdIndex` 声明为 `const ... = null` 且从未赋值，`indexes()` 每次都重建 componentId 索引（功能正确但缓存失效，顺手修）。
- **改动**：
  1. `loadFigmaNodeTree` 返回值增加 `components` / `componentSets`，缓存文件里本就有，无需额外请求。
  2. `containerLine` 对 INSTANCE 追加 `⟨主组件 name / componentSet name⟩ {variant=值,...}`，例如：
     `INSTANCE "更多" (1180,220 52x22) ⟨Dropdown / Default⟩ {Type=Link, Size=Small}`。
  3. `simplifyTree`（`figmaSimplify.ts:193`）匹配时把 componentSet name 作为 name 的备选匹配键（先 componentId → componentSet name → 图层 name）。
  4. registry 新增**模式条目**（`RegistryEntry.pattern`，与 `matchFrame` 同级）：声明「同一表格单元内 ≥1 个 `Link` 实例 + 可选 `Dropdown`/`更多` 文本」→ 输出 `TableActionColumn`，`props` 从 Link 文本生成 `actions` 占位。web-ui 侧 `tableactioncolumn` 条目补 `nameAliases: ["操作", "操作栏", "action"]` 与 `pattern`。
- **验收**：对 `1033-56309` 跑 `figma_inspect`，规格文本中能 grep 到操作列 Link / Dropdown 实例的主组件名与 variant；`figma_to_code` 输出中该列为 `<TableActionColumn ... />`，import 来自 `antd-yq`。

## 2. 抽屉表单 label 对齐 / 必填星号位置错误；使用了 antd Form

- **现象**：agent 用 `label 文本 + 红色 *` 手拼，必填星号位置不对、必填与非必填行的 label 不对齐；初版还用了 antd `Form`，违反 web-ui AGENTS.md「表单禁止使用 antd/Form，必须用 formik」。项目正确做法：`@/components/FormLayoutV2` 的 `FormRow`（星号用 `::before` 渲染，非必填行渲染隐藏占位星号 `new__formLayout__label-required-hidden` 保证 label 左对齐）+ antd-yq `FormItem` 展示校验错误。
- **根因**：
  1. Figma 里表单行是复合结构（TEXT「*」红色 + TEXT「label」+ TEXT「:」+ 控件实例），registry 只能单节点匹配，没有「复合行 → 组件」的能力；`detailrow` 条目（`require: ["label"]` + `childText`）是唯一接近的先例，但只覆盖只读详情行。
  2. figma 工具完全不感知项目规范（formik、antd-yq 优先、样式写 inline），生成或手写都没有护栏。
- **改动**：
  1. web-ui `figma2codeMap.json` 新增 `formrow` 条目（`matchFrame: true` + `pattern`）：子节点含红色 `*` TEXT（`#ff4d4f`/`#f53f3f` 类）+ label TEXT + 控件实例 → 输出 `<FormRow label=... required>` 包 `<FormItem>` 包控件；`required` 由是否存在红星推导；`import` 指向 `@/components/FormLayoutV2` 与 `antd-yq`。需要在 `figmaRegistry.ts` 的 `PropRule` 增加 `{ from: 'hasChildText', match: '*', color?: string }` 一类布尔规则。
  2. registry 增加顶层 `_conventions` 键（与 `_layout` / `_text` 同级，类比 `loadLayoutConfig` 实现 `loadConventions()`），内容如 `{ "forbidImports": [{ "from": "antd", "names": ["Form"] }], "preferImport": { "antd-yq": ["Button","Tag","FormItem","Card","InputSearch","TableActionColumn"] }, "style": "inline", "form": "formik", "notes": ["..."] }`。
  3. `figma_to_code` 在 meta 中输出 `conventions`（原样回显 + 违规列表）；新增纯函数 `checkConventions(imports, conventions)`：生成的 import 命中 `forbidImports` 时写入 `meta.violations`。也可提供可选入参 `checkFile`，对 agent 手写后的 `.tsx` 做同一检查（lint-like 后置检查）。
  4. 若不想维护两份规范，可让 `loadConventions` 读不到 `_conventions` 时回落读取项目根 `AGENTS.md` 中「禁止」「必须」开头的行原样放进 `meta.projectRules`（只回显，不解析）。
- **验收**：对任务抽屉画板跑 `figma_to_code`，表单区输出 `FormRow` + `FormItem`；meta 含 `conventions`；对一个手动 `import { Form } from 'antd'` 的 tsx 执行检查能报出违规。

## 3. 表单控件未横向撑满

- **现象**：Select / Input 宽度为自动宽度，没有撑满表单行。原因是 antd-yq `FormItem` 外层是 `display: inline-block`（web-ui `antd-yq/components/FormItem/FormItem.tsx:17`），Select 默认 auto 宽。
- **根因**：`figma_inspect` 只给固定像素宽度（如 `480x32`），不输出 Figma auto-layout 的尺寸模式 `layoutSizingHorizontal` / `layoutSizingVertical`（`FILL` / `HUG` / `FIXED`）及 `layoutGrow`、`layoutAlign: STRETCH`；agent 看到固定宽度后要么写死像素、要么不写。`figmaSimplify.ts:74 extractFlex` 同样没有这几个字段。
- **改动**：
  1. `containerLine` / `textLine` 追加尺寸模式标记：`w:FILL h:HUG`（FIXED 可省略以控制行宽）。
  2. `SimplifiedNode` 增加 `sizing?: { h?: 'FILL'|'HUG'|'FIXED'; v?: ... }`；序列化器（`figmaJsxSerializer.ts serialize`）对 FILL 输出 `style={{ width: '100%' }}`（垂直 FILL 在纵向 Flex 中输出 `flex: 1`）；对黑盒组件同样把 `style.width` 注入 props。
  3. registry 条目可声明 `wrapperFill: true`（FormItem 用），当子控件为 FILL 时给包裹组件同时加 `style={{ width: '100%' }}`。
- **验收**：任务抽屉规格文本中表单控件行出现 `w:FILL`；`figma_to_code` 输出的 `FormItem` 与其内 `Select` 均带 `width: '100%'`。

## 4. 目录树操作链接跨画板不一致（设计稿自相矛盾）

- **现象**：画板 `1401:105847` 上半部分有规则的叶子目录显示「添加规则」（无「新增下级目录」），下半部分（交易信息 / 安全凭据 / 内部业务信息 / 公共信息）显示「新增下级目录」且无「添加规则」；空目录「账户信息」没有「添加规则」，但其空态文案却写「点击添加扫描规则」；空目录标注「2 条规则」「1 条规则」；空态文案「添加扫描规则」与按钮文字「添加规则」不一致。画板 `1401:61678`、`1401:100119` 与上半部分一致。agent 没发现矛盾，按单画板照抄，用户追问后才定位。
- **根因**：`figmaRepeatDetect.ts:59 detectRepeatGroups` 只检测**同一父节点下连续**结构相同的子节点，且只在 `figma_to_code` 单画板路径用；`figma_inspect` 不做任何诊断，也不跨画板比较。已有 handoff（`2026-12-14-figma-inspect-and-export-image.md`）只把笔误排查交给人工 grep。
- **改动**：新增纯函数 `detectInconsistencies(frames: RawNode[])`（建议 `utils/figmaConsistency.ts`），`figmaInspect` 在多画板时调用，结果写入返回值 `diagnostics` 并在每个 spec 文件末尾追加「## 疑似设计稿笔误」段：
  1. **重复结构分组**：按 `structSignature`（复用 `figmaRepeatDetect.ts:22` 思路，但不要求连续、跨画板、跨父节点）把行级节点分组。
  2. **组内子集 diff**：对同组节点比较「子 TEXT 集合 / 子 INSTANCE 集合」，按出现频率找出少数派变体（如 9 行有「添加规则」、4 行没有）→ 报 `minority-variant`，列出节点 id、所在画板、差异项。
  3. **同 id 名节点跨画板 diff**：同名行（如「账户信息」）在不同画板中的子集不同 → 报 `cross-frame-diff`。
  4. **计数与子项不符**：TEXT 匹配 `/(\d+)\s*条/` 而该行没有展开子行或同画板空态出现 → 报 `count-mismatch`。
  5. **文案近似但不等**：同画板内编辑距离很小的按钮/提示文本（「添加规则」vs「添加扫描规则」）→ 报 `text-near-duplicate`。
  - 只输出「疑似」，不下结论；每条带 nodeId 方便 `figma_export_image` 截图给设计确认。
- **验收**：对 `1033-56309` 跑 `figma_inspect`，`diagnostics` 至少报出：`1401:105847` 下半部分 4 个目录的操作链接少数派变体；「账户信息」缺「添加规则」；空目录「N 条规则」计数不符；「添加扫描规则」vs「添加规则」。`detectInconsistencies` 有单测（构造 3 个最小画板）。

## 5. Alert 缺边框

- **现象**：设计稿 Alert（`1397:58038`）`bg #e8f3ff`、`bd #91caff/1`、`r4`、`p0/16/0/16`；项目主题下 antd Alert 默认无边框，agent 直接用了组件默认样式。
- **根因**：组件一旦命中映射被黑盒化（`figmaSimplify.ts:228-236`），只保留 props，填充/描边/圆角/内边距全部丢弃；registry 也没有「该组件在项目主题下默认长什么样」的基线，无从判断设计稿是否偏离默认。
- **改动**：
  1. `RegistryEntry` 增加 `themeDefault?: { bg?: string; border?: string | null; radius?: number; padding?: string }`（web-ui 侧按 antd 主题实际渲染值填写，如 alert 的 `border: null`）。
  2. 黑盒化时提取节点自身视觉（复用 `figmaSpec.ts` 的 `solidPaint` / `colorToHex`），与 `themeDefault` diff；有差异时在 resolved props 注入 `style={{ border: '1px solid #91caff', ... }}`，并写入 meta `styleOverrides: [{ nodeId, component, diff }]`。
  3. `figma_inspect` 在命中映射的 INSTANCE 行追加 `≠theme{border}` 标记，手写路径也能看到。
- **验收**：Alert 输出带 `border: '1px solid #91caff'`；meta `styleOverrides` 含 `1397:58038`；未配置 `themeDefault` 的组件行为不变。

## 6. Drawer / Modal 宽度需用户追问

- **现象**：宽度实际正确（任务 640、扫描记录 580、规则 720、模板 720、弹窗 480 / 640），但交付时没有明确列出，用户需要单独确认。
- **根因**：`summarizeSpecLines`（`figmaSpec.ts:148`）只统计行数 / TEXT 数 / 颜色 / 字号，不识别容器。
- **改动**：`FrameSummary` 增加 `containers: { id, name, kind: 'Drawer'|'Modal'|'Popover'|'Dropdown', w, h }[]`：按 name 含 `drawer`/`抽屉`/`modal`/`弹窗`/`dialog`，或「贴画板右缘且高度≈画板高」/「水平居中且有遮罩 sibling」的启发式识别。返回值中以清单形式给出，description 提示「交付前逐项核对容器宽度」。
- **验收**：`1033-56309` 的 summary 中列出上述 6 个容器及宽度，数值与设计稿一致。

## 7. 占位字符与 label/value 垂直对齐

- **现象**：「上级目录」空值设计稿为 `-`，agent 写成 em dash `—`；同一行 value 文本比 label 高约 5px。
- **根因**：
  1. 规格行文本经 `JSON.stringify(...).slice(0, 60)`（`figmaSpec.ts:93`）输出，单字符没问题，但工具与 description 都没强调「文本逐字照抄」，agent 按习惯替换了占位符。
  2. `textLine` 不输出 `lineHeightPx` / `textAlignVertical`，容器行不输出 `counterAxisAlignItems`，agent 无法判断 label/value 是基线对齐还是居中对齐，自行拼装时行高不一致导致错位。
- **改动**：
  1. `textLine` 追加 `lh<lineHeightPx>`，以及非 TOP 时的 `va<textAlignVertical>`；`containerLine` 追加 `align:<counterAxisAlignItems>`（非 MIN 时）。
  2. 对全文只含标点/占位符的 TEXT（`-`、`—`、`/`、`--`、`N/A`）在行尾加 `⟨占位符 U+002D⟩` 码点标记，避免肉眼混淆。
  3. `figma_to_code` 序列化 TEXT 时同时输出 `lineHeight`，同一水平 Flex 内的 TEXT 继承父 `align`。
- **验收**：规格文本里「上级目录」值行可见 `U+002D` 与 `lh22`；对应 Flex 行带 `align`；生成代码中 label/value 同行高。

## 8. 树展开图标错误

- **现象**：agent 用了 `@ant-design/icons` 的 `PlusSquareOutlined` / `MinusSquareOutlined`；设计稿是实例 `Table / Collapse`（16×16 方框、10px 横线），即 antd Table 默认 `expandIcon` 样式。antd-yq `Icon` 中的 Collapse/unfold 是箭头，不对应。
- **根因**：`figma2codeMap.json` 无 `table/collapse` 条目；未命中的 INSTANCE 在 `figmaJsxSerializer.ts:160` default 分支被当作普通容器输出 `div`（或因无子节点进 unresolved，reason 只写「散装无法转换」），实例名信息丢失。
- **改动**：
  1. web-ui `figma2codeMap.json` 新增 `"table/collapse"` 条目，指向说明性映射：在 Table 场景下对应 antd 默认 `expandIcon`（不显式传），在 Tree 场景下对应 `switcherIcon` 复用 antd Table 展开图标样式（`ant-table-row-expand-icon` 类名）。为此 `RegistryEntry` 需要允许 `component: null` + `hint: string`（不生成 JSX，只在 meta 中给出用法提示）。
  2. 序列化器对未命中的 INSTANCE 一律写入 unresolved，`reason: '未映射的组件实例'` 并带主组件名（依赖第 1 条的 `components` 映射）。
- **验收**：`figma_to_code` 不再为 `Table / Collapse` 输出空 div；meta 中能看到该实例的映射提示；未映射实例全部列在 unresolved 中且带主组件名。

## 9. 目录树手写而未用 antd `Tree`

- **现象**：设计稿图层「操作栏」由多行「Table cell text」组成，行内嵌 `Table / Collapse`，按缩进表达层级；agent 用 div 手写了树，未用 antd `Tree`（`blockNode` + `titleRender` + `switcherIcon` + 节点级 style）。
- **根因**：没有任何结构识别：`detectRepeatGroups` 只认「连续同构」，不认「同构但 x 偏移递增 + 含折叠开关」的层级结构。
- **改动**：新增 `detectHierarchies(node)`（可放 `figmaRepeatDetect.ts`）：在同一父节点下找结构近似的行，若行首含折叠类实例（名称含 `collapse`/`expand`/`arrow`）或 TEXT 的相对 x 呈 16/24px 阶梯缩进，则判为树；输出 `{ parentId, rows: [{ nodeId, level, title, hasToggle, expanded }] }`，写入 meta `hierarchies`，并在 `figma_inspect` 返回中给出 `patterns: [{ kind: 'tree', nodeId, suggest: 'antd Tree (blockNode, titleRender, switcherIcon)' }]`。registry 可配 `_patterns.tree` 指定项目偏好组件。
- **验收**：`1033-56309` 的目录树区域被识别为 tree，levels 正确（至少 3 层）；meta 给出 `Tree` 建议与行内操作链接集合。

## 10. 流程根因：agent 绕过了 `figma_to_code`

- **现象**：本次还原全程没调用 `figma_to_code`，组件映射表（已有 `tableactioncolumn`、`alert` 等条目）完全没生效，项目规范也无任何检查点。
- **根因**：
  1. `figma_inspect` 已能独立完成还原所需信息，description（`apps/mcp/src/domains/figma.ts`）把它定位为「核对样式数值」，但没有说明「组件选择应以 figma_to_code 的映射结果为准」；agent 选择了更直观的「看图 + 规格」路径。
  2. 即使走 `figma_to_code`，未命中映射的 INSTANCE 也是静默降级，没有「必须处理」的清单。
- **改动**：
  1. `figma_inspect` 返回值增加 `componentUsage`：按主组件名统计 INSTANCE，区分 `mapped`（附映射目标组件与 import）与 `unmapped`，即使不走 `figma_to_code` 也能看到「这里应该用 TableActionColumn / FormRow / Alert」。
  2. `figma_to_code` 返回值增加 `checklist`（必答项）：未映射实例、`styleOverrides`、容器宽度（第 6 条）、`diagnostics`（第 4 条）、`conventions.violations`（第 2 条）；description 写明「checklist 中每一项都需在实现中处理或说明」。
  3. 两个工具的 description 调整为相邻组合提示：「组件选型以 figma_to_code 的映射结果 / figma_inspect 的 componentUsage 为准；视觉数值以 figma_inspect 为准」。遵守 AGENTS.md 约定，不写流程步骤术语。
- **验收**：对 `1033-56309` 只调用 `figma_inspect`，返回中即可看到 `componentUsage.mapped` 含 `TableActionColumn`、`Alert`，`unmapped` 含 `Table / Collapse`（第 8 条映射补上前）；`figma_to_code` 返回含 `checklist`。

---

## 优先级与改动清单

### P0（直接导致组件/规范错误，先做）

1. **组件语义进 spec**：`loadFigmaNodeTree` 保留 `components` / `componentSets`；`containerLine` 输出主组件名 + variant；`figma_inspect` 返回 `componentUsage`（mapped / unmapped）。（#1、#10）
2. **尺寸模式**：spec 与 `SimplifiedNode` 输出 `layoutSizingHorizontal/Vertical`，FILL → `width: '100%'`，支持 `wrapperFill`。（#3）
3. **项目规范注入与检查**：registry `_conventions` + `loadConventions()` + `checkConventions()`，meta 回显规范与违规。（#2、#10）
4. **复合模式映射**：`RegistryEntry.pattern` + 新 PropRule，支持 FormRow、TableActionColumn 这类多节点组合。（#1、#2）
5. **未命中实例显式化 + checklist**：序列化器把未映射 INSTANCE 写入 unresolved 并带主组件名；`figma_to_code` 返回 `checklist`。（#8、#10）

### P1（设计稿质量与结构识别）

6. **跨画板一致性诊断** `detectInconsistencies`，输出「疑似设计稿笔误」。（#4）
7. **主题默认样式基线** `themeDefault` + `styleOverrides`。（#5）
8. **层级结构识别** `detectHierarchies` → Tree 建议；`table/collapse` 映射与 `component: null + hint` 能力。（#8、#9）

### P2（体验与核对）

9. 摘要列容器（Drawer/Modal）宽度清单。（#6）
10. TEXT 行高 / 垂直对齐 / 占位符码点标记。（#7）
11. 顺手修 `figmaRegistry.ts:122` `componentIdIndex` 缓存从未赋值。

## web-ui 侧需同步的映射改动（供对接参考，不在 easywork 仓库）

- `figma2codeMap.json`：`tableactioncolumn` 补 `nameAliases` / `pattern`；新增 `formrow`（`@/components/FormLayoutV2` `FormRow` + antd-yq `FormItem`）、`table/collapse`（hint）、`alert.themeDefault`、`_conventions`、`_patterns.tree`。
- 映射表扩展字段需与 `.claude/skills/components/antd-yq.md` 保持一致（web-ui AGENTS.md 要求）。

## 总体验收

1. 以 `WnVtVYKBnWgar4AhLjF1Xy` / `1033-56309` 为回归用例，上述各条验收逐项通过。
2. 新增纯函数（`detectInconsistencies`、`detectHierarchies`、`checkConventions`、尺寸模式/主题 diff 提取）均有单测；`pnpm --filter easywork-mcp verify` 通过。
3. registry 新字段全部可选，旧 `figma2codeMap.json` 不改也能正常运行（向后兼容测试）。
4. 发版 bump `apps/mcp` 版本，README figma 段落同步新返回字段说明。
