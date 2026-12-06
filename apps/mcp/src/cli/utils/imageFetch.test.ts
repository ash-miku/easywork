import test from 'node:test'
import assert from 'node:assert/strict'
import {
  detectImageMime,
  detectImageMimeFromBuffer,
  extractImageUrls,
  fetchImagesBatch,
  withImages,
} from './imageFetch'
import { call } from '../../toolResult'

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const GIF_BYTES = Buffer.from('GIF89a\x01\x00', 'ascii')
const WEBP_BYTES = Buffer.from('RIFF\x10\x00\x00\x00WEBP', 'ascii')

test('detectImageMimeFromBuffer 按魔数识别 PNG / JPEG / GIF / WebP', () => {
  assert.equal(detectImageMimeFromBuffer(PNG_BYTES), 'image/png')
  assert.equal(detectImageMimeFromBuffer(JPEG_BYTES), 'image/jpeg')
  assert.equal(detectImageMimeFromBuffer(GIF_BYTES), 'image/gif')
  assert.equal(detectImageMimeFromBuffer(WEBP_BYTES), 'image/webp')
  assert.equal(detectImageMimeFromBuffer(Buffer.from('<html>login</html>')), null)
})

test('detectImageMime 拦截伪装成 .png URL 的 HTML 登录页响应', () => {
  const html = Buffer.from('<!DOCTYPE html><html><body>Sign in</body></html>')
  assert.equal(detectImageMime(html, 'text/html; charset=utf-8', 'https://gl/a.png'), null)
  assert.equal(detectImageMime(html, null, 'https://gl/a.png'), null)
})

test('extractImageUrls 提取 Markdown 与 HTML img 并保序去重且解码 &amp;', () => {
  const md = [
    '前文 ![图1](https://cdn.test/1.png?a=1&amp;b=2 "标题")',
    '中间 <img class="x" src="https://cdn.test/2.jpg?x=1&amp;y=2" alt="图2" />',
    '重复 ![图1-dup](https://cdn.test/1.png?a=1&b=2)',
    '相对路径 ![截图](/uploads/abc/shot.png)',
  ].join('\n')

  assert.deepEqual(extractImageUrls(md), [
    { url: 'https://cdn.test/1.png?a=1&b=2', alt: '图1' },
    { url: 'https://cdn.test/2.jpg?x=1&y=2', alt: '图2' },
    { url: '/uploads/abc/shot.png', alt: '截图' },
  ])
})

test('fetchImagesBatch 下载合法图片、降级失败项并执行上限裁剪', async () => {
  const mockFetch = (async (url: string) => {
    if (url.endsWith('ok.png')) {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Headers({ 'content-type': 'image/png' }),
        arrayBuffer: async () =>
          PNG_BYTES.buffer.slice(PNG_BYTES.byteOffset, PNG_BYTES.byteOffset + PNG_BYTES.byteLength),
      }
    }
    if (url.endsWith('html.png')) {
      const html = Buffer.from('<html>Sign in</html>')
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Headers({ 'content-type': 'text/html' }),
        arrayBuffer: async () =>
          html.buffer.slice(html.byteOffset, html.byteOffset + html.byteLength),
      }
    }
    return { ok: false, status: 404, statusText: 'Not Found', headers: new Headers() }
  }) as unknown as typeof fetch

  const { attachments, metas } = await fetchImagesBatch(
    [
      { url: 'https://img.test/ok.png', source: 'note', label: '任务截图' },
      { url: 'https://img.test/html.png', source: 'note' },
      { url: 'https://img.test/missing.png', source: 'note' },
    ],
    { maxImages: 2, fetcher: mockFetch },
  )

  assert.equal(attachments.length, 1)
  assert.equal(attachments[0]!.mimeType, 'image/png')
  assert.equal(attachments[0]!.data, PNG_BYTES.toString('base64'))
  assert.equal(metas.length, 3)
  assert.equal(metas[0]!.status, 'loaded')
  assert.equal(metas[0]!.index, 1)
  assert.equal(metas[1]!.status, 'failed')
  assert.equal(metas[2]!.status, 'skipped')
})

test('toolResult.call 将 MediaResult 展开为文本块 + 原生 MCP image 块', async () => {
  const res = await call(async () =>
    withImages({ id: 'OYUZ-1' }, [
      { data: PNG_BYTES.toString('base64'), mimeType: 'image/png', label: 'OYUZ-1 (note)' },
    ]),
  )
  assert.equal(res.content.length, 3)
  assert.equal(res.content[0]!.type, 'text')
  assert.deepEqual(JSON.parse((res.content[0] as { type: 'text'; text: string }).text), {
    ok: true,
    data: { id: 'OYUZ-1' },
  })
  assert.deepEqual(res.content[1], { type: 'text', text: '[图片 #1] OYUZ-1 (note)' })
  assert.deepEqual(res.content[2], {
    type: 'image',
    data: PNG_BYTES.toString('base64'),
    mimeType: 'image/png',
  })
})
