import { test } from 'node:test'
import assert from 'node:assert/strict'
import { searchCustomfields } from './searchCustomfields'

test('searchCustomfields：自动翻页并提取 choices', async () => {
  const paths: string[] = []
  let calls = 0
  const fields = await searchCustomfields('proj-1', undefined, undefined, async (path) => {
    paths.push(path)
    calls++
    return calls === 1
      ? {
          code: 200,
          result: [
            {
              id: 'cf-1',
              name: '严重程度',
              type: 'dropDown',
              choices: [
                { id: 'c1', value: '严重' },
                { id: 'c2', value: '一般' },
              ],
            },
          ],
          nextPageToken: '50',
        }
      : {
          code: 200,
          result: [{ id: 'cf-2', name: '缺陷原因及修复方案', type: 'rtf', choices: [] }],
          nextPageToken: '',
        }
  })

  assert.equal(calls, 2)
  assert.ok(paths[0].includes('pageSize=100'))
  assert.ok(paths[1].includes('pageToken=50'))
  assert.deepEqual(fields, [
    {
      id: 'cf-1',
      name: '严重程度',
      type: 'dropDown',
      choices: [
        { id: 'c1', value: '严重' },
        { id: 'c2', value: '一般' },
      ],
    },
    { id: 'cf-2', name: '缺陷原因及修复方案', type: 'rtf' },
  ])
})
