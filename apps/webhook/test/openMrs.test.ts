import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { listOpenMrsByTbId } from '../src/webhook/openMrs'

const okRes = (arr: unknown[]) => ({
  ok: true,
  status: 200,
  statusText: 'OK',
  json: async () => arr,
})

test('listOpenMrsByTbId：全局 open MR 搜索（in=title），映射精简字段', async () => {
  const calls: Array<{ url: string; headers: Record<string, string> }> = []
  const mrs = await listOpenMrsByTbId('LTNQ-1', {
    getGitlabConfig: async () => ({ API_BASE: 'http://gitlab/api/v4', TOKEN: 'tok' }),
    fetcher: async (url, init) => {
      calls.push({ url, headers: init?.headers ?? {} })
      return okRes([
        {
          iid: 7,
          project_id: 42,
          web_url: 'http://gitlab/b/-/merge_requests/7',
          title: 'LTNQ-1 x',
        },
        { iid: 9, project_id: 'p2', title: 'LTNQ-1 y' },
      ]) as never
    },
  })
  assert.equal(calls.length, 1)
  assert.ok(calls[0].url.startsWith('http://gitlab/api/v4/merge_requests?'))
  const params = new URL(calls[0].url).searchParams
  assert.equal(params.get('scope'), 'all')
  assert.equal(params.get('state'), 'opened')
  assert.equal(params.get('in'), 'title')
  assert.equal(params.get('search'), 'LTNQ-1')
  assert.equal(calls[0].headers.Authorization, 'Bearer tok')
  assert.deepEqual(mrs, [
    { projectId: '42', mrIid: 7, webUrl: 'http://gitlab/b/-/merge_requests/7', title: 'LTNQ-1 x' },
    { projectId: 'p2', mrIid: 9, webUrl: undefined, title: 'LTNQ-1 y' },
  ])
})

test('listOpenMrsByTbId：非 2xx 抛错带状态与响应体', async () => {
  await assert.rejects(
    () =>
      listOpenMrsByTbId('LTNQ-1', {
        getGitlabConfig: async () => ({ API_BASE: 'http://gitlab/api/v4', TOKEN: 'tok' }),
        fetcher: async () =>
          ({
            ok: false,
            status: 403,
            statusText: 'Forbidden',
            json: async () => ({}),
            text: async () => 'nope',
          }) as never,
      }),
    /403 Forbidden - nope/,
  )
})

test('listOpenMrsByTbId：空短编号返回空列表（不发请求）', async () => {
  let calls = 0
  const mrs = await listOpenMrsByTbId('', {
    getGitlabConfig: async () => ({ API_BASE: 'http://gitlab/api/v4', TOKEN: 'tok' }),
    fetcher: async () => {
      calls++
      return okRes([]) as never
    },
  })
  assert.deepEqual(mrs, [])
  assert.equal(calls, 0)
})
