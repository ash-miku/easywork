import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pickDefectField } from './updateDefectReason'

const cf = (id: string, name: string) => ({ id, name, type: 'rtf' })

test('pickDefectField：兼容「及」「和」两种命名', () => {
  assert.deepEqual(pickDefectField([cf('a', '缺陷原因及修复方案（开发填写）')]), {
    id: 'a',
    name: '缺陷原因及修复方案（开发填写）',
    type: 'rtf',
  })
  assert.deepEqual(pickDefectField([cf('b', '缺陷原因和修复方案'), cf('x', '标签')]), {
    id: 'b',
    name: '缺陷原因和修复方案',
    type: 'rtf',
  })
})

test('pickDefectField：无关字段不误匹配', () => {
  const fields = [cf('x', '缺陷分类'), cf('y', '修复负责人'), cf('z', '严重程度')]
  assert.throws(() => pickDefectField(fields), /未找到/)
})

test('pickDefectField：多候选报错并列出名称与 id', () => {
  const fields = [cf('old', '缺陷原因和修复方案'), cf('new', '缺陷原因及修复方案（开发填写）')]
  assert.throws(
    () => pickDefectField(fields),
    /缺陷原因和修复方案\(old\)、缺陷原因及修复方案（开发填写）\(new\)——用 fieldId/,
  )
})

test('pickDefectField：空列表报错', () => {
  assert.throws(() => pickDefectField([]), /未找到「缺陷原因及修复方案」/)
})
