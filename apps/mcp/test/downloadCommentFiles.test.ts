/**
 * downloadCommentFiles 单测：依赖全注入，覆盖 fileToken 换链、内联附件直出、
 * 权限失败整批 skipped、未返回链接 skipped、参数校验。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { CommentFileDownloadItem, TbTaskComment } from '@easywork/teambition'
import { downloadCommentFiles } from '../src/cli/scripts/downloadCommentFiles'

/** 构造评论（缺省无附件）。 */
const comment = (over: Partial<TbTaskComment>): TbTaskComment => ({
  id: 'c1',
  creatorId: 'u1',
  createTime: '2026-12-21T00:00:00Z',
  content: 'x',
  attachments: [],
  files: [],
  ...over,
})

/** 缺省依赖：短编号 LTNQ-1 命中 task-1，评论与 work/query 可注入。 */
function makeDeps(comments: TbTaskComment[], workItems: CommentFileDownloadItem[] = []) {
  return {
    getDetail: async () => ({ result: [{ taskId: 'task-1' }] }),
    getComments: async () => comments,
    getDownloadInfos: async () => workItems,
  }
}

test('fileToken 换签名直链 + 富文本内联附件直出，内网地址转公网', async () => {
  const deps = makeDeps(
    [
      comment({
        id: 'c1',
        files: ['tok1', 'tok2'],
        attachments: [
          { fileName: '截图.png', downloadUrl: 'https://oss-internal.aliyuncs.com/b/x?sig=1' },
        ],
      }),
      comment({ id: 'c2', creatorId: 'u2' }),
    ],
    [
      {
        id: 'tok1',
        fileName: '日志.log',
        fileSize: 10,
        localName: '日志.log',
        downloadUrl: 'https://oss/a?sig=1',
      },
      {
        id: 'tok2',
        fileName: '设计稿.pdf',
        localName: '设计稿.pdf',
        downloadUrl: 'https://oss-internal.aliyuncs.com/b/y?sig=2',
      },
    ],
  )
  const r = await downloadCommentFiles({ task: 'LTNQ-1' }, deps)

  assert.equal(r.taskId, 'task-1')
  assert.equal(r.commentCount, 2)
  assert.equal(r.files.length, 3)
  assert.deepEqual(r.files[0], {
    name: '日志.log',
    url: 'https://oss/a?sig=1',
    source: 'file',
    commentId: 'c1',
    creatorId: 'u1',
  })
  // 内网 endpoint 转公网
  assert.equal(r.files[1]!.url, 'https://oss.aliyuncs.com/b/y?sig=2')
  assert.deepEqual(r.files[2], {
    name: '截图.png',
    url: 'https://oss.aliyuncs.com/b/x?sig=1',
    source: 'inline',
    commentId: 'c1',
    creatorId: 'u1',
  })
  assert.deepEqual(r.skipped, [])
})

test('work/query 权限 403 → fileToken 整批 skipped 带原因，内联附件仍返回', async () => {
  const deps = {
    ...makeDeps([
      comment({
        files: ['tok1'],
        attachments: [{ fileName: 'inline.png', downloadUrl: 'https://oss/i.png' }],
      }),
    ]),
    getDownloadInfos: async () => {
      throw new Error('获取文件下载信息失败（HTTP 403）：没有调用该API的权限')
    },
  }
  const r = await downloadCommentFiles({ task: 'LTNQ-1' }, deps)

  assert.equal(r.files.length, 1)
  assert.equal(r.files[0]!.source, 'inline')
  assert.equal(r.skipped.length, 1)
  assert.equal(r.skipped[0]!.file, 'tok1')
  assert.match(r.skipped[0]!.reason, /403/)
})

test('接口未返回链接的 token / 缺 downloadUrl 的内联附件 → skipped，不静默丢失', async () => {
  const deps = makeDeps(
    [
      comment({
        files: ['tok-miss'],
        attachments: [{ fileName: '无链.txt' }, 'str-entry'],
      }),
    ],
    [],
  )
  const r = await downloadCommentFiles({ task: 'LTNQ-1' }, deps)

  assert.deepEqual(r.files, [])
  assert.deepEqual(r.skipped, [
    { file: 'tok-miss', reason: '接口未返回该文件的下载链接' },
    { file: 'c1:无链.txt', reason: '内联附件缺少 downloadUrl，无法换取直链' },
  ])
})

test('无附件评论 → 空列表不报错；缺 task 参数抛错', async () => {
  const r = await downloadCommentFiles({ task: 'LTNQ-1' }, makeDeps([comment({})]))
  assert.deepEqual(r.files, [])
  assert.deepEqual(r.skipped, [])

  await assert.rejects(() => downloadCommentFiles({ task: ' ' }), /缺少必填参数：task/)
})
