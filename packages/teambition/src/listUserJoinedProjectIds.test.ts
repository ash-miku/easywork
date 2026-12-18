import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listUserJoinedProjectIds } from './listUserJoinedProjectIds'

/** user-joined 响应（result 为字符串 ID 数组）。 */
const joinedPage = (ids: unknown[], nextPageToken = '') => ({
  code: 200,
  result: ids,
  nextPageToken,
})

test('listUserJoinedProjectIds：字符串数组翻页拉全量，兼容对象形态', async () => {
  const paths: string[] = []
  const ids = await listUserJoinedProjectIds(async (path) => {
    paths.push(path)
    return joinedPage(
      paths.length === 1 ? ['p-1', { id: 'p-2' }] : [],
      paths.length === 1 ? 'tok-2' : '',
    )
  })
  assert.deepEqual(ids, ['p-1', 'p-2'])
  assert.equal(paths.length, 2)
  assert.ok(paths[1].includes('pageToken=tok-2'))
})

test('listUserJoinedProjectIds：code 非 200 报错', async () => {
  await assert.rejects(
    () => listUserJoinedProjectIds(async () => ({ code: 401, errorMessage: 'unauthorized' })),
    /code=401/,
  )
})

test('listUserJoinedProjectIds：无效形态返回空列表', async () => {
  assert.deepEqual(await listUserJoinedProjectIds(async () => null), [])
  assert.deepEqual(await listUserJoinedProjectIds(async () => ({ result: 42 })), [])
})
