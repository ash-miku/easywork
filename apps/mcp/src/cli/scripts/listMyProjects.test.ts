import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filterProjects } from './listMyProjects'
import type { TbProject } from '@easywork/teambition'

const proj = (over: Partial<TbProject> = {}): TbProject => ({
  id: 'p-1',
  name: '易work',
  uniqueIdPrefix: 'LTNQ',
  isArchived: false,
  isTemplate: false,
  ...over,
})

test('filterProjects：剔除归档/模板项目，输出精简字段', () => {
  assert.deepEqual(
    filterProjects([
      proj(),
      proj({ id: 'p-2', name: '旧项目', isArchived: true }),
      proj({ id: 'p-3', name: '模板', isTemplate: true }),
    ]),
    [{ projectId: 'p-1', name: '易work', uniqueIdPrefix: 'LTNQ' }],
  )
})

test('filterProjects：q 大小写不敏感模糊匹配项目名', () => {
  const projects = [proj({ name: 'EasyWork 前台' }), proj({ id: 'p-2', name: '中台' })]
  assert.deepEqual(filterProjects(projects, 'easywork'), [
    { projectId: 'p-1', name: 'EasyWork 前台', uniqueIdPrefix: 'LTNQ' },
  ])
  assert.deepEqual(filterProjects(projects, '  '), filterProjects(projects))
})

test('filterProjects：uniqueIdPrefix 缺失时字段省略', () => {
  assert.deepEqual(filterProjects([proj({ uniqueIdPrefix: undefined })]), [
    { projectId: 'p-1', name: '易work', uniqueIdPrefix: undefined },
  ])
})
