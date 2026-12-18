import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type { request } from '@easywork/figma'
import { collectAnnotations, figmaAnalyze, listFrameSummaries } from './figmaAnalyze'
import { join } from 'node:path'
import { readFileMetaCache } from '../utils/figmaCache'

type FigmaRequestFn = typeof request

/** 构造临时项目根（YQ_PROJECT_ROOT），返回还原函数。 */
function withProjectRoot(): () => void {
  const root = mkdtempSync(join(tmpdir(), 'figma-analyze-'))
  mkdirSync(join(root, '.git'), { recursive: true })
  const prev = process.env.YQ_PROJECT_ROOT
  process.env.YQ_PROJECT_ROOT = root
  return () => {
    if (prev === undefined) delete process.env.YQ_PROJECT_ROOT
    else process.env.YQ_PROJECT_ROOT = prev
    rmSync(root, { recursive: true, force: true })
  }
}

/** 构造 fetcher：/nodes 返回画布树，/meta 返回指定 folder_name。 */
function makeFetcher(folderName: string, canvas: Record<string, unknown>): FigmaRequestFn {
  return (async (path: string) => {
    if (path.includes('/meta')) return { file: { folder_name: folderName } }
    return {
      version: 'v1',
      lastModified: '2026-01-01T00:00:00Z',
      nodes: { '10:20': { document: canvas } },
    }
  }) as unknown as FigmaRequestFn
}

const PROTO_CANVAS = {
  id: '10:20',
  name: '原型画布',
  type: 'CANVAS',
  children: [
    {
      id: 'page1',
      name: '资产详情 - 元数据管理',
      type: 'FRAME',
      absoluteBoundingBox: { x: 100, y: 200, width: 800, height: 600 },
      annotations: [{ label: '删除数据库账号的筛选框，删除列表中数据库账号列' }, { label: '' }],
      children: [
        {
          id: 'row1',
          name: 'Table Row',
          type: 'FRAME',
          annotations: [{ label: '删除操作中"隐藏"功能。该功能由权限配置承担' }],
        },
      ],
    },
  ],
}

test('collectAnnotations 提取子树全部非空注释，附父链与坐标', () => {
  const out = collectAnnotations(PROTO_CANVAS)
  assert.equal(out.length, 2)
  assert.equal(out[0]!.label, '删除数据库账号的筛选框，删除列表中数据库账号列')
  assert.deepEqual(out[0]!.parentChain, ['原型画布', '资产详情 - 元数据管理'])
  assert.equal(out[0]!.nodeId, 'page1')
  assert.equal(out[0]!.box?.x, 100)
  assert.equal(out[1]!.nodeName, 'Table Row')
})

test('figmaAnalyze 原型链接：type=prototype，annotations + summary 说明直接返回', async () => {
  const restore = withProjectRoot()
  try {
    const fetcher = makeFetcher('QueryX-原型', PROTO_CANVAS)
    const r = await figmaAnalyze(
      { url: 'https://www.figma.com/design/fileP/P?node-id=10-20' },
      fetcher,
    )
    assert.equal(r.type, 'prototype')
    assert.equal(r.folderName, 'QueryX-原型')
    assert.equal(r.annotations.length, 2)
    assert.deepEqual(r.frames, [])
    assert.equal('artifacts' in r, false)
    assert.match(r.summary!, /# 原型需求说明 — 原型画布/)
    assert.match(r.summary!, /删除数据库账号的筛选框/)
    assert.match(r.summary!, /权限配置承担/)
    assert.match(r.summary!, /来源：https:\/\/www\.figma\.com\/design\/fileP/)
  } finally {
    restore()
  }
})

test('figmaAnalyze 设计稿链接：type=design，画板摘要直接返回', async () => {
  const restore = withProjectRoot()
  try {
    const canvas = {
      id: '10:20',
      name: '设计画布',
      type: 'CANVAS',
      children: [
        {
          id: 'f1',
          name: 'List View',
          type: 'FRAME',
          absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
          children: [
            { id: 't1', type: 'TEXT', characters: '数据治理概览' },
            { id: 'r1', type: 'RECTANGLE' },
          ],
        },
        { id: 'shot', name: '截图', type: 'RECTANGLE', visible: false },
      ],
    }
    const r = await figmaAnalyze(
      { url: 'https://www.figma.com/design/fileD/P?node-id=10-20' },
      makeFetcher('QueryX-设计稿', canvas),
    )
    assert.equal(r.type, 'design')
    assert.equal(r.folderName, 'QueryX-设计稿')
    assert.equal(r.frames.length, 1) // 不可见 RECTANGLE 被过滤
    assert.deepEqual(r.annotations, [])
    assert.equal(r.frames[0]!.name, 'List View')
    assert.equal(r.frames[0]!.childTypes['TEXT'], 1)
    assert.deepEqual(r.frames[0]!.texts, ['数据治理概览'])
    assert.equal('artifacts' in r, false)
    assert.equal(r.summary, undefined)
    assert.equal(readFileMetaCache('fileD')?.folderName, 'QueryX-设计稿')
  } finally {
    restore()
  }
})

test('listFrameSummaries：FRAME 根节点只含自身', () => {
  const frame = { id: 'f9', name: '单画板', type: 'FRAME', children: [{ id: 't', type: 'TEXT' }] }
  const out = listFrameSummaries(frame)
  assert.equal(out.length, 1)
  assert.equal(out[0]!.id, 'f9')
})
