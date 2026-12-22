import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getTaskCommentsForTask } from './getTaskComments'
import type { TbTaskComment } from '@easywork/teambition'

const comment = (over: Partial<TbTaskComment>): TbTaskComment => ({
  id: 'c1',
  creatorId: 'u1',
  createTime: '2026-12-21T00:00:00Z',
  content: '',
  attachments: [],
  files: [],
  ...over,
})

const makeDeps = (comments: TbTaskComment[]) => ({
  getDetail: (async () => ({ result: [{ taskId: 'task-1' }] })) as never,
  getComments: (async () => comments) as never,
})

test('富文本评论正文转 markdown，markdown 评论原样返回', async () => {
  const r = await getTaskCommentsForTask(
    { task: 'LTNQ-1' },
    makeDeps([
      comment({
        id: 'c1',
        renderMode: 'rtf',
        content: '<p><b>已修复</b>，见截图</p><p><img src="objects/a/1.png"/></p>',
      }),
      comment({ id: 'c2', renderMode: 'markdown', content: '**MR**: http://x' }),
    ]),
  )

  assert.equal(r.taskId, 'task-1')
  assert.equal(r.count, 2)
  assert.equal(r.comments[0]!.content, '**已修复**，见截图\n\n![](objects/a/1.png)')
  assert.equal(r.comments[0]!.renderMode, 'rtf')
  assert.equal(r.comments[1]!.content, '**MR**: http://x')
})

test('缺 task 参数抛错', async () => {
  await assert.rejects(() => getTaskCommentsForTask({ task: ' ' }), /缺少必填参数：task/)
})
