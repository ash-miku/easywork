import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  extractUrlFromInput,
  fetchDingtalkDoc,
  type DingtalkDocDeps,
  type FetchDingtalkDocPayload,
} from './dingtalkDoc'
import { isMediaResult } from '../utils/imageFetch'

const FAKE_UUID = 'FakeUuid0123456789abcdefghij0123'

function makeDeps(overrides: Partial<DingtalkDocDeps> = {}): {
  deps: DingtalkDocDeps
  calls: {
    resolve: string[]
    exportDoc: string[]
    downloadByUuid: string[]
    downloadByName: string[]
  }
} {
  const calls = {
    resolve: [] as string[],
    exportDoc: [] as string[],
    downloadByUuid: [] as string[],
    downloadByName: [] as string[],
  }
  const deps: DingtalkDocDeps = {
    resolveDocDentryUuid: async (urlOrKey) => {
      calls.resolve.push(urlOrKey)
      return FAKE_UUID
    },
    exportDocToMarkdown: async (uuid) => {
      calls.exportDoc.push(uuid)
      return `# Doc ${uuid}`
    },
    downloadFileByDentryUuid: async (uuid) => {
      calls.downloadByUuid.push(uuid)
      return Buffer.from('raw-file-content', 'utf8')
    },
    downloadFileByName: async (name) => {
      calls.downloadByName.push(name)
      return { name: `${name}.md`, buffer: Buffer.from(`# Search ${name}`, 'utf8') }
    },
    ...overrides,
  }
  return { deps, calls }
}

test('extractUrlFromInput 支持纯 URL 与带文案的分享链接并剥离尾部标点', () => {
  assert.equal(
    extractUrlFromInput(
      'https://alidocs.dingtalk.com/document/edit?docKey=FakeDocKey000001&dentryKey=FakeDentryKey001&type=d',
    ),
    'https://alidocs.dingtalk.com/document/edit?docKey=FakeDocKey000001&dentryKey=FakeDentryKey001&type=d',
  )
  assert.equal(
    extractUrlFromInput(
      '【钉钉文档】测试清单 https://alidocs.dingtalk.com/document/preview?dentryKey=FakeDentryKey001。',
    ),
    'https://alidocs.dingtalk.com/document/preview?dentryKey=FakeDentryKey001',
  )
  assert.equal(
    extractUrlFromInput(
      '请看（https://alidocs.dingtalk.com/document/edit?docKey=FakeDocKey000001）最新内容',
    ),
    'https://alidocs.dingtalk.com/document/edit?docKey=FakeDocKey000001',
  )
  assert.equal(extractUrlFromInput('需求文档名称'), null)
})

test('fetchDingtalkDoc 支持 document/edit 等非 nodes 链接自动换取 dentryUuid 导出', async () => {
  const { deps, calls } = makeDeps()
  const editUrl =
    'https://alidocs.dingtalk.com/document/edit?docKey=FakeDocKey000001&dentryKey=FakeDentryKey001&type=d'

  const res = (await fetchDingtalkDoc(
    editUrl,
    undefined,
    { includeImages: false },
    deps,
  )) as FetchDingtalkDocPayload

  assert.deepEqual(calls.resolve, [editUrl])
  assert.deepEqual(calls.exportDoc, [FAKE_UUID])
  assert.equal(res.fileName, `${FAKE_UUID}.md`)
  assert.equal(res.content, `# Doc ${FAKE_UUID}`)
})

test('fetchDingtalkDoc 支持从钉钉分享文案中自动提取链接并导出', async () => {
  const { deps, calls } = makeDeps()
  const res = (await fetchDingtalkDoc(
    '【钉钉文档】需求清单（https://alidocs.dingtalk.com/document/edit?docKey=FakeDocKey000001）',
    undefined,
    { includeImages: false },
    deps,
  )) as FetchDingtalkDocPayload

  assert.deepEqual(calls.resolve, [
    'https://alidocs.dingtalk.com/document/edit?docKey=FakeDocKey000001',
  ])
  assert.equal(res.content, `# Doc ${FAKE_UUID}`)
})

test('fetchDingtalkDoc 裸 32 位 dentryUuid 直接导出不调 resolveDocDentryUuid', async () => {
  const { deps, calls } = makeDeps()
  const res = (await fetchDingtalkDoc(
    FAKE_UUID,
    undefined,
    { includeImages: false },
    deps,
  )) as FetchDingtalkDocPayload

  assert.deepEqual(calls.resolve, [])
  assert.deepEqual(calls.exportDoc, [FAKE_UUID])
  assert.equal(res.content, `# Doc ${FAKE_UUID}`)
})

test('fetchDingtalkDoc 裸 16 位 docKey 先解析成功则直接导出；若非合法 Key 则降级按名搜索', async () => {
  const ok = makeDeps()
  const resOk = (await fetchDingtalkDoc(
    'FakeDocKey000001',
    undefined,
    { includeImages: false },
    ok.deps,
  )) as FetchDingtalkDocPayload
  assert.deepEqual(ok.calls.resolve, ['FakeDocKey000001'])
  assert.deepEqual(ok.calls.downloadByName, [])
  assert.equal(resOk.content, `# Doc ${FAKE_UUID}`)

  const fallback = makeDeps({
    resolveDocDentryUuid: async (key) => {
      fallback.calls.resolve.push(key)
      throw new Error('通过链接/标识获取 dentryUuid 失败：404 Not Found')
    },
  })
  const resFallback = (await fetchDingtalkDoc(
    'DesignSpecV2Doc1',
    undefined,
    { includeImages: false },
    fallback.deps,
  )) as FetchDingtalkDocPayload
  assert.deepEqual(fallback.calls.resolve, ['DesignSpecV2Doc1'])
  assert.deepEqual(fallback.calls.downloadByName, ['DesignSpecV2Doc1'])
  assert.equal(resFallback.content, '# Search DesignSpecV2Doc1')
})

test('fetchDingtalkDoc 裸 16 位遇未登录鉴权错误直接抛出不降级', async () => {
  const { deps, calls } = makeDeps({
    resolveDocDentryUuid: async () => {
      throw new Error('未登录钉钉。请调 dingtalk_login 工具。')
    },
  })
  await assert.rejects(
    fetchDingtalkDoc('FakeDocKey000001', undefined, { includeImages: false }, deps),
    /未登录钉钉/,
  )
  assert.deepEqual(calls.downloadByName, [])
})

test('fetchDingtalkDoc 链接指向钉盘上传文件时自动降级 OSS 下载并保留原生图片块', async () => {
  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  ])
  const { deps, calls } = makeDeps({
    exportDocToMarkdown: async () => {
      throw new Error('提交钉钉文档导出失败：400 Bad Request - operationNotSupported')
    },
    downloadFileByDentryUuid: async (uuid) => {
      calls.downloadByUuid.push(uuid)
      return pngBytes
    },
  })

  const res = await fetchDingtalkDoc(
    'https://alidocs.dingtalk.com/document/preview?dentryKey=FakeDentryKey001',
    undefined,
    { includeImages: true },
    deps,
  )

  assert.deepEqual(calls.downloadByUuid, [FAKE_UUID])
  assert.ok(isMediaResult(res))
  const payload = res.data as FetchDingtalkDocPayload
  assert.equal(payload.isImage, true)
  assert.equal(payload.mimeType, 'image/png')
  assert.equal(res.images.length, 1)
})

test('fetchDingtalkDoc 导出与 OSS 降级均失败时保留原始导出错误', async () => {
  const { deps } = makeDeps({
    exportDocToMarkdown: async () => {
      throw new Error('提交钉钉文档导出失败：403 Forbidden - permissionDenied')
    },
    downloadFileByDentryUuid: async () => {
      throw new Error('获取文件下载信息失败：403 Forbidden')
    },
  })

  await assert.rejects(
    fetchDingtalkDoc(FAKE_UUID, undefined, { includeImages: false }, deps),
    /提交钉钉文档导出失败：403 Forbidden - permissionDenied/,
  )
})
