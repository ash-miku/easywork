import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildTql, composeShortId, mapTaskItem, pickSfcTypes } from './queryTasks'
import type { TbProjectTask } from '@easywork/teambition'

const task = (over: Partial<TbProjectTask> = {}): TbProjectTask => ({
  taskId: 't-1',
  uniqueId: '19995',
  content: '登录页白屏',
  priority: 1,
  isDone: false,
  ...over,
})

test('buildTql：onlyMine 追加执行人过滤', () => {
  assert.equal(
    buildTql('sprintId = sp-1 AND isDone = false', 'u-9'),
    'sprintId = sp-1 AND isDone = false AND executorId = u-9',
  )
  assert.equal(buildTql(undefined, 'u-9'), 'executorId = u-9')
})

test('buildTql：无执行人时原样返回（含空白裁剪）', () => {
  assert.equal(buildTql('  sprintId = sp-1  ', undefined), 'sprintId = sp-1')
  assert.equal(buildTql(undefined, undefined), '')
})

test('composeShortId：前缀归一为大写', () => {
  assert.equal(composeShortId('LTNQ', '19995'), 'LTNQ-19995')
  assert.equal(composeShortId(' ltnq ', '42'), 'LTNQ-42')
})

test('composeShortId：非字母前缀报错并给出正确示例', () => {
  assert.throws(() => composeShortId('LT-1', '19995'), /纯字母/)
  assert.throws(() => composeShortId('', '19995'), /纯字母/)
})

test('pickSfcTypes：_id/id 双兜底，脏数据丢弃', () => {
  assert.deepEqual(
    pickSfcTypes({
      result: [
        { id: 'sfc-1', name: '缺陷', icon: 'x' },
        { _id: 'sfc-2', name: '需求' },
        { id: 'sfc-3' },
        { name: '缺 id' },
      ],
    }),
    [
      { id: 'sfc-1', name: '缺陷' },
      { id: 'sfc-2', name: '需求' },
    ],
  )
})

test('pickSfcTypes：裸数组与无效形态兼容', () => {
  assert.deepEqual(pickSfcTypes([{ id: 'a', name: 'x' }]), [{ id: 'a', name: 'x' }])
  assert.deepEqual(pickSfcTypes(null), [])
  assert.deepEqual(pickSfcTypes({ result: 'not-array' }), [])
})

test('mapTaskItem：有前缀时组装 tbId，sfcName 按映射补齐', () => {
  const item = mapTaskItem(task({ sfcId: 'sfc-1' }), { 'sfc-1': '缺陷' }, 'LTNQ')
  assert.equal(item.tbId, 'LTNQ-19995')
  assert.equal(item.sfcName, '缺陷')
})

test('mapTaskItem：无前缀/无 sfcId 时不带对应字段', () => {
  const item = mapTaskItem(task({ sfcId: 'sfc-x' }), { 'sfc-1': '缺陷' })
  assert.equal('tbId' in item, false)
  assert.equal('sfcName' in item, false)
})

test('mapTaskItem：缺 uniqueId 时不组装 tbId', () => {
  const item = mapTaskItem(task({ uniqueId: '' }), {}, 'LTNQ')
  assert.equal('tbId' in item, false)
})
