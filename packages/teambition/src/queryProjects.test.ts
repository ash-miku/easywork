import { test } from 'node:test'
import assert from 'node:assert/strict'
import { queryProjects } from './queryProjects'

/** project/query 响应。 */
const projectsPage = (
  projects: Record<string, unknown>[],
  nextPageToken = '',
): Record<string, unknown> => ({ code: 200, result: projects, nextPageToken })

test('queryProjects：projectIds/name 进 query，字段裁剪', async () => {
  const paths: string[] = []
  const projects = await queryProjects({ projectIds: ['p-1', 'p-2'], name: '易' }, async (path) => {
    paths.push(path)
    return projectsPage([
      {
        id: 'p-1',
        name: '易work',
        uniqueIdPrefix: 'LTNQ',
        organizationId: 'org-x',
        creatorId: 'u-1',
        isArchived: false,
        isTemplate: false,
      },
      { id: 'p-2' },
    ])
  })
  assert.equal(paths.length, 1)
  const url = new URL(`http://x${paths[0]}`)
  assert.equal(url.pathname, '/v3/project/query')
  assert.equal(url.searchParams.get('projectIds'), 'p-1,p-2')
  assert.equal(url.searchParams.get('name'), '易')
  assert.deepEqual(projects, [
    { id: 'p-1', name: '易work', uniqueIdPrefix: 'LTNQ', isArchived: false, isTemplate: false },
  ])
})

test('queryProjects：isArchived/isTemplate 兼容 0/1 数字并归一为布尔，自动翻页', async () => {
  let calls = 0
  const projects = await queryProjects(undefined, async () => {
    calls++
    return projectsPage(
      calls === 1
        ? [
            { id: 'p-1', name: 'A', isArchived: 1 },
            { id: 'p-2', name: 'B', isTemplate: 0 },
          ]
        : [],
      calls === 1 ? 'tok-2' : '',
    )
  })
  assert.equal(calls, 2)
  assert.deepEqual(projects, [
    { id: 'p-1', name: 'A', uniqueIdPrefix: undefined, isArchived: true, isTemplate: false },
    { id: 'p-2', name: 'B', uniqueIdPrefix: undefined, isArchived: false, isTemplate: false },
  ])
})
