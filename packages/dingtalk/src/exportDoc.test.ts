import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  submitExport,
  queryExportTask,
  downloadDoc,
  resolveDentryUuid,
  resolveDentryUuidByIdOrUrl,
  resolveDocDentryUuid,
  resolveDentryId,
  cleanHtmlTags,
} from './exportDoc'

beforeEach(() => {
  // mock fetch for each test
})

test('submitExport 正确发送请求并解析 taskId', async () => {
  let fetchedUrl = ''
  let fetchedBody = ''
  let fetchedHeaders: Record<string, string> = {}
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    fetchedUrl = url
    fetchedBody = init?.body as string
    fetchedHeaders = init?.headers as Record<string, string>
    return {
      ok: true,
      json: async () => ({ taskId: 'task-001' }),
    }
  }) as unknown as typeof globalThis.fetch

  const result = await submitExport('dentry-uuid-1', 'corp-tok', 'union-1')
  assert.equal(result.taskId, 'task-001')
  assert.equal(fetchedUrl, 'https://api.dingtalk.com/v2.0/doc/me/export/submit')
  assert.deepEqual(JSON.parse(fetchedBody), {
    dentryUuid: 'dentry-uuid-1',
    targetFormat: 'markdown',
    operatorId: 'union-1',
  })
  assert.equal(fetchedHeaders['x-acs-dingtalk-access-token'], 'corp-tok')
})

test('submitExport 失败时抛错', async () => {
  globalThis.fetch = (async () => ({
    ok: false,
    status: 403,
    statusText: 'Forbidden',
    text: async () => 'denied',
  })) as unknown as typeof globalThis.fetch
  await assert.rejects(submitExport('x', 'y', 'z'), /提交钉钉文档导出失败/)
})

test('queryExportTask 正确解析 status 和 downloadUrl', async () => {
  let fetchedUrl = ''
  globalThis.fetch = (async (url: string) => {
    fetchedUrl = url
    return {
      ok: true,
      json: async () => ({ status: 'success', downloadUrl: 'https://oss.test/file.md' }),
    }
  }) as unknown as typeof globalThis.fetch

  const result = await queryExportTask('task-1', 'corp-tok', 'union-1')
  assert.equal(result.status, 'success')
  assert.equal(result.downloadUrl, 'https://oss.test/file.md')
  assert.ok(fetchedUrl.includes('taskId=task-1'))
  assert.ok(fetchedUrl.includes('operatorId=union-1'))
})

test('downloadDoc 返回文本内容', async () => {
  globalThis.fetch = (async () => ({
    ok: true,
    text: async () => '# Hello\n\nWorld',
  })) as unknown as typeof globalThis.fetch

  const result = await downloadDoc('https://oss.test/file.md')
  assert.equal(result, '# Hello\n\nWorld')
})

test('resolveDentryUuid 正确解析 dentryId+spaceId → dentryUuid', async () => {
  let fetchedUrl = ''
  globalThis.fetch = (async (url: string) => {
    fetchedUrl = url
    return {
      ok: true,
      json: async () => ({ dentryUuid: 'uuid-abc', dentryId: 'did1', spaceId: 'sid1' }),
    }
  }) as unknown as typeof globalThis.fetch

  const result = await resolveDentryUuid('did1', 'sid1', 'corp-tok', 'union-1')
  assert.equal(result, 'uuid-abc')
  assert.ok(fetchedUrl.includes('/dentries/did1/queryDentryUuid'))
  assert.ok(fetchedUrl.includes('spaceId=sid1'))
  assert.ok(fetchedUrl.includes('operatorId=union-1'))
})

test('resolveDentryUuid 失败时抛错', async () => {
  globalThis.fetch = (async () => ({
    ok: false,
    status: 404,
    statusText: 'Not Found',
    text: async () => 'documentNotExist',
  })) as unknown as typeof globalThis.fetch
  await assert.rejects(resolveDentryUuid('x', 'y', 'z', 'w'), /获取 dentryUuid 失败/)
})

test('resolveDentryUuidByIdOrUrl 支持完整编辑 URL 与 docKey 解析', async () => {
  let fetchedUrl = ''
  let fetchedToken = ''
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    fetchedUrl = url
    fetchedToken = (init?.headers as Record<string, string>)['x-acs-dingtalk-access-token']
    return {
      ok: true,
      json: async () => ({ dentryUuid: 'FakeUuid0123456789abcdefghij0123' }),
    }
  }) as unknown as typeof globalThis.fetch

  const editUrl =
    'https://alidocs.dingtalk.com/document/edit?docKey=FakeDocKey000001&dentryKey=FakeDentryKey001&type=d'
  const uuid = await resolveDentryUuidByIdOrUrl(editUrl, 'corp-tok', 'union-1')
  assert.equal(uuid, 'FakeUuid0123456789abcdefghij0123')
  assert.equal(fetchedToken, 'corp-tok')
  const parsed = new URL(fetchedUrl)
  assert.equal(parsed.pathname, '/v2.0/doc/documents/queryDentryUuid')
  assert.equal(parsed.searchParams.get('idOrUrl'), editUrl)
  assert.equal(parsed.searchParams.get('operatorId'), 'union-1')
})

test('resolveDentryUuidByIdOrUrl 失败或缺少 dentryUuid 时抛错', async () => {
  globalThis.fetch = (async () => ({
    ok: false,
    status: 400,
    statusText: 'Bad Request',
    text: async () => 'paramError',
  })) as unknown as typeof globalThis.fetch
  await assert.rejects(
    resolveDentryUuidByIdOrUrl('bad-key', 'corp', 'union'),
    /通过链接\/标识获取 dentryUuid 失败：400/,
  )

  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({}),
  })) as unknown as typeof globalThis.fetch
  await assert.rejects(
    resolveDentryUuidByIdOrUrl('empty-key', 'corp', 'union'),
    /响应缺少 dentryUuid/,
  )
})

test('resolveDocDentryUuid 对 /nodes/{id} 链接直接本地提取不发网络请求', async () => {
  let fetchCalled = false
  globalThis.fetch = (async () => {
    fetchCalled = true
    throw new Error('should not fetch')
  }) as unknown as typeof globalThis.fetch

  const uuid = await resolveDocDentryUuid(
    'https://alidocs.dingtalk.com/i/nodes/FakeUuid0123456789abcdefghij0123?utm_scene=team_space',
  )
  assert.equal(uuid, 'FakeUuid0123456789abcdefghij0123')
  assert.equal(fetchCalled, false)
})

test('resolveDentryId 正确解析 dentryUuid → spaceId+dentryId', async () => {
  let fetchedUrl = ''
  globalThis.fetch = (async (url: string) => {
    fetchedUrl = url
    return {
      ok: true,
      json: async () => ({ dentryUuid: 'uuid-abc', dentryId: 'did1', spaceId: 'sid1' }),
    }
  }) as unknown as typeof globalThis.fetch

  const result = await resolveDentryId('uuid-abc', 'corp-tok', 'union-1')
  assert.deepEqual(result, { spaceId: 'sid1', dentryId: 'did1' })
  assert.ok(fetchedUrl.includes('/dentries/uuid-abc/queryDentryId'))
  assert.ok(fetchedUrl.includes('operatorId=union-1'))
})

test('cleanHtmlTags 剥离 span 标签保留内容', () => {
  const input =
    '<span style="color: rgb(73, 73, 73); background-color: rgb(237, 246, 232);">**脚本安装**</span>'
  const result = cleanHtmlTags(input)
  assert.equal(result, '**脚本安装**')
})

test('cleanHtmlTags 处理 br 和多余空行', () => {
  const input = 'line1<br>line2\n\n\n\nline3'
  const result = cleanHtmlTags(input)
  assert.equal(result, 'line1\nline2\n\nline3')
})

test('cleanHtmlTags 保留 Markdown 表格和链接', () => {
  const input =
    '| <span style="color: rgb(73, 73, 73);">10.0.0.186</span> | <span style="color: rgb(73, 73, 73);">3306</span> |\n' +
    '|---|---|\n' +
    '[install_mysql.sh](https://example.com/file.sh)'
  const result = cleanHtmlTags(input)
  assert.ok(result.includes('| 10.0.0.186 | 3306 |'))
  assert.ok(result.includes('[install_mysql.sh](https://example.com/file.sh)'))
  assert.ok(!result.includes('<span'))
})

test('cleanHtmlTags 将 HTML img 标签转为 Markdown 图片语法而非删除', () => {
  const input =
    '<p>说明：<img src="https://oss.dingtalk.test/a.png?k=1&amp;s=2" alt="架构图" width="500" /></p>'
  const result = cleanHtmlTags(input)
  assert.equal(result, '说明：![架构图](https://oss.dingtalk.test/a.png?k=1&s=2)')
})
