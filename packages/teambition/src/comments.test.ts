import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  parseCommentContent,
  getTaskComments,
  getCommentFileDownloadInfos,
  downloadCommentAttachments,
  type TbTaskComment,
} from './comments'

/** 构造 activity/list 响应。 */
const activityPage = (items: Array<Record<string, unknown>>, pageToken?: string) => ({
  result: items,
  pageToken,
})

const okFetch =
  (failOn?: string): typeof fetch =>
  async (url) => {
    if (failOn && String(url).includes(failOn)) {
      return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) } as Response
    }
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => new TextEncoder().encode('data').buffer,
    } as Response
  }

test('parseCommentContent：解析正文/格式/附件/文件', () => {
  const raw = JSON.stringify({
    comment: '**MR**: http://x',
    renderMode: 'markdown',
    attachments: [],
    files: ['tok1'],
  })
  assert.deepEqual(parseCommentContent(raw), {
    comment: '**MR**: http://x',
    renderMode: 'markdown',
    attachments: [],
    files: ['tok1'],
  })
})

test('parseCommentContent：缺字段容错、非法返回 null', () => {
  assert.equal(parseCommentContent('not-json'), null)
  assert.equal(parseCommentContent(null), null)
  assert.deepEqual(parseCommentContent('{}'), {
    comment: '',
    renderMode: undefined,
    attachments: [],
    files: [],
  })
})

test('getTaskComments：自动翻页汇总并解析 content', async () => {
  const mk = (id: string, comment: string, files: string[] = []): Record<string, unknown> => ({
    id,
    creatorId: 'u1',
    createTime: '2026-12-15T00:00:00Z',
    content: JSON.stringify({ comment, renderMode: 'markdown', attachments: [], files }),
  })
  const paths: string[] = []
  const comments = await getTaskComments('task-1', {
    requestFn: async (path) => {
      paths.push(path)
      if (!path.includes('pageToken'))
        return activityPage([mk('c1', 'first', ['tok-a'])], 'tok-page2')
      return activityPage([mk('c2', 'second')])
    },
  })
  assert.equal(comments.length, 2)
  assert.equal(comments[0]!.content, 'first')
  assert.deepEqual(comments[0]!.files, ['tok-a'])
  assert.equal(comments[1]!.content, 'second')
  assert.equal(paths.length, 2)
  assert.ok(paths[0]!.includes('actions=comment'))
})

test('getTaskComments：content 非法 JSON 的条目跳过', async () => {
  const comments = await getTaskComments('task-1', {
    requestFn: async () =>
      activityPage([
        { id: 'c1', content: 'not-json' },
        { id: 'c2', content: JSON.stringify({ comment: 'ok' }) },
      ]),
  })
  assert.equal(comments.length, 1)
  assert.equal(comments[0]!.id, 'c2')
})

test('getCommentFileDownloadInfos：映射 work/query 返回', async () => {
  const items = await getCommentFileDownloadInfos(['tok1', 'tok2'], {
    requestFn: async () => ({
      code: 200,
      result: [
        { id: 'tok1', fileName: '需求.pdf', fileSize: 10, downloadUrl: 'https://oss/x?sig=1' },
        { id: 'tok2', downloadUrl: 'https://oss/y?sig=2' },
      ],
    }),
  })
  assert.equal(items.length, 2)
  assert.equal(items[0]!.fileName, '需求.pdf')
  assert.equal(items[1]!.localName, 'tok2')
})

test('downloadCommentAttachments：work 权限 403 时整批 skipped，富文本附件仍下载', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tb-comments-'))
  try {
    const requestFn = async () => ({
      code: 403,
      errorMessage: '没有调用该API的权限',
      accessDeniedDetail: { requiredScopes: ['tb-core:teambition:work:get'] },
    })
    const comments: TbTaskComment[] = [
      {
        id: 'c1',
        creatorId: 'u',
        createTime: 't',
        renderMode: 'markdown',
        content: 'x',
        attachments: [{ fileName: 'inline.png', downloadUrl: 'https://oss/inline.png' }],
        files: ['tok1'],
      },
    ]
    const report = await downloadCommentAttachments(comments, dir, {
      requestFn,
      fetchFn: okFetch(),
    })
    assert.deepEqual(report.files, { downloaded: [], failed: [] })
    assert.equal(report.skipped.length, 1)
    assert.ok(report.skipped[0]!.reason.includes('403'))
    assert.equal(report.inline.downloaded.length, 1)
    assert.equal(readFileSync(report.inline.downloaded[0]!.file, 'utf8'), 'data')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('downloadCommentAttachments：正常路径下载评论文件（重名防覆盖）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tb-comments-'))
  try {
    const comments: TbTaskComment[] = [
      {
        id: 'c1',
        creatorId: 'u',
        createTime: 't',
        content: 'x',
        attachments: [],
        files: ['tok1', 'tok2'],
      },
    ]
    const report = await downloadCommentAttachments(comments, dir, {
      requestFn: async () => ({
        code: 200,
        result: [
          { id: 'tok1', fileName: 'doc.pdf', downloadUrl: 'https://oss/a?sig=1' },
          { id: 'tok2', fileName: 'doc.pdf', downloadUrl: 'https://oss/b?sig=2' },
        ],
      }),
      fetchFn: okFetch(),
    })
    assert.equal(report.files.downloaded.length, 2)
    assert.ok(report.files.downloaded[0]!.file.includes('doc.pdf'))
    assert.ok(report.files.downloaded[1]!.file.includes('doc-1.pdf'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
