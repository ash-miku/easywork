import { test } from 'node:test'
import assert from 'node:assert/strict'
import { searchOrgMembers } from './searchOrgMembers'

/** 构造 member/search 响应。 */
const page = (members: Record<string, unknown>[]) => ({ result: members })

test('searchOrgMembers：按姓名查询，透传 query/pageSize 并裁剪字段', async () => {
  const paths: string[] = []
  const members = await searchOrgMembers('江杰', { pageSize: 10 }, async (path) => {
    paths.push(path)
    return page([
      {
        userId: 'u-1',
        name: '江杰',
        title: '前端',
        email: 'jj@x.com',
        isDisabled: 0,
        birthday: 'x',
        country: 'x',
        joinedTeamPaths: ['a'],
      },
      { userId: '', name: '脏数据' },
      { name: '缺 userId' },
    ])
  })
  assert.equal(paths.length, 1)
  assert.ok(paths[0].includes('/org/member/search?query=%E6%B1%9F%E6%9D%B0'))
  assert.ok(paths[0].includes('pageSize=10'))
  assert.deepEqual(members, [
    { userId: 'u-1', name: '江杰', title: '前端', email: 'jj@x.com', isDisabled: 0 },
  ])
})

test('searchOrgMembers：pageToken 透传', async () => {
  const paths: string[] = []
  await searchOrgMembers('张', { pageToken: 'tok-2' }, async (path) => {
    paths.push(path)
    return page([])
  })
  assert.ok(paths[0].includes('pageToken=tok-2'))
})

test('searchOrgMembers：空关键字拒绝', async () => {
  await assert.rejects(
    () => searchOrgMembers('  ', undefined, async () => page([])),
    /query 不能为空/,
  )
})
