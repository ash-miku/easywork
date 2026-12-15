import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseComponentCatalog, checkConventions, type Conventions } from './figmaSemanticInput'

test('parseComponentCatalog：解析组件名/描述/分类', () => {
  const md = `# antd-yq 组件使用指南

## 概述

说明文字

## 1. 数据展示类

#### Card - 卡片容器
内容

#### Alert - 全局提示

## 2. 表格类

#### TableActionColumn - 表格行内操作列
#### Table
`
  const entries = parseComponentCatalog(md)
  assert.equal(entries.length, 4)
  assert.deepEqual(entries[0], { name: 'Card', description: '卡片容器', category: '数据展示类' })
  assert.deepEqual(entries[2], {
    name: 'TableActionColumn',
    description: '表格行内操作列',
    category: '表格类',
  })
  assert.equal(entries[3]!.description, undefined)
})

test('checkConventions：命中禁用 import 报违规', () => {
  const conventions: Conventions = {
    forbidImports: [{ from: 'antd', names: ['Form'] }],
  }
  const out = checkConventions(
    [
      { source: 'antd', names: ['Form', 'Button'] },
      { source: 'antd-yq', names: ['FormItem'] },
    ],
    conventions,
  )
  assert.deepEqual(out, [{ violation: "禁止从 'antd' 导入 Form" }])
})

test('checkConventions：未命中返回空', () => {
  const conventions: Conventions = {
    forbidImports: [{ from: 'antd', names: ['Form'] }],
  }
  assert.deepEqual(checkConventions([{ source: 'formik', names: ['useForm'] }], conventions), [])
  assert.deepEqual(checkConventions([], conventions), [])
})
