# 交接：Figma 设计稿还原能力补强——新增 figma_inspect / figma_export_image，改进 figma_to_code（2026-12-14）

> 新任务。来源：web-ui OYUZ-1542「数据治理概览」按设计稿还原时，`figma_to_code` 产出不足以还原页面，实际是靠直调 Figma REST API 补齐的。本文档把这套做法沉淀为 easywork-mcp 的原子工具。
> 行号基于 `main` @ `4c3a0de`。状态：**未开始**。

## 一、背景：figma_to_code 在真实设计稿上的三个缺口

用例：`https://www.figma.com/design/WnVtVYKBnWgar4AhLjF1Xy/...?node-id=1033-56308`

| #   | 缺口                         | 表现                                                                                                                                    | 根因                                                                                                                                                                                                    |
| --- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 名称误命中黑盒，整块内容丢失 | 整个「数据源治理列表」（搜索框、表头 9 列、10 行数据、分页）被输出成一个空的 `<Card />`                                                 | `figmaSimplify.ts:166-187` 按 **name 归一化**匹配 registry，FRAME 也参与匹配，命中即裁掉 children；设计稿里列表外层 FRAME 恰好叫 `card`，web-ui 的 `figma2codeMap.json:43` 把 `card` 映射为 antd `Card` |
| 2   | 不识别画布/多画板            | node-id 实为 CANVAS（3 个设计画板 + 5 张旧版参考截图 RECTANGLE），工具把 3 个画板串成一个组件输出，调用方不知道每个画板对应哪种页面状态 | 入口默认传入节点就是「一个页面」，无画板清单概念                                                                                                                                                        |
| 3   | 缺视觉信息                   | 无截图、无颜色/描边/内边距等数值；设计稿笔误（如表头「权限」应为「操作」、「高敏感字段…」应为「敏感字段…」）从骨架代码里完全看不出来    | 工具只产 JSX 骨架，meta 只有 unresolved 列表                                                                                                                                                            |

## 二、实际补救做法（待内化的方案原型）

用 `~/.easywork/user-token.json` 的 `figma.accessToken` 直调 Figma REST API，四步：

1. **拉节点树、列顶层画板**：`GET /v1/files/:key/nodes?ids=:nodeId`，列直接子节点 `id / name / type / absoluteBoundingBox`，据此区分设计画板（FRAME 1440 宽）与参考截图（RECTANGLE）。
2. **导出画板 PNG**：`GET /v1/images/:key?ids=a,b,c&format=png&scale=1` 取到 S3 临时链接后逐个下载到本地，agent 直接读图看整体布局与各画板状态（正常 / 无权限空态 / 不同角色口径）。
3. **逐行输出视觉规格**：递归遍历画板，每节点一行，坐标相对画板，例如：

   ```
     FRAME "Div" (220,152 283x84)  bd#f0f0f0/1 r4 gap4 p12/12/12/12
      T "已纳管数据源" (232,164 72x16) 12 400 PingFang SC #000000/0.90
      T "11" (232,184 20x20) 16 500 SF Mono #000000
   ```

   字段：类型、名称、相对坐标与宽高、填充 `bg`/描边 `bd`（含 opacity，格式 `#rrggbb/0.xx` + 描边宽度）、圆角 `r`、`gap`、内边距 `p上/右/下/左`；TEXT 额外输出字符、字号、字重、字体、颜色。规则：`visible=false` 跳过；VECTOR / BOOLEAN_OPERATION 不展开；跳过壳层区域（左侧导航 x<190、顶栏 y<70）只看内容区。

4. **按需 grep 规格文本**：表头文字、列宽、进度条尺寸（103×4 / `#d9d9d9` 底 / `#2069f1` 进度）、分页结构、表头底色等，再映射到项目组件。

参考实现（当时的一次性脚本，供移植）：

```js
// 用法：node dump.js <frameId>   （node.json = /v1/files/:key/nodes 的响应）
const j = require('./node.json')
const root = Object.values(j.nodes)[0].document
const find = (n, id) => {
  if (n.id === id) return n
  for (const c of n.children || []) {
    const r = find(c, id)
    if (r) return r
  }
}
const f = find(root, process.argv[2])
const ox = f.absoluteBoundingBox.x,
  oy = f.absoluteBoundingBox.y
const col = (c, o = 1) =>
  c
    ? `#${[c.r, c.g, c.b]
        .map((v) =>
          Math.round(v * 255)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')}${c.a * o < 1 ? '/' + (c.a * o).toFixed(2) : ''}`
    : ''
const walk = (n, d) => {
  const b = n.absoluteBoundingBox || {}
  if (n.visible === false) return
  const inArea = !(b.y - oy < 70 || b.x - ox < 190)
  const fill = (n.fills || []).find((x) => x.type === 'SOLID' && x.visible !== false)
  const stroke = (n.strokes || []).find((x) => x.type === 'SOLID' && x.visible !== false)
  const pos = `(${Math.round(b.x - ox)},${Math.round(b.y - oy)} ${Math.round(b.width)}x${Math.round(b.height)})`
  if (inArea) {
    if (n.type === 'TEXT') {
      const s = n.style || {}
      console.log(
        ' '.repeat(d) + 'T',
        JSON.stringify(n.characters).slice(0, 60),
        pos,
        s.fontSize,
        s.fontWeight,
        s.fontFamily,
        col(fill && fill.color, fill?.opacity ?? 1),
      )
    } else
      console.log(
        ' '.repeat(d) + n.type,
        JSON.stringify(n.name).slice(0, 40),
        pos,
        fill ? 'bg' + col(fill.color, fill.opacity ?? 1) : '',
        stroke ? 'bd' + col(stroke.color, stroke.opacity ?? 1) + '/' + n.strokeWeight : '',
        n.cornerRadius ? 'r' + n.cornerRadius : '',
        n.itemSpacing != null ? 'gap' + n.itemSpacing : '',
        n.paddingLeft != null
          ? `p${n.paddingTop}/${n.paddingRight}/${n.paddingBottom}/${n.paddingLeft}`
          : '',
      )
  }
  if (n.type === 'VECTOR' || n.type === 'BOOLEAN_OPERATION') return
  for (const c of n.children || []) walk(c, d + 1)
}
walk(f, 0)
```

效果：一个 1440×842 的画板输出约 500 行文本，足够精确还原布局、颜色、字号，并能发现设计稿笔误。

## 三、内化方案

遵循 AGENTS.md「原子工具」约定：每个工具独立可用、显式传参、description 只写能力 + 相邻工具组合提示，不写流程状态机术语。

### 3.1 新增 `figma_inspect`（对应步骤 1、3）

- **入参**：`url`（含 fileKey + node-id）；可选 `frameIds?: string[]`（只输出指定画板）、`skipRegion?: { left?: number; top?: number }`（默认不跳过，调用方按需传 190/70）、`maxDepth?: number`、`textOnly?: boolean`（只输出 TEXT 行，适合快速抓文案）。
- **出参**：
  - `frames`：传入节点的直接子节点清单 `{ id, name, type, x, y, w, h }`（若传入的本身就是 FRAME，则清单只含自身）；
  - `specFiles`：每个画板一份规格文本落盘路径（建议项目根 `.yunqudev/figma/<fileKey>/<frameId>.spec.txt`，与现有 `.yunqudev/reviews/` 同级，记得加 gitignore 说明）；
  - `summary`：各画板行数、TEXT 数、去重后的颜色/字号列表（方便快速建立设计 token 印象）。
- **实现**：
  - 节点树获取复用 `figmaToCode.ts:94 loadFigmaNodeTree`；
  - 颜色换算复用 `figmaSimplify.ts:50 rgbaToHex`，补 alpha × opacity 合成；
  - 行格式即上文参考实现，抽成纯函数 `formatSpecLines(node, origin, opts)` 便于单测；
  - 大文件：节点树可能数十 MB（本例 80 MB），注意只对目标画板递归，避免全量序列化。
- **description 草案**：「读取 Figma 设计稿节点的视觉规格：列出画板清单，并把每个画板逐节点输出为文本（相对坐标、尺寸、填充/描边色、圆角、间距、内边距、文字字号/字重/颜色）。适合在 figma_to_code 生成骨架后核对样式数值，或排查设计稿笔误；配合 figma_export_image 看整体效果。」

### 3.2 新增 `figma_export_image`（对应步骤 2）

- **入参**：`url` 或 `fileKey`；`nodeIds: string[]`（可直接用 figma_inspect 返回的 frames[].id）；可选 `scale`（默认 1，最大 4）、`format`（`png` | `jpg`，默认 png）。
- **出参**：`images: { nodeId, file }[]`，`file` 为本地绝对路径（同目录 `.yunqudev/figma/<fileKey>/<nodeId>.png`）。
- **实现**：`GET /v1/images/:key`（`ids` 逗号分隔批量）→ 逐个下载 S3 链接落盘；`images[id] === null` 时在结果里标注失败原因（节点不可渲染/无权限）而非整体失败。
- **description 草案**：「把 Figma 节点（通常是画板）渲染成图片下载到本地，返回文件路径，供宿主直接查看整体布局与页面状态。nodeIds 可取自 figma_inspect 的画板清单。」

### 3.3 改进 `figma_to_code`

1. **黑盒匹配收紧（修缺口 1，优先级最高）**：
   - 优先按 `componentId` / `mainComponent` 匹配 registry；仅 INSTANCE 走组件匹配。
   - FRAME 按名称匹配改为**显式白名单**：registry 条目增加 `matchFrame: true` 才允许 FRAME 命中（保留 DetailRow 这类「容器即组件」场景），默认 FRAME 不参与匹配。
   - 黑盒化时在 meta 中保留 `childrenSummary`（内部 TEXT 字符、子 INSTANCE 名称及数量、子树节点总数），让调用方能判断「是否黑盒掉了大块内容」；子树节点数超过阈值（如 50）时在 meta 里给 warning。
2. **画布/多画板感知（修缺口 2）**：传入节点是 CANVAS / SECTION，或其直接子节点包含多个 FRAME 时：
   - 默认按画板拆分，每个画板生成独立 `.tsx` + meta，并在返回值里附 `frames` 清单；
   - 非 FRAME 的顶层子节点（如参考截图 RECTANGLE）跳过并在 meta 里列出。
3. **description 增加组合提示**：「样式数值请用 figma_inspect 核对，整体效果用 figma_export_image 查看。」

### 3.4 顺带问题（可并入本任务）

- `loadFigmaNodeTree` 的缓存仍依赖 `resolveWorkflowRoot()` 下的任务目录（`.yunqudev/workflow/<tbId>/.meta/figma/`），AGENTS.md 已声明该机制废弃。本次实测每次都走「未定位到任务目录，跳过缓存回写」，80 MB 节点树每次重拉。建议改为按 `fileKey + nodeId` 缓存到 `.yunqudev/figma/<fileKey>/`，三个 figma 工具共用。

## 四、验收

以 `WnVtVYKBnWgar4AhLjF1Xy` / `1033-56308` 为回归用例（需有该文件访问权限的 Figma 账号）：

1. `figma_inspect` 返回 8 个顶层节点，其中 3 个 FRAME：`1271:193444`、`1364:65386`、`1376:90034`（均 1440 宽），5 个 RECTANGLE 参考截图；`1271:193444` 的规格文本中能 grep 到 9 个表头 TEXT（`数据源`…`权限`）与 `*Pagination*`。
2. `figma_export_image` 对上述 3 个 FRAME 输出 3 张 PNG，可正常打开。
3. `figma_to_code` 对该链接按画板拆成 3 份输出；在 web-ui 的 `figma2codeMap.json` 不改动的前提下，`1271:193444` 的列表区域不再被收成空 `<Card />`。
4. `pnpm --filter easywork-mcp verify` 通过；`formatSpecLines`、黑盒匹配规则、画板拆分各有单测。
5. 发版 bump `apps/mcp` 版本，README 工具总览表与 figma 段落同步新增两个工具（工具数 20 → 22）。
