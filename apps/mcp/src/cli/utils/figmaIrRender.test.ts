import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderSemantic, buildTsxFromSemantic } from './figmaIrRender'
import type { SemanticNode, SemanticFrame } from './figmaIrExtract'
import type { IrFrame, IrNode } from './figmaIr'

/** 最小 IR 帧。 */
function irFrame(root: IrNode): IrFrame {
  return { frameId: '1:1', frameName: 'frame', root }
}

function semFrame(root: SemanticNode): SemanticFrame {
  return { frameId: '1:1', frameName: 'frame', root }
}

test('renderSemantic：组件选型 → 黑盒渲染 + import 收集', () => {
  const ir: IrNode = { id: 'a', name: 'x', type: 'INSTANCE' }
  const sem = semFrame({
    irId: 'a',
    intent: '行内操作',
    component: 'TableActionColumn',
    import: 'antd-yq',
    props: { actions: '编辑' },
  })
  const r = renderSemantic(sem, irFrame(ir))
  assert.equal(r.tsx, `<TableActionColumn actions="编辑" />`)
  assert.deepEqual(r.imports, ["import { TableActionColumn } from 'antd-yq'"])
})

test('renderSemantic：FILL 尺寸注入 width:100%', () => {
  const ir: IrNode = { id: 'a', name: 'x', type: 'INSTANCE', sizing: { h: 'FILL' } }
  const sem = semFrame({ irId: 'a', intent: '控件', component: 'Select', import: 'antd-yq' })
  const r = renderSemantic(sem, irFrame(ir))
  assert.ok(r.tsx.includes("width: '100%'"))
})

test('renderSemantic：unresolved 节点进 checklist 不渲染', () => {
  const ir: IrNode = { id: 'a', name: 'x', type: 'FRAME' }
  const sem = semFrame({
    irId: 'a',
    intent: '未知图形',
    unresolved: { reason: '无对应组件', candidates: ['Icon'] },
  })
  const r = renderSemantic(sem, irFrame(ir))
  assert.equal(r.tsx, '')
  assert.deepEqual(r.unresolved, [
    { irId: 'a', intent: '未知图形', reason: '无对应组件', candidates: ['Icon'] },
  ])
})

test('renderSemantic：TEXT 兜底（lineHeight 与逐字文本）', () => {
  const ir: IrNode = {
    id: 't',
    name: 'x',
    type: 'TEXT',
    text: { characters: '-', fontSize: 14, lineHeightPx: 22 },
  }
  const sem = semFrame({ irId: 't', intent: '占位符' })
  const r = renderSemantic(sem, irFrame(ir))
  assert.equal(r.tsx, `<span style={{ fontSize: 14, lineHeight: '22px' }}>-</span>`)
})

test('renderSemantic：嵌套结构 + Flex 兜底', () => {
  const ir: IrNode = {
    id: 'a',
    name: 'row',
    type: 'FRAME',
    flex: { direction: 'horizontal', gap: 8, align: 'center' },
    children: [
      { id: 't1', name: 'l', type: 'TEXT', text: { characters: 'label' } },
      { id: 'c', name: 'ctl', type: 'INSTANCE' },
    ],
  }
  const sem = semFrame({
    irId: 'a',
    intent: '表单行',
    children: [
      { irId: 't1', intent: 'label' },
      { irId: 'c', intent: '控件', component: 'InputSearch', import: 'antd-yq' },
    ],
  })
  const r = renderSemantic(sem, irFrame(ir))
  assert.equal(r.tsx, `<Flex gap={8} align="center">\n  label\n  <InputSearch />\n</Flex>`)
  assert.deepEqual(r.imports, [
    "import { Flex } from 'antd'",
    "import { InputSearch } from 'antd-yq'",
  ])
})

test('renderSemantic：forbidImports 违规检出', () => {
  const ir: IrNode = { id: 'a', name: 'x', type: 'INSTANCE' }
  const sem = semFrame({ irId: 'a', intent: '表单', component: 'Form', import: 'antd' })
  const r = renderSemantic(sem, irFrame(ir), {
    forbidImports: [{ from: 'antd', names: ['Form'] }],
  })
  assert.deepEqual(r.violations, [{ violation: "禁止从 'antd' 导入 Form" }])
})

test('buildTsxFromSemantic：组装完整文件', () => {
  const ir: IrNode = { id: 'a', name: 'x', type: 'INSTANCE' }
  const sem = semFrame({
    irId: 'a',
    intent: '按钮',
    component: 'Button',
    import: 'antd-yq',
    props: { children: '确定' },
  })
  const r = renderSemantic(sem, irFrame(ir))
  const src = buildTsxFromSemantic(r, 'AssetDiscovery')
  assert.ok(src.includes("import { Button } from 'antd-yq'"))
  assert.ok(src.includes('export default function AssetDiscovery()'))
  assert.ok(src.includes('<Button'))
})
