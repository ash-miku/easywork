import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractIrNode, extractIrFrame } from './figmaIrExtract'

/** 快速构造原始节点。 */
function raw(over: Record<string, unknown>): Record<string, unknown> {
  return { id: '1:1', name: 'n', type: 'FRAME', ...over }
}

test('extractIrNode 尺寸模式：提取 FILL/HUG，FIXED 省略', () => {
  const ir = extractIrNode(raw({ layoutSizingHorizontal: 'FILL', layoutSizingVertical: 'HUG' }), {
    x: 0,
    y: 0,
  })!
  assert.deepEqual(ir.sizing, { h: 'FILL', v: 'HUG' })
})

test('extractIrNode 尺寸模式：FIXED 不输出 sizing', () => {
  const ir = extractIrNode(raw({ layoutSizingHorizontal: 'FIXED' }), { x: 0, y: 0 })!
  assert.equal(ir.sizing, undefined)
})

test('extractIrNode 组件事实：componentId 反查主组件名与组件集名', () => {
  const components = { '1:6': { key: 'k', name: 'State=默认', componentSetId: '1:5' } }
  const componentSets = { '1:5': { key: 'k5', name: 'NavigationBar' } }
  const ir = extractIrNode(
    raw({ type: 'INSTANCE', componentId: '1:6', componentProperties: {} }),
    { x: 0, y: 0 },
    components,
    componentSets,
  )!
  assert.deepEqual(ir.component, {
    componentId: '1:6',
    mainComponentName: 'State=默认',
    componentSetName: 'NavigationBar',
  })
})

test('extractIrNode 组件事实：variantProps 归一化（去 #hash、保 VARIANT/TEXT 值）', () => {
  const ir = extractIrNode(
    raw({
      type: 'INSTANCE',
      componentId: '1:6',
      componentProperties: {
        'Label#59:0': { type: 'TEXT', value: '仪表盘' },
        State: { type: 'VARIANT', value: '默认' },
      },
    }),
    { x: 0, y: 0 },
  )!
  assert.deepEqual(ir.variantProps, { Label: '仪表盘', State: '默认' })
})

test('extractIrNode 文本保真：逐字 + lineHeightPx + 占位符码点', () => {
  const ir = extractIrNode(
    raw({
      type: 'TEXT',
      characters: '-',
      style: { fontSize: 14, lineHeightPx: 22, fontWeight: 400 },
    }),
    { x: 0, y: 0 },
  )!
  assert.equal(ir.text!.characters, '-')
  assert.equal(ir.text!.lineHeightPx, 22)
  assert.equal(ir.text!.codepointHint, 'U+002D')
})

test('extractIrNode 文本保真：em dash 与连字符码点不同', () => {
  const a = extractIrNode(raw({ type: 'TEXT', characters: '—' }), { x: 0, y: 0 })!
  const b = extractIrNode(raw({ type: 'TEXT', characters: '-' }), { x: 0, y: 0 })!
  assert.notEqual(a.text!.codepointHint, b.text!.codepointHint)
})

test('extractIrNode 文本保真：普通中文无码点标注', () => {
  const ir = extractIrNode(raw({ type: 'TEXT', characters: '仪表盘' }), { x: 0, y: 0 })!
  assert.equal(ir.text!.codepointHint, undefined)
})

test('extractIrNode 重复结构：连续同构子节点标注 repeatGroup', () => {
  const mkRow = (id: string, label: string) =>
    raw({
      id,
      name: `row-${id}`,
      type: 'FRAME',
      layoutMode: 'HORIZONTAL',
      children: [
        raw({ id: `${id}-t`, name: label, type: 'TEXT', characters: label }),
        raw({ id: `${id}-l`, name: 'link', type: 'INSTANCE', componentId: '9:9' }),
      ],
    })
  const parent = raw({
    id: 'p',
    name: 'rows',
    type: 'FRAME',
    children: [mkRow('a', '账户信息'), mkRow('b', '交易信息'), mkRow('c', '安全凭据')],
  })
  const ir = extractIrNode(parent, { x: 0, y: 0 })!
  assert.equal(ir.children!.length, 3)
  assert.deepEqual(ir.children![0]!.repeatGroup, { startIndex: 0, count: 3 })
  assert.deepEqual(ir.children![2]!.repeatGroup, { startIndex: 0, count: 3 })
})

test('extractIrNode 层级树信号：缩进阶梯 + 折叠开关报 indentTree', () => {
  const mkRow = (id: string, x: number, withToggle: boolean) =>
    raw({
      id,
      name: 'Table cell text',
      type: 'FRAME',
      absoluteBoundingBox: { x, y: 0, width: 200, height: 32 },
      children: withToggle
        ? [raw({ id: `${id}-tg`, name: 'Table / Collapse', type: 'INSTANCE', componentId: '5:5' })]
        : [],
    })
  const parent = raw({
    id: 'p',
    name: '目录树',
    type: 'FRAME',
    children: [
      mkRow('r1', 0, true),
      mkRow('r2', 20, true),
      mkRow('r3', 40, false),
      mkRow('r4', 0, false),
    ],
  })
  const ir = extractIrNode(parent, { x: 0, y: 0 })!
  assert.ok(ir.indentTree)
  assert.deepEqual(ir.indentTree!.levels, { r1: 0, r2: 1, r3: 2, r4: 0 })
  assert.equal(ir.indentTree!.hasToggle['r1'], true)
  assert.equal(ir.indentTree!.hasToggle['r3'], false)
})

test('extractIrNode 层级树信号：无缩进无开关不误报', () => {
  const mkRow = (id: string, x: number) =>
    raw({
      id,
      name: 'row',
      type: 'FRAME',
      absoluteBoundingBox: { x, y: 0, width: 200, height: 32 },
    })
  const parent = raw({
    id: 'p',
    name: 'rows',
    type: 'FRAME',
    children: [mkRow('a', 0), mkRow('b', 0), mkRow('c', 0)],
  })
  const ir = extractIrNode(parent, { x: 0, y: 0 })!
  assert.equal(ir.indentTree, undefined)
})

test('extractIrFrame：坐标转相对画板原点 + visible=false 丢弃', () => {
  const frame = raw({
    id: 'f',
    name: '画板',
    type: 'FRAME',
    absoluteBoundingBox: { x: 100, y: 200, width: 400, height: 300 },
    children: [
      raw({
        id: 'c1',
        name: '可见',
        type: 'TEXT',
        characters: 'hi',
        absoluteBoundingBox: { x: 120, y: 230, width: 20, height: 20 },
      }),
      raw({
        id: 'c2',
        name: '隐藏',
        type: 'TEXT',
        characters: 'x',
        visible: false,
        absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
      }),
    ],
  })
  const irf = extractIrFrame(frame)!
  assert.equal(irf.frameId, 'f')
  assert.equal(irf.root.children!.length, 1)
  assert.deepEqual(irf.root.children![0]!.box, { x: 20, y: 30, w: 20, h: 20 })
})
