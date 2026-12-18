import { test } from 'node:test'
import assert from 'node:assert/strict'
import { figmaExportImage } from '../src/cli/scripts/figmaExportImage'
import type { request } from '@easywork/figma'

type FigmaRequestFn = typeof request

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47])

/** 构造 fetcher + download：/images 返回 S3 链接，download 返回 PNG 字节。 */
function makeMocks(opts?: { links?: Record<string, string | null>; downloadOk?: boolean }) {
  let apiCalls = 0
  let downloads = 0
  const fetcher = (async () => {
    apiCalls++
    return { images: opts?.links ?? { '10:20': 'https://s3.example/img.png' } }
  }) as unknown as FigmaRequestFn
  const download = (async () => {
    downloads++
    if (opts?.downloadOk === false) return { ok: false, status: 403 }
    return {
      ok: true,
      arrayBuffer: async () =>
        PNG_BYTES.buffer.slice(PNG_BYTES.byteOffset, PNG_BYTES.byteOffset + PNG_BYTES.length),
    }
  }) as unknown as typeof fetch
  const counts = () => ({ apiCalls, downloads })
  return { fetcher, download, counts }
}

test('figmaExportImage 首次导出：调 API 下载并返回 base64 内容', async () => {
  const { fetcher, download, counts } = makeMocks()
  const r = await figmaExportImage(
    { url: 'https://www.figma.com/design/fileK/P?node-id=10-20', nodeIds: ['10:20'] },
    fetcher,
    download,
  )
  assert.equal(r.images[0]!.nodeId, '10:20')
  assert.equal(r.images[0]!.mimeType, 'image/png')
  assert.equal(Buffer.from(r.images[0]!.dataBase64!, 'base64').toString('hex'), '89504e47')
  assert.equal(r.images[0]!.error, undefined)
  assert.equal(counts().apiCalls, 1)
  assert.equal(counts().downloads, 1)
})

test('figmaExportImage jpg 格式映射 image/jpeg；横线 nodeId 归一为冒号', async () => {
  const { fetcher, download } = makeMocks({ links: { '30:40': 'https://s3.example/i.jpg' } })
  const r = await figmaExportImage(
    { fileKey: 'fileJ', nodeIds: ['30-40'], format: 'jpg' },
    fetcher,
    download,
  )
  assert.equal(r.images[0]!.nodeId, '30:40')
  assert.equal(r.images[0]!.mimeType, 'image/jpeg')
})

test('figmaExportImage Figma 未返回链接（不可渲染/无权限）→ 该节点标注 error，不整体失败', async () => {
  const { fetcher, download } = makeMocks({ links: { '10:20': null } })
  const r = await figmaExportImage({ fileKey: 'fileK', nodeIds: ['10:20'] }, fetcher, download)
  assert.equal(r.images[0]!.error, 'Figma 未返回图片链接（节点不可渲染或无权限）')
  assert.equal(r.images[0]!.dataBase64, undefined)
})

test('figmaExportImage 下载 HTTP 失败 → 标注 error', async () => {
  const { fetcher, download } = makeMocks({ downloadOk: false })
  const r = await figmaExportImage({ fileKey: 'fileK', nodeIds: ['10:20'] }, fetcher, download)
  assert.match(r.images[0]!.error!, /HTTP 403/)
})

test('figmaExportImage 参数校验：缺 url/fileKey 或 nodeIds 抛错', async () => {
  await assert.rejects(() => figmaExportImage({ nodeIds: ['1:1'] }), /必须传 url 或 fileKey/)
  await assert.rejects(() => figmaExportImage({ fileKey: 'k', nodeIds: [] }), /必须传 nodeIds/)
})
