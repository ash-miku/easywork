import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  parseFigmaUrl,
  extractNodeIdFromHash,
  dumpFigmaArtifacts,
  buildTsxSource,
  toComponentName,
  loadFigmaNodeTree,
  figmaToCode,
} from './figmaToCode'
import { simplifyTree, type SimplifiedNode } from '../utils/figmaSimplify'
import { serializeTree, type SerializeResult } from '../utils/figmaJsxSerializer'
import { isMediaResult } from '../utils/imageFetch'

type FigmaRequestFn = (typeof import('@easywork/figma'))['request']

const NODE_TREE = { nodes: { '10:20': { document: { id: '10:20', name: 'n', type: 'FRAME' } } } }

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

test('dumpFigmaArtifacts 落盘 figma-tree / figma-code.tsx / figma-meta 到 figma-out/，返回路径', () => {
  const taskDir = mkdtempSync(join(tmpdir(), 'figma-dump-'))
  const nodeId = '781:21071'
  const simplified: SimplifiedNode = {
    id: '781:21071',
    name: '测试节点',
    type: 'CANVAS',
  }
  const code: SerializeResult = {
    tsx: '<div>hi</div>',
    imports: ["import { Flex } from 'antd'"],
    unresolved: [],
  }
  const meta = { figmaName: '测试节点' }

  const { tsxArtifact, metaArtifact, treeArtifact } = dumpFigmaArtifacts(
    taskDir,
    nodeId,
    simplified,
    code,
    meta,
    'TestNode',
  )

  assert.equal(tsxArtifact, join(taskDir, 'figma-out', 'figma-code-781-21071.tsx'))
  assert.equal(metaArtifact, join(taskDir, 'figma-out', 'figma-meta-781-21071.json'))
  assert.equal(treeArtifact, join(taskDir, 'figma-out', 'figma-tree-781-21071.json'))
  assert.ok(existsSync(treeArtifact), `应存在 ${treeArtifact}`)
  assert.ok(existsSync(tsxArtifact), `应存在 ${tsxArtifact}`)
  assert.ok(existsSync(metaArtifact), `应存在 ${metaArtifact}`)
  assert.deepEqual(JSON.parse(readFileSync(treeArtifact, 'utf8')), simplified)
  const tsxContent = readFileSync(tsxArtifact, 'utf8')
  assert.match(tsxContent, /import \{ Flex \} from 'antd'/)
  assert.match(tsxContent, /export default function TestNode\(\)/)
  assert.match(tsxContent, /<div>hi<\/div>/)
  const metaJson = JSON.parse(readFileSync(metaArtifact, 'utf8')) as Record<string, unknown>
  assert.equal(metaJson.componentName, 'TestNode')
  assert.deepEqual(metaJson.unresolved, [])
  assert.deepEqual(metaJson.meta, meta)
})

test('dumpFigmaArtifacts 多设计稿按 nodeId 区分不覆盖', () => {
  const taskDir = mkdtempSync(join(tmpdir(), 'figma-dump-'))
  const a: SimplifiedNode = { id: '1:1', name: 'A', type: 'FRAME' }
  const b: SimplifiedNode = { id: '2:2', name: 'B', type: 'FRAME' }
  const code: SerializeResult = { tsx: '<div />', imports: [], unresolved: [] }

  dumpFigmaArtifacts(taskDir, '1:1', a, code, {}, 'CompA')
  dumpFigmaArtifacts(taskDir, '2:2', b, code, {}, 'CompB')

  const treeA = JSON.parse(
    readFileSync(join(taskDir, 'figma-out', 'figma-tree-1-1.json'), 'utf8'),
  ) as SimplifiedNode
  const treeB = JSON.parse(
    readFileSync(join(taskDir, 'figma-out', 'figma-tree-2-2.json'), 'utf8'),
  ) as SimplifiedNode
  assert.equal(treeA.name, 'A')
  assert.equal(treeB.name, 'B')
  // tsx 文件同样按 nodeId 区分
  assert.ok(existsSync(join(taskDir, 'figma-out', 'figma-code-1-1.tsx')))
  assert.ok(existsSync(join(taskDir, 'figma-out', 'figma-code-2-2.tsx')))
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

test('loadFigmaNodeTree 缓存命中时不请求 API，返回 document + taskDir', async () => {
  const [root, restore] = withProjectRoot()
  try {
    const taskDir = join(root, '.yunqudev', 'workflow', 't1')
    mkdirSync(join(taskDir, '.meta', 'figma'), { recursive: true })
    writeFileSync(join(taskDir, '.meta', 'figma', '10-20.figma.json'), JSON.stringify(NODE_TREE))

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
    assert.equal(r.taskDir, taskDir)
  } finally {
    restore()
  }
})

test('loadFigmaNodeTree 兜底 API：按 figma-links.json 定位任务目录，回写原始响应并放大超时', async () => {
  const [root, restore] = withProjectRoot()
  try {
    const taskDir = join(root, '.yunqudev', 'workflow', 't1')
    mkdirSync(taskDir, { recursive: true })
    writeFileSync(
      join(taskDir, 'figma-links.json'),
      JSON.stringify([{ rawUrl: 'u', fileKey: 'fileA', nodeId: '10:20', usage: 'design' }]),
    )

    const seen: { path?: string; timeout?: number } = {}
    const fetcher = (async (path: string, opts?: { timeout?: number }) => {
      seen.path = path
      seen.timeout = opts?.timeout
      return NODE_TREE
    }) as unknown as FigmaRequestFn

    const r = await loadFigmaNodeTree(
      'https://www.figma.com/design/fileA/P?node-id=10-20',
      'fileA',
      '10:20',
      fetcher,
    )
    assert.equal(seen.path, '/files/fileA/nodes')
    assert.equal(seen.timeout, 180000)
    assert.equal(r.taskDir, taskDir)
    const cached = JSON.parse(
      readFileSync(join(taskDir, '.meta', 'figma', '10-20.figma.json'), 'utf8'),
    )
    assert.deepEqual(cached, NODE_TREE)
    assert.equal((r.document as { name?: string })?.name, 'n')
  } finally {
    restore()
  }
})

test('loadFigmaNodeTree 缓存回写优先 YUNQUDEV_TASK_DIR 环境变量（devFlow 注入）', async () => {
  const [root, restore] = withProjectRoot()
  try {
    const envDir = join(root, 'env-task')
    mkdirSync(envDir, { recursive: true })
    process.env.YUNQUDEV_TASK_DIR = envDir
    // workflow 下另一任务也命中 figma-links.json，验证 env 优先于扫描
    const other = join(root, '.yunqudev', 'workflow', 'other')
    mkdirSync(other, { recursive: true })
    writeFileSync(
      join(other, 'figma-links.json'),
      JSON.stringify([{ rawUrl: 'u', fileKey: 'fileA', nodeId: '10:20', usage: 'design' }]),
    )

    const fetcher = (async () => NODE_TREE) as unknown as FigmaRequestFn
    const r = await loadFigmaNodeTree(
      'https://www.figma.com/design/fileA/P?node-id=10-20',
      'fileA',
      '10:20',
      fetcher,
    )
    assert.equal(r.taskDir, envDir)
    assert.ok(existsSync(join(envDir, '.meta', 'figma', '10-20.figma.json')))
  } finally {
    restore()
  }
})

test('loadFigmaNodeTree 未定位到任务目录时兜底 API 不回写、不返回 taskDir', async () => {
  const [, restore] = withProjectRoot()
  try {
    const fetcher = (async () => NODE_TREE) as unknown as FigmaRequestFn
    const r = await loadFigmaNodeTree(
      'https://www.figma.com/design/fileA/P?node-id=10-20',
      'fileA',
      '10:20',
      fetcher,
    )
    assert.equal(r.taskDir, undefined)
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
      type: 'RECTANGLE',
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
      if (path === '/files/fileA/nodes') {
        return {
          nodes: {
            '10:20': {
              document: {
                id: '10:20',
                name: 'HeroCard',
                type: 'RECTANGLE',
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
      const data = res.data as { tsxSource: string; meta: { imageAssets?: Record<string, string> } }
      assert.match(data.tsxSource, /<img src="https:\/\/figma\.test\/hero\.png"/)
      assert.equal(data.meta.imageAssets?.['ref-hero'], 'https://figma.test/hero.png')
    }
  } finally {
    restore()
  }
})
