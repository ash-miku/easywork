import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRtfValueToken, extractRtfAttachments, downloadRtfAttachments } from './rtfAttachments'

const SIGNED_URL =
  'https://tbc-file.oss-cn-hangzhou-internal.aliyuncs.com/objects/xxx/spec.json?Expires=1&fileName%2A%3DUTF-8%27%27%E9%9C%80%E6%B1%82.json'

/** 构造 mock fetch：按 URL 前缀返回字节或 HTTP 失败。 */
const mockFetch =
  (failOn?: string): typeof fetch =>
  async (url) => {
    if (failOn && String(url).includes(failOn)) {
      return { ok: false, status: 403, arrayBuffer: async () => new ArrayBuffer(0) } as Response
    }
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => new TextEncoder().encode('hello').buffer,
    } as Response
  }

test('parseRtfValueToken：解析 JSON 字符串', () => {
  const token = JSON.stringify({ html: '<article>x</article>', attachments: { '/a.png': 'u1' } })
  assert.deepEqual(parseRtfValueToken(token), {
    html: '<article>x</article>',
    attachments: { '/a.png': 'u1' },
  })
})

test('parseRtfValueToken：对象直传与二次 JSON 编码的 attachments', () => {
  // 对象直传（渲染接口已解析形态）
  assert.deepEqual(parseRtfValueToken({ html: '', attachments: { '/b.docx': 'u2' } }), {
    html: '',
    attachments: { '/b.docx': 'u2' },
  })
  // attachments 二次 JSON 编码（rtfValueToken 字符串内的字符串形态）
  const token = JSON.stringify({ html: '', attachments: JSON.stringify({ '/b.docx': 'u2' }) })
  assert.deepEqual(parseRtfValueToken(token), { html: '', attachments: { '/b.docx': 'u2' } })
})

test('parseRtfValueToken：非法/空返回 null', () => {
  assert.equal(parseRtfValueToken(null), null)
  assert.equal(parseRtfValueToken(''), null)
  assert.equal(parseRtfValueToken('not-json'), null)
})

test('extractRtfAttachments：内网地址转公网、fileName* 提取原始文件名', () => {
  const items = extractRtfAttachments({ 'objects/xxx/spec.json': SIGNED_URL })
  assert.equal(items.length, 1)
  assert.equal(items[0]!.localName, '需求.json')
  assert.ok(items[0]!.downloadUrl.includes('.aliyuncs.com'))
  assert.ok(!items[0]!.downloadUrl.includes('-internal.aliyuncs.com'))
})

test('extractRtfAttachments：无 fileName* 时取 key basename，无名兜底序号，重名保留期望名', () => {
  const items = extractRtfAttachments({
    '/d1/设计稿.png': 'https://oss.example.com/d1/设计稿.png?sig=1',
    '/d2/设计稿.png': 'https://oss.example.com/d2/设计稿.png?sig=2',
    '/d3/': 'https://oss.example.com/x?sig=3',
  })
  assert.deepEqual(
    items.map((i) => i.localName),
    ['设计稿.png', '设计稿.png', 'attachment-3'],
  )
})

test('downloadRtfAttachments：落盘文件内容与字节数正确', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rtf-att-'))
  try {
    const token = JSON.stringify({ html: '', attachments: { '/a/需求.json': SIGNED_URL } })
    const report = await downloadRtfAttachments({ rtfValueToken: token }, dir, mockFetch())
    assert.equal(report.failed.length, 0)
    assert.equal(report.downloaded.length, 1)
    assert.equal(report.downloaded[0]!.bytes, 5)
    assert.equal(readFileSync(report.downloaded[0]!.file, 'utf8'), 'hello')
    assert.ok(report.downloaded[0]!.file.includes('需求.json'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('downloadRtfAttachments：单个失败进 failed 不阻断其余', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rtf-att-'))
  try {
    const token = JSON.stringify({
      html: '',
      attachments: {
        '/a/ok.txt': 'https://oss.example.com/a/ok.txt?sig=1',
        '/a/bad.txt': 'https://oss.example.com/a/bad.txt?sig=2',
      },
    })
    const report = await downloadRtfAttachments({ rtfValueToken: token }, dir, mockFetch('bad.txt'))
    assert.equal(report.downloaded.length, 1)
    assert.deepEqual(report.failed, [{ file: 'bad.txt', reason: 'HTTP 403' }])
    assert.equal(readdirSync(dir).length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('downloadRtfAttachments：无附件/非法 token 返回空报告', async () => {
  const report = await downloadRtfAttachments({ rtfValueToken: 'not-json' }, '/tmp/never')
  assert.deepEqual(report, { downloaded: [], failed: [] })
})

test('downloadRtfAttachments：共享 usedNames 时跨调用不覆盖同名文件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rtf-att-'))
  try {
    const mkToken = (path: string) =>
      JSON.stringify({
        html: '',
        attachments: { [path]: `https://oss.example.com${path}?sig=1` },
      })
    const usedNames = new Set<string>()
    await downloadRtfAttachments(
      { rtfValueToken: mkToken('/a/image.png') },
      dir,
      mockFetch(),
      usedNames,
    )
    const r2 = await downloadRtfAttachments(
      { rtfValueToken: mkToken('/b/image.png') },
      dir,
      mockFetch(),
      usedNames,
    )
    assert.deepEqual(
      readdirSync(dir).sort(),
      ['image-1.png', 'image.png'],
      '第二次调用的同名文件必须改名落盘，不得覆盖',
    )
    assert.equal(r2.downloaded[0]!.file.includes('image-1.png'), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
