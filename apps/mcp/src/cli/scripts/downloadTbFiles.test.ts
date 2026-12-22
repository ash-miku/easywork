import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveFields, downloadTbFiles } from './downloadTbFiles'
import type { TbRtfRenderEntry } from '@easywork/teambition'

const CUSTOMFIELDS = [
  { cfId: 'aaa', type: 'rtf' },
  { cfId: 'bbb', type: 'string' },
  { cfId: 'ccc', type: 'rtf' },
]

test('resolveFields：缺省取 note + 全部 rtf 自定义字段', () => {
  assert.deepEqual(resolveFields(undefined, CUSTOMFIELDS), ['note', 'cf:aaa', 'cf:ccc'])
  assert.deepEqual(resolveFields('', CUSTOMFIELDS), ['note', 'cf:aaa', 'cf:ccc'])
})

test('resolveFields：显式字段补 cf: 前缀，note 保持原样', () => {
  assert.deepEqual(resolveFields('aaa, cf:bbb ,note', []), ['cf:aaa', 'cf:bbb', 'note'])
})

test('resolveFields：无 rtf 字段时缺省只有 note', () => {
  assert.deepEqual(resolveFields(undefined, [{ cfId: 'bbb', type: 'string' }]), ['note'])
})

/** mock 渲染接口：note 返回 html+附件，cf:cf1 无内容。 */
const makeDeps = () => ({
  getDetail: (async () => ({
    result: [
      {
        taskId: 'task-1',
        customfields: [
          { cfId: 'cf1', type: 'rtf' },
          { cfId: 'cf2', type: 'string' },
        ],
      },
    ],
  })) as never,
  getRtfRender: (async (_taskId: string, field: string): Promise<TbRtfRenderEntry | null> =>
    field === 'note'
      ? ({
          rtfValueToken: JSON.stringify({
            html: '<article><h3>需求</h3><p>见 <b>图一</b></p><p><img src="objects/a/1.png"/></p></article>',
            attachments: { 'objects/a/1.png': 'https://tbc-file.oss/x.png?sig=1' },
          }),
        } as TbRtfRenderEntry)
      : null) as never,
})

test('downloadTbFiles：字段正文转 markdown（img 换签名直链）+ 附件直链 + 无内容 skipped', async () => {
  const r = await downloadTbFiles({ task: 'LTNQ-1' }, makeDeps())

  assert.equal(r.taskId, 'task-1')
  assert.deepEqual(r.fields, ['note', 'cf:cf1'])
  assert.deepEqual(r.contents, [
    {
      field: 'note',
      content: ['### 需求', '', '见 **图一**', '', '![](https://tbc-file.oss/x.png?sig=1)'].join(
        '\n',
      ),
    },
  ])
  assert.deepEqual(r.files, [
    { name: '1.png', url: 'https://tbc-file.oss/x.png?sig=1', field: 'note' },
  ])
  assert.deepEqual(r.skipped, [{ field: 'cf:cf1', reason: '渲染接口无内容' }])
})

test('downloadTbFiles：缺 task 参数抛错', async () => {
  await assert.rejects(() => downloadTbFiles({ task: '' }), /缺少必填参数：task/)
})
