import { test } from 'node:test'
import assert from 'node:assert/strict'
import { searchProjectTags } from './searchTags'

test('searchProjectTags：自动翻页并提取精简字段', async () => {
  const paths: string[] = []
  let calls = 0
  const tags = await searchProjectTags('proj-1', async (path) => {
    paths.push(path)
    calls++
    return calls === 1
      ? {
          code: 200,
          result: [
            { id: 't-1', name: '自测', color: 'blue', isArchived: null },
            { id: 't-2', name: '旧标签', isArchived: true },
            { id: 't-bad' },
          ],
          nextPageToken: 'p2',
        }
      : {
          code: 200,
          result: [{ id: 't-3', name: 'SQL管控', color: 'green', isArchived: false }],
          nextPageToken: '',
        }
  })

  assert.equal(calls, 2)
  assert.ok(paths[0].startsWith('/v3/project/proj-1/tag/search?'))
  assert.ok(paths[1].includes('pageToken=p2'))
  assert.deepEqual(tags, [
    { id: 't-1', name: '自测', color: 'blue', isArchived: false },
    { id: 't-2', name: '旧标签', isArchived: true },
    { id: 't-3', name: 'SQL管控', color: 'green', isArchived: false },
  ])
})

test('searchProjectTags：projectId 为空时报错', async () => {
  await assert.rejects(() => searchProjectTags('  '), /projectId 不能为空/)
})
