import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pickSprintItems } from './searchSprints'

test('pickSprintItems：裁剪字段，可选字段仅有值时携带', () => {
  assert.deepEqual(
    pickSprintItems({
      result: [
        {
          id: 'sp-1',
          name: '迭代 12 月',
          status: 'uncompleted',
          startDate: '2026-12-01',
          dueDate: '2026-12-31',
          projectId: 'p-1',
          extra: '丢弃',
        },
        { id: 'sp-2', name: '已归档迭代' },
        { id: 'sp-3' },
        { name: '缺 id' },
      ],
    }),
    [
      {
        id: 'sp-1',
        name: '迭代 12 月',
        status: 'uncompleted',
        startDate: '2026-12-01',
        dueDate: '2026-12-31',
      },
      { id: 'sp-2', name: '已归档迭代' },
    ],
  )
})

test('pickSprintItems：裸数组与无效形态兼容', () => {
  assert.deepEqual(pickSprintItems([{ id: 'sp-9', name: 'x' }]), [{ id: 'sp-9', name: 'x' }])
  assert.deepEqual(pickSprintItems(undefined), [])
  assert.deepEqual(pickSprintItems({ result: 42 }), [])
})
