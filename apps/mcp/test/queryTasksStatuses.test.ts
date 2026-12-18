import test from 'node:test'
import assert from 'node:assert/strict'
import { parseStatusNames, filterTasksByStatuses } from '../src/cli/scripts/queryTasks.js'

test('parseStatusNames：中英文逗号分隔，trim 去空去重', () => {
  assert.deepEqual(parseStatusNames('待处理, 修复中，重新打开,,待处理'), [
    '待处理',
    '修复中',
    '重新打开',
  ])
  assert.deepEqual(parseStatusNames(''), [])
})

test('filterTasksByStatuses：按节点名保留匹配任务，tfsId 缺失不保留', () => {
  const nodes = [
    { id: 'n1', name: '待处理', kind: 'unset' },
    { id: 'n2', name: '修复中', kind: 'unset' },
    { id: 'n3', name: '已修复未打包', kind: 'unset' },
  ]
  const tasks = [
    { content: 'a', tfsId: 'n1' },
    { content: 'b', tfsId: 'n2' },
    { content: 'c', tfsId: 'n3' },
    { content: 'd', tfsId: 'n9' },
    { content: 'e' },
  ]
  const { kept, matched, unmatched } = filterTasksByStatuses(tasks, nodes, [
    '待处理',
    '修复中',
    '重新打开',
  ])
  assert.deepEqual(
    kept.map((t) => t.content),
    ['a', 'b'],
  )
  assert.deepEqual(matched, ['待处理', '修复中'])
  assert.deepEqual(unmatched, ['重新打开'])
})

test('filterTasksByStatuses：不同 sfc 任务流同名的节点按 id 并集匹配', () => {
  const nodes = [
    { id: 'defect-1', name: '待处理', kind: 'unset' },
    { id: 'task-1', name: '待处理', kind: 'unset' },
    { id: 'task-2', name: '开发完成', kind: 'unset' },
  ]
  const tasks = [
    { content: 'defect', tfsId: 'defect-1' },
    { content: 'task', tfsId: 'task-1' },
    { content: 'done', tfsId: 'task-2' },
  ]
  const { kept } = filterTasksByStatuses(tasks, nodes, ['待处理'])
  assert.deepEqual(
    kept.map((t) => t.content),
    ['defect', 'task'],
  )
})

test('filterTasksByStatuses：全部未命中返回空 matched（调用方据此报错）', () => {
  const nodes = [{ id: 'n1', name: '待处理', kind: 'unset' }]
  const { kept, matched, unmatched } = filterTasksByStatuses(
    [{ content: 'a', tfsId: 'n1' }],
    nodes,
    ['已完成'],
  )
  assert.deepEqual(kept, [])
  assert.deepEqual(matched, [])
  assert.deepEqual(unmatched, ['已完成'])
})
