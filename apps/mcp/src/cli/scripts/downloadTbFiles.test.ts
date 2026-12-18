import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveFields } from './downloadTbFiles'

const CUSTOMFIELDS = [
  { cfId: 'aaa', type: 'rtf' },
  { cfId: 'bbb', type: 'string' },
  { cfId: 'ccc', type: 'rtf' },
]

test('resolveFields：缺省取 note + 全部 rtf 自定义字段', () => {
  assert.deepEqual(resolveFields(undefined, CUSTOMFIELDS), ['note', 'cf:aaa', 'cf:ccc'])
  assert.deepEqual(resolveFields('', CUSTOMFIELDS), ['note', 'cf:aaa', 'cf:ccc'])
})

test('resolveFields：显式字段补 cf: 前缀，note 保持原样', () => {
  assert.deepEqual(resolveFields('aaa, cf:bbb ,note', []), ['cf:aaa', 'cf:bbb', 'note'])
})

test('resolveFields：无 rtf 字段时缺省只有 note', () => {
  assert.deepEqual(resolveFields(undefined, [{ cfId: 'bbb', type: 'string' }]), ['note'])
})
