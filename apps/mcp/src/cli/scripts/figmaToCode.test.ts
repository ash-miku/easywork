import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  parseFigmaUrl,
  extractNodeIdFromHash,
  buildTsxSource,
  toComponentName,
  loadFigmaNodeTree,
  shouldSplitFrames,
  figmaToCode,
} from './figmaToCode'
import { simplifyTree } from '../utils/figmaSimplify'
import { serializeTree } from '../utils/figmaJsxSerializer'
import { isMediaResult } from '../utils/imageFetch'
import type { request } from '@easywork/figma'

type FigmaRequestFn = typeof request

const NODE_TREE = {
  version: 'v1',
  lastModified: '2026-01-01T00:00:00Z',
  nodes: { '10:20': { document: { id: '10:20', name: 'n', type: 'FRAME' } } },
}

/** 构造 mock fetcher：/nodes 返回 NODE_TREE，/meta 返回非原型文件夹。 */
function designFetcher(seen?: { paths: string[] }): FigmaRequestFn {
  return (async (path: string) => {
    seen?.paths.push(path)
    if (path === `/meta` || path.includes('/meta')) return { file: { folder_name: '设计稿' } }
    return NODE_TREE
  }) as unknown as FigmaRequestFn
}

/** 构造带 .git 的临时项目根，并设 YQ_PROJECT_ROOT；返回 [root, 还原函数]。 */
function withProjectRoot(): [string, () => void] {
  const root = mkdtempSync(join(tmpdir(), 'figma-node-tree-'))
  mkdirSync(join(root, '.git'), { recursive: true })
  const prevRoot = process.env.YQ_PROJECT_ROOT
  const prevTaskDir = process.env.YUNQUDEV_TASK_DIR
  process.env.YQ_PROJECT_ROOT = root
  delete process.env.YUNQUDEV_TASK_DIR
  return [
    root,
    () => {
      if (prevRoot === undefined) delete process.env.YQ_PROJECT_ROOT
      else process.env.YQ_PROJECT_ROOT = prevRoot
      if (prevTaskDir === undefined) delete process.env.YUNQUDEV_TASK_DIR
      else process.env.YUNQUDEV_TASK_DIR = prevTaskDir
      rmSync(root, { recursive: true, force: true })
    },
  ]
}

test('parseFigmaUrl 解析 design URL query node-id（- → :）', () => {
  const r = parseFigmaUrl('https://www.figma.com/design/abc123File/Title?node-id=857-27371')
  assert.equal(r.fileKey, 'abc123File')
  assert.equal(r.nodeId, '857:27371')
})

test('parseFigmaUrl 解析 hash 形式 #node-id=1-2', () => {
  const r = parseFigmaUrl('https://www.figma.com/design/THEKEY/Page#node-id=1-2')
  assert.equal(r.fileKey, 'THEKEY')
  assert.equal(r.nodeId, '1:2')
})

test('extractNodeIdFromHash 裸 id 串 / 空 / 无效', () => {
  assert.equal(extractNodeIdFromHash('5-9'), '5-9')
  assert.equal(extractNodeIdFromHash('#node-id=3-4'), '3-4')
  assert.equal(extractNodeIdFromHash(''), null)
  assert.equal(extractNodeIdFromHash('foobar'), null)
})

test('parseFigmaUrl 缺 node-id 抛错', () => {
  assert.throws(() => parseFigmaUrl('https://www.figma.com/design/KEY/Page'), /缺少 node-id/)
})

test('parseFigmaUrl 非 design 路径抛错', () => {
  assert.throws(
    () => parseFigmaUrl('https://www.figma.com/file/KEY/Page?node-id=1-2'),
    /path 格式非法/,
  )
})

test('toComponentName 把节点名转 PascalCase，过滤非法字符，空名/数字开头回退', () => {
  assert.equal(toComponentName('Detail Panel', '1-1'), 'DetailPanel')
  assert.equal(toComponentName('task-detail', '1-1'), 'TaskDetail')
  assert.equal(toComponentName('2Factor', '1-1'), 'Figma2Factor')
  assert.equal(toComponentName('!!!', '9-9'), 'FigmaComponent_9-9')
})

test('buildTsxSource 组装 import 块 + 函数组件包裹 jsx', () => {
  const src = buildTsxSource(["import { Flex } from 'antd'"], '<Flex />', 'MyComp')
  assert.match(src, /^import \{ Flex \} from 'antd'\n\n/)
  assert.match(
    src,
    /export default function MyComp\(\) \{[\s\S]*return \([\s\S]*<Flex \/>[\s\S]*\)\n\}\n$/,
  )
})

test('buildTsxSource 无 import 时省略头部，空 tsx 兜底 TODO 注释', () => {
  const src = buildTsxSource([], '', 'Empty')
  assert.doesNotMatch(src, /^import/)
  assert.match(src, /TODO: 根节点无可见内容/)
})

test('loadFigmaNodeTree 旧任务目录/旧文件名缓存不再读取（作废），走 API 兜底', async () => {
  const [root, restore] = withProjectRoot()
  try {
    const legacyFile = join(root, '.yunqudev', 'figma', 'fileA', '10-20.figma.json')
    mkdirSync(join(legacyFile, '..'), { recursive: true })
    writeFileSync(
      legacyFile,
      JSON.stringify({ nodes: { '10:20': { document: { id: '10:20', name: 'legacy' } } } }),
    )

    const r = await loadFigmaNodeTree(
      'https://www.figma.com/design/fileA/P?node-id=10-20',
      'fileA',
      '10:20',
      designFetcher(),
    )
    assert.equal((r.document as { name?: string })?.name, 'n')
    // 新缓存位置生效
    assert.ok(existsSync(join(root, '.yunqudev', 'figma', 'fileA', '10-20', 'tree.json')))
  } finally {
    restore()
  }
})

test('loadFigmaNodeTree 缓存命中（tree + file-meta 版本一致）不请求 API', async () => {
  const [root, restore] = withProjectRoot()
  try {
    const treeFile = join(root, '.yunqudev', 'figma', 'fileA', '10-20', 'tree.json')
    mkdirSync(join(treeFile, '..'), { recursive: true })
    writeFileSync(
      treeFile,
      JSON.stringify({
        version: 'v1',
        lastModified: '2026-01-01T00:00:00Z',
        data: NODE_TREE,
      }),
    )
    const metaFile = join(root, '.yunqudev', 'figma', 'fileA', 'file-meta.json')
    writeFileSync(
      metaFile,
      JSON.stringify({
        folderName: '设计稿',
        version: 'v1',
        lastModified: '2026-01-01T00:00:00Z',
        fetchedAt: Date.now(),
      }),
    )

    const failFetcher = (() => {
      throw new Error('不应请求 API')
    }) as unknown as FigmaRequestFn
    const r = await loadFigmaNodeTree(
      'https://www.figma.com/design/fileA/P?node-id=10-20',
      'fileA',
      '10:20',
      failFetcher,
    )
    assert.equal((r.document as { name?: string })?.name, 'n')
    assert.equal(r.components, undefined)
  } finally {
    restore()
  }
})

test('loadFigmaNodeTree 缓存缺失：请求 /nodes + /meta，回写两份缓存', async () => {
  const [root, restore] = withProjectRoot()
  try {
    const seen: string[] = []
    const fetcher = (async (path: string) => {
      seen.push(path)
      if (path.includes('/meta')) return { file: { folder_name: '设计稿' } }
      return NODE_TREE
    }) as unknown as FigmaRequestFn

    const r = await loadFigmaNodeTree(
      'https://www.figma.com/design/fileA/P?node-id=10-20',
      'fileA',
      '10:20',
      fetcher,
    )
    assert.ok(seen.includes('/files/fileA/nodes'), seen.join(','))
    assert.ok(seen.includes('/files/fileA/meta'), seen.join(','))
    const cacheFile = join(root, '.yunqudev', 'figma', 'fileA', '10-20', 'tree.json')
    assert.ok(existsSync(cacheFile), `应回写缓存 ${cacheFile}`)
    const cached = JSON.parse(readFileSync(cacheFile, 'utf8')) as { version?: string }
    assert.equal(cached.version, 'v1')
    assert.equal((r.document as { name?: string })?.name, 'n')
    assert.equal(
      (await import('../utils/figmaCache')).readFileMetaCache('fileA')?.folderName,
      '设计稿',
    )
  } finally {
    restore()
  }
})

test('loadFigmaNodeTree 原型文件夹硬拦截抛错', async () => {
  const [, restore] = withProjectRoot()
  try {
    const fetcher = (async (path: string) => {
      if (path.includes('/meta')) return { file: { folder_name: 'QueryX-原型' } }
      return NODE_TREE
    }) as unknown as FigmaRequestFn
    await assert.rejects(
      () =>
        loadFigmaNodeTree(
          'https://www.figma.com/design/fileA/P?node-id=10-20',
          'fileA',
          '10:20',
          fetcher,
        ),
      /属于原型.*figma_analyze/,
    )
  } finally {
    restore()
  }
})

test('loadFigmaNodeTree 无缓存时兜底 API 并返回 document', async () => {
  const [, restore] = withProjectRoot()
  try {
    const r = await loadFigmaNodeTree(
      'https://www.figma.com/design/fileA/P?node-id=10-20',
      'fileA',
      '10:20',
      designFetcher(),
    )
    assert.equal((r.document as { name?: string })?.name, 'n')
  } finally {
    restore()
  }
})

test('loadFigmaNodeTree TTL 过期：版本自洽但 meta 超信任窗口 → 拉核 API', async () => {
  const [root, restore] = withProjectRoot()
  try {
    const treeFile = join(root, '.yunqudev', 'figma', 'fileA', '10-20', 'tree.json')
    mkdirSync(join(treeFile, '..'), { recursive: true })
    writeFileSync(
      treeFile,
      JSON.stringify({
        version: 'v1',
        lastModified: '2026-01-01T00:00:00Z',
        data: NODE_TREE,
      }),
    )
    // 版本互相一致但 fetchedAt 已过 TTL 窗口
    writeFileSync(
      join(root, '.yunqudev', 'figma', 'fileA', 'file-meta.json'),
      JSON.stringify({
        folderName: '设计稿',
        version: 'v1',
        lastModified: '2026-01-01T00:00:00Z',
        fetchedAt: Date.now() - 60 * 60 * 1000 - 1000,
      }),
    )

    let called = 0
    const fetcher = (async (path: string) => {
      called++
      if (path.includes('/meta')) return { file: { folder_name: '设计稿' } }
      return NODE_TREE
    }) as unknown as FigmaRequestFn
    const r = await loadFigmaNodeTree(
      'https://www.figma.com/design/fileA/P?node-id=10-20',
      'fileA',
      '10:20',
      fetcher,
    )
    assert.equal(called > 0, true) // 必须核过 API
    assert.equal((r.document as { name?: string })?.name, 'n')
  } finally {
    restore()
  }
})

test('simplifyTree + serializeTree 将 IMAGE 填充节点转为 <img> 而非空白 <div>', () => {
  const simplified = simplifyTree(
    {
      id: '1:1',
      name: 'Banner',
      type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 320, height: 180 },
      fills: [{ type: 'IMAGE', imageRef: 'img-ref-001' }],
      cornerRadius: 8,
    },
    {},
  )
  assert.ok(simplified)
  assert.equal(simplified.imageRef, 'img-ref-001')

  const serialized = serializeTree(simplified, undefined, {
    'img-ref-001': 'https://figma-alpha.test/banner.png',
  })
  assert.equal(
    serialized.tsx,
    '<img src="https://figma-alpha.test/banner.png" alt="Banner" style={{ width: 320, height: 180, borderRadius: 8, objectFit: \'cover\' }} />',
  )
})

test('figmaToCode 默认拉取预览图与 IMAGE 资源，返回 MediaResult', async () => {
  const [, restore] = withProjectRoot()
  try {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
    const apiFetcher = (async (path: string) => {
      if (path === '/files/fileA/meta') {
        return { file: { folder_name: '设计稿' } }
      }
      if (path === '/files/fileA/nodes') {
        return {
          version: 'v1',
          lastModified: '2026-01-01T00:00:00Z',
          nodes: {
            '10:20': {
              document: {
                id: '10:20',
                name: 'HeroCard',
                type: 'FRAME',
                absoluteBoundingBox: { x: 0, y: 0, width: 200, height: 100 },
                fills: [{ type: 'IMAGE', imageRef: 'ref-hero' }],
              },
            },
          },
        }
      }
      if (path === '/files/fileA/images') {
        return { meta: { images: { 'ref-hero': 'https://figma.test/hero.png' } } }
      }
      if (path === '/images/fileA') {
        return { images: { '10:20': 'https://figma.test/preview.png' } }
      }
      throw new Error(`unexpected path: ${path}`)
    }) as unknown as FigmaRequestFn

    const imageFetcher = (async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'image/png' }),
      arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength),
    })) as unknown as typeof fetch

    const res = await figmaToCode('https://www.figma.com/design/fileA/Page?node-id=10-20', {
      fetcher: apiFetcher,
      imageFetcher,
    })

    assert.equal(isMediaResult(res), true)
    if (isMediaResult(res)) {
      assert.equal(res.images.length, 1)
      assert.equal(res.images[0]!.mimeType, 'image/png')
      const data = res.data as { tsx: string; meta: { imageAssets?: Record<string, string> } }
      assert.match(data.tsx, /<img src="https:\/\/figma\.test\/hero\.png"/)
      assert.equal(data.meta.imageAssets?.['ref-hero'], 'https://figma.test/hero.png')
    }
  } finally {
    restore()
  }
})

test('shouldSplitFrames：CANVAS/SECTION 或 ≥2 个 FRAME 时拆分，单 FRAME 不拆', () => {
  assert.equal(shouldSplitFrames({ type: 'CANVAS' }), true)
  assert.equal(shouldSplitFrames({ type: 'SECTION' }), true)
  assert.equal(
    shouldSplitFrames({
      type: 'FRAME',
      children: [{ type: 'FRAME' }, { type: 'FRAME' }],
    }),
    true,
  )
  assert.equal(
    shouldSplitFrames({
      type: 'FRAME',
      children: [{ type: 'FRAME' }],
    }),
    false,
  )
})

test('figmaToCode 画板拆分：CANVAS 拆成逐画板 tsx + meta，RECTANGLE 跳过并列入 skipped', async () => {
  const [root, restore] = withProjectRoot()
  try {
    const canvas = {
      id: '10:20',
      name: 'Page 1',
      type: 'CANVAS',
      children: [
        {
          id: 'f1',
          name: 'List View',
          type: 'FRAME',
          absoluteBoundingBox: { x: 0, y: 0, width: 1440, height: 842 },
          children: [
            {
              id: 'f1t',
              name: 'Title',
              type: 'TEXT',
              characters: '数据治理概览',
              absoluteBoundingBox: { x: 10, y: 10, width: 100, height: 20 },
            },
          ],
        },
        {
          id: 'f2',
          name: 'Empty State',
          type: 'FRAME',
          absoluteBoundingBox: { x: 1500, y: 0, width: 1440, height: 842 },
        },
        {
          id: 'shot1',
          name: '旧版截图',
          type: 'RECTANGLE',
          absoluteBoundingBox: { x: 3000, y: 0, width: 800, height: 600 },
        },
      ],
    }
    const cacheFile = join(root, '.yunqudev', 'figma', 'fileA', '10-20', 'tree.json')
    mkdirSync(join(cacheFile, '..'), { recursive: true })
    writeFileSync(
      cacheFile,
      JSON.stringify({
        version: 'v1',
        lastModified: '2026-01-01T00:00:00Z',
        data: { nodes: { '10:20': { document: canvas } } },
      }),
    )
    const metaFile = join(root, '.yunqudev', 'figma', 'fileA', 'file-meta.json')
    writeFileSync(
      metaFile,
      JSON.stringify({
        folderName: '设计稿',
        version: 'v1',
        lastModified: '2026-01-01T00:00:00Z',
        fetchedAt: Date.now(),
      }),
    )

    const failFetcher = (() => {
      throw new Error('不应请求 API')
    }) as unknown as FigmaRequestFn
    await loadFigmaNodeTree(
      'https://www.figma.com/design/fileA/P?node-id=10-20',
      'fileA',
      '10:20',
      failFetcher,
    )
    const r = (await figmaToCode('https://www.figma.com/design/fileA/P?node-id=10-20')) as {
      frames: { id: string; name: string }[]
      outputs: { frameId: string; tsx: string; meta: { componentName: string } }[]
      skipped?: { id: string; type: string }[]
    }
    assert.deepEqual(
      r.frames.map((f) => f.id),
      ['f1', 'f2'],
    )
    assert.equal(r.outputs.length, 2)
    assert.equal(r.skipped?.[0]?.type, 'RECTANGLE')
    // 逐画板产物以内容返回，不落盘
    assert.equal(r.outputs[0]!.frameId, 'f1')
    assert.match(r.outputs[0]!.tsx, /export default function ListView\(\)/)
    assert.match(r.outputs[0]!.tsx, /数据治理概览/)
    assert.equal(r.outputs[0]!.meta.componentName, 'ListView')
  } finally {
    restore()
  }
})

test('figmaToCode 单画板：返回 { tsx, meta, ir } 内容', async () => {
  const [root, restore] = withProjectRoot()
  try {
    const frame = {
      id: '10:20',
      name: 'Detail View',
      type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 300 },
      children: [
        {
          id: 't1',
          name: '标题',
          type: 'TEXT',
          characters: '数据治理概览',
          absoluteBoundingBox: { x: 10, y: 10, width: 100, height: 20 },
        },
      ],
    }
    const cacheFile = join(root, '.yunqudev', 'figma', 'fileB', '10-20', 'tree.json')
    mkdirSync(join(cacheFile, '..'), { recursive: true })
    writeFileSync(
      cacheFile,
      JSON.stringify({
        version: 'v1',
        lastModified: '2026-01-01T00:00:00Z',
        data: { nodes: { '10:20': { document: frame } } },
      }),
    )
    writeFileSync(
      join(root, '.yunqudev', 'figma', 'fileB', 'file-meta.json'),
      JSON.stringify({
        folderName: '设计稿',
        version: 'v1',
        lastModified: '2026-01-01T00:00:00Z',
        fetchedAt: Date.now(),
      }),
    )
    const r = (await figmaToCode('https://www.figma.com/design/fileB/P?node-id=10-20', {
      includePreview: false,
    })) as {
      tsx: string
      meta: { componentName: string; resolvedNodes: number; repeatGroups?: unknown }
      ir?: unknown
    }
    assert.match(r.tsx, /export default function DetailView\(\)/)
    assert.match(r.tsx, /数据治理概览/)
    assert.equal(r.meta.componentName, 'DetailView')
    assert.equal('metaFile' in r, false)
    assert.equal('tsxSource' in r, false)
  } finally {
    restore()
  }
})
