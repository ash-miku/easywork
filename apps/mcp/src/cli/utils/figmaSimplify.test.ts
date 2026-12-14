import { test } from 'node:test'
import assert from 'node:assert/strict'
import { simplifyTree, type SimplifiedNode } from './figmaSimplify'

test('simplifyTree 保留 id/name/type/visible，砍掉无关字段', () => {
  const raw = {
    id: '1:1',
    name: 'Box',
    type: 'FRAME',
    visible: true,
    exportSettings: [{ format: 'PNG' }],
    blendMode: 'PASS',
    absoluteBoundingBox: { x: 10, y: 20, width: 100, height: 50 },
  }
  const out = simplifyTree(raw, {}) as SimplifiedNode
  assert.equal(out.id, '1:1')
  assert.equal(out.name, 'Box')
  assert.equal(out.type, 'FRAME')
  assert.deepEqual(out.layout, { x: 10, y: 20, w: 100, h: 50 })
  assert.equal((out as unknown as Record<string, unknown>).exportSettings, undefined)
  assert.equal((out as unknown as Record<string, unknown>).blendMode, undefined)
})

test('visible=false 的节点整个返回 null（裁掉）', () => {
  const out = simplifyTree({ id: '1:2', name: 'Hidden', type: 'FRAME', visible: false }, {})
  assert.equal(out, null)
})

test('TEXT 节点保留 characters 为 text，并读 fontSize（待定启发式用）', () => {
  const raw = {
    id: 't:1',
    name: 'Title',
    type: 'TEXT',
    characters: '商品管理',
    style: { fontSize: 24 },
  }
  const out = simplifyTree(raw, {}) as SimplifiedNode
  assert.equal(out.text, '商品管理')
  assert.equal(out.fontSize, 24)
})

test('命中 registry 的 INSTANCE 黑盒化：内部子树裁掉，附 resolved', () => {
  const registry = {
    button: {
      component: 'Button',
      import: 'antd',
      props: {
        type: { from: 'type', map: { Primary: 'primary' }, default: 'default' },
        children: { text: true as const },
      },
    },
  }
  // 真实数据：instance.name='Button'（或含 Button），按 name 归一化匹配
  const raw = {
    id: '5:9',
    name: 'Button',
    type: 'INSTANCE',
    componentId: '902:70370',
    componentProperties: { Type: { value: 'Primary', type: 'VARIANT' } },
    absoluteBoundingBox: { x: 0, y: 0, width: 96, height: 32 },
    children: [{ id: '5:10', name: 'Label', type: 'TEXT', characters: '新增商品' }],
  }
  const out = simplifyTree(raw, registry) as SimplifiedNode
  assert.equal(out.resolved?.component, 'Button')
  assert.deepEqual(out.resolved?.props, { type: 'primary', children: '新增商品' })
  assert.equal(out.children, undefined) // 黑盒：内部裁掉
  assert.deepEqual(out.layout, { x: 0, y: 0, w: 96, h: 32 })
})

test('FRAME auto-layout → flex（VERTICAL + spacing + SPACE_BETWEEN）', () => {
  const raw = {
    id: 'f:1',
    name: 'Col',
    type: 'FRAME',
    layoutMode: 'VERTICAL',
    itemSpacing: 8,
    primaryAxisAlignItems: 'SPACE_BETWEEN',
    counterAxisAlignItems: 'CENTER',
    paddingTop: 4,
    paddingLeft: 12,
    absoluteBoundingBox: { x: 0, y: 0, width: 200, height: 100 },
  }
  const out = simplifyTree(raw, {}) as SimplifiedNode
  assert.deepEqual(out.flex, {
    direction: 'vertical',
    gap: 8,
    justify: 'space-between',
    align: 'center',
    paddingTop: 4,
    paddingRight: undefined,
    paddingBottom: undefined,
    paddingLeft: 12,
  })
})

test('FRAME 散装样式：SOLID 填充 → hex 背景色；cornerRadius → radius', () => {
  const raw = {
    id: 'f:2',
    name: 'Box',
    type: 'FRAME',
    cornerRadius: 6,
    fills: [{ type: 'SOLID', color: { r: 0.901, g: 0.901, b: 0.91 } }],
    absoluteBoundingBox: { x: 0, y: 0, width: 40, height: 40 },
  }
  const out = simplifyTree(raw, {}) as SimplifiedNode
  assert.deepEqual(out.style, { bg: '#e6e6e8', radius: 6 })
})

test('命中 registry 的 FRAME 黑盒化（DetailRow）：内部子树裁掉，附 resolved', () => {
  const registry = {
    detailrow: {
      component: 'DetailRow',
      import: '@/components/DetailRow',
      matchFrame: true,
      props: {
        label: { from: 'childText', childName: 'Input Label' },
        children: { from: 'childValue' },
      },
    },
  }
  // 真实数据：DetailRow 是 FRAME（非 INSTANCE），同样按 name 归一化命中 registry
  const raw = {
    id: 'dr:1',
    name: 'DetailRow',
    type: 'FRAME',
    absoluteBoundingBox: { x: 0, y: 0, width: 300, height: 40 },
    children: [
      {
        id: 'c1',
        name: 'Input Label Horizontal',
        type: 'INSTANCE',
        children: [{ id: 'c1t', name: 'Input Label', type: 'TEXT', characters: '任务编号' }],
      },
      { id: 'c2', name: 'Value', type: 'TEXT', characters: 'SQLIMP1782198411' },
    ],
  }
  const out = simplifyTree(raw, registry) as SimplifiedNode
  assert.equal(out.resolved?.component, 'DetailRow')
  assert.deepEqual(out.resolved?.props, { label: '任务编号', children: 'SQLIMP1782198411' })
  assert.equal(out.children, undefined) // 黑盒：内部裁掉
  assert.deepEqual(out.layout, { x: 0, y: 0, w: 300, h: 40 })
})

test('未命中 registry 的 FRAME 走散装递归（不被当黑盒）', () => {
  const raw = {
    id: 'f:9',
    name: 'SomeFrame',
    type: 'FRAME',
    layoutMode: 'VERTICAL',
    itemSpacing: 8,
    absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
    children: [{ id: 'c', name: 'C', type: 'TEXT', characters: 'hi' }],
  }
  const out = simplifyTree(raw, {}) as SimplifiedNode
  assert.equal(out.resolved, undefined)
  assert.equal(out.flex?.direction, 'vertical')
  assert.equal(out.children?.length, 1)
})

test('TEXT 节点读 fontWeight 转关键词（≥500→bold, 400→normal）', () => {
  const mk = (fw: number) =>
    simplifyTree(
      { id: 't', name: 'T', type: 'TEXT', characters: 'x', style: { fontWeight: fw } },
      {},
    ) as SimplifiedNode
  assert.equal(mk(400).fontWeight, 'normal')
  assert.equal(mk(500).fontWeight, 'bold')
  assert.equal(mk(600).fontWeight, 'bold')
  assert.equal(mk(700).fontWeight, 'bold')
  // 无 fontWeight → 不设
  const noFw = simplifyTree(
    { id: 't2', name: 'T2', type: 'TEXT', characters: 'y', style: { fontSize: 12 } },
    {},
  ) as SimplifiedNode
  assert.equal(noFw.fontWeight, undefined)
})

test('_layout 壳剔除：顶层 Menu/Sidebar/RECTANGLE 被过滤，仅保留内容区', () => {
  const layout = { excludeNames: ['Menu', 'Sidebar'], excludeTypes: ['RECTANGLE'] }
  const raw = {
    id: 'page',
    name: 'Page',
    type: 'FRAME',
    children: [
      {
        id: 'm',
        name: 'Menu',
        type: 'FRAME',
        absoluteBoundingBox: { x: 0, y: 0, width: 1440, height: 64 },
      },
      {
        id: 's',
        name: 'Sidebar',
        type: 'INSTANCE',
        absoluteBoundingBox: { x: 0, y: 64, width: 180, height: 800 },
      },
      {
        id: 'c',
        name: 'card内容区',
        type: 'FRAME',
        absoluteBoundingBox: { x: 180, y: 64, width: 1260, height: 800 },
      },
      {
        id: 'r',
        name: 'Screenshot',
        type: 'RECTANGLE',
        absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
      },
    ],
  }
  const out = simplifyTree(raw, {}, layout) as SimplifiedNode
  assert.equal(out.children?.length, 1)
  assert.equal(out.children?.[0]?.name, 'card内容区')
})

test('_layout 全层级剔除：顶层和内容区内部的同名节点都剔除', () => {
  const layout = { excludeNames: ['Sidebar'] }
  const raw = {
    id: 'page',
    name: 'Page',
    type: 'FRAME',
    children: [
      {
        id: 's',
        name: 'Sidebar',
        type: 'INSTANCE',
        absoluteBoundingBox: { x: 0, y: 0, width: 180, height: 800 },
      },
      {
        id: 'c',
        name: 'card内容区',
        type: 'FRAME',
        children: [
          {
            id: 'inner',
            name: 'Sidebar',
            type: 'FRAME',
            absoluteBoundingBox: { x: 0, y: 0, width: 50, height: 50 },
          },
          {
            id: 'real',
            name: 'Content',
            type: 'TEXT',
            characters: 'hello',
          },
        ],
      },
    ],
  }
  const out = simplifyTree(raw, {}, layout) as SimplifiedNode
  assert.equal(out.children?.length, 1)
  assert.equal(out.children?.[0]?.name, 'card内容区')
  // 内部同名 Sidebar 也被剔除，只剩 Content
  assert.equal(out.children?.[0]?.children?.length, 1)
  assert.equal(out.children?.[0]?.children?.[0]?.name, 'Content')
})

test('无 auto-layout 容器的子节点按视觉 y 坐标排序（绝对定位→DOM 流序）', () => {
  // 模拟 Drawer GROUP：蒙层(y=0) + Form(y=344) + Alert(y=288)，节点树顺序≠视觉顺序
  const raw = {
    id: 'drawer-group',
    name: 'Drawer',
    type: 'GROUP',
    // GROUP 无 layoutMode → 子节点绝对定位
    children: [
      {
        id: 'overlay',
        name: 'overlay',
        type: 'INSTANCE',
        absoluteBoundingBox: { x: 0, y: 0, width: 1440, height: 800 },
      },
      {
        id: 'form',
        name: 'Form',
        type: 'FRAME',
        absoluteBoundingBox: { x: 664, y: 344, width: 752, height: 500 },
      },
      {
        id: 'alert',
        name: 'Alert',
        type: 'INSTANCE',
        absoluteBoundingBox: { x: 640, y: 288, width: 800, height: 32 },
      },
    ],
  }
  const out = simplifyTree(raw, {}) as SimplifiedNode
  // 期望按 y 排序：overlay(0) → Alert(288) → Form(344)
  assert.equal(out.children?.[0]?.name, 'overlay')
  assert.equal(out.children?.[1]?.name, 'Alert')
  assert.equal(out.children?.[2]?.name, 'Form')
})

test('有 auto-layout 容器的子节点保持节点树原序（不重排）', () => {
  const raw = {
    id: 'row',
    name: 'Row',
    type: 'FRAME',
    layoutMode: 'HORIZONTAL',
    children: [
      {
        id: 'a',
        name: 'A',
        type: 'TEXT',
        characters: 'a',
        absoluteBoundingBox: { x: 100, y: 0, width: 10, height: 10 },
      },
      {
        id: 'b',
        name: 'B',
        type: 'TEXT',
        characters: 'b',
        absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
      },
    ],
  }
  const out = simplifyTree(raw, {}) as SimplifiedNode
  // auto-layout 不重排：A 在前 B 在后（尽管 B 的 x 更小）
  assert.equal(out.children?.[0]?.name, 'A')
  assert.equal(out.children?.[1]?.name, 'B')
})

test('黑盒匹配收紧：FRAME 默认不参与 name 匹配（即使名字命中 registry）', () => {
  const registry = {
    card: { component: 'Card', import: 'antd', matchFrame: false },
  }
  const raw = {
    id: 'f:1',
    name: 'card',
    type: 'FRAME',
    absoluteBoundingBox: { x: 0, y: 0, width: 1200, height: 600 },
    children: [
      {
        id: 't',
        name: 'T',
        type: 'TEXT',
        characters: '列表内容',
        absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
      },
    ],
  }
  const out = simplifyTree(raw, registry) as SimplifiedNode
  assert.equal(out.resolved, undefined)
  assert.ok(out.children?.length) // 不黑盒，子树保留
})

test('黑盒匹配收紧：registry 条目 matchFrame=true 时 FRAME 允许命中', () => {
  const registry = {
    detailrow: { component: 'DetailRow', import: '@/c', matchFrame: true },
  }
  const raw = {
    id: 'f:1',
    name: 'DetailRow',
    type: 'FRAME',
    absoluteBoundingBox: { x: 0, y: 0, width: 300, height: 40 },
    children: [
      {
        id: 'c',
        name: 'V',
        type: 'TEXT',
        characters: 'v',
        absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
      },
    ],
  }
  const out = simplifyTree(raw, registry) as SimplifiedNode
  assert.equal(out.resolved?.component, 'DetailRow')
  assert.equal(out.children, undefined)
})

test('黑盒匹配收紧：INSTANCE 优先 componentId 匹配', () => {
  const registry = {
    card: { component: 'Card', import: 'antd' },
    mybtn: { component: 'MyButton', import: '@/c', componentIds: ['902:70370'] },
  }
  const raw = {
    id: 'i:1',
    name: 'card', // name 会命中 card，但 componentId 应优先命中 MyButton
    type: 'INSTANCE',
    componentId: '902:70370',
    absoluteBoundingBox: { x: 0, y: 0, width: 96, height: 32 },
  }
  const out = simplifyTree(raw, registry) as SimplifiedNode
  assert.equal(out.resolved?.component, 'MyButton')
})

test('黑盒化附 childrenSummary：文本/子组件/节点总数，超阈值给 warning', () => {
  const registry = {
    card: { component: 'Card', import: 'antd' },
  }
  const mk = (childCount: number) => ({
    id: 'i:1',
    name: 'Card',
    type: 'INSTANCE',
    absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
    children: [
      ...Array.from({ length: childCount }, (_, i) => ({
        id: `c${i}`,
        name: 'Row',
        type: 'TEXT',
        characters: `行${i}`,
        absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
      })),
    ],
  })
  const small = simplifyTree(mk(3), registry) as SimplifiedNode
  assert.deepEqual(small.childrenSummary?.texts, ['行0', '行1', '行2'])
  assert.equal(small.childrenSummary?.totalNodes, 3)
  assert.equal(small.childrenSummary?.warning, undefined)

  const big = simplifyTree(mk(60), registry) as SimplifiedNode
  assert.equal(big.childrenSummary?.totalNodes, 60)
  assert.match(big.childrenSummary?.warning ?? '', /60 个节点/)
})

test('RECTANGLE（截图）一律裁掉，不进 codegen 树', () => {
  const raw = {
    id: 'p',
    name: 'Page',
    type: 'CANVAS',
    children: [
      {
        id: 'shot',
        name: '旧版截图',
        type: 'RECTANGLE',
        absoluteBoundingBox: { x: 0, y: 0, width: 800, height: 600 },
      },
      {
        id: 'f',
        name: 'Frame',
        type: 'FRAME',
        absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
        children: [
          {
            id: 'inner-shot',
            name: '内嵌截图',
            type: 'RECTANGLE',
            absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
          },
          {
            id: 't',
            name: 'T',
            type: 'TEXT',
            characters: 'hi',
            absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
          },
        ],
      },
    ],
  }
  const out = simplifyTree(raw, {}) as SimplifiedNode
  assert.equal(out.children?.length, 1)
  assert.equal(out.children?.[0]?.children?.length, 1) // 内嵌 RECTANGLE 也被裁掉，只剩 TEXT
})
