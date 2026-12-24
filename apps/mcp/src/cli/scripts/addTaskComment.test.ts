import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addTaskCommentTool, type AddTaskCommentDeps } from './addTaskComment'
import type { AddTaskCommentPayload } from '@easywork/teambition'

function makeDeps(): {
  deps: AddTaskCommentDeps
  uploadTokens: Array<{ scope: string; fileName: string; fileSize: number; fileType: string }>
  uploadedBodies: Buffer[]
  comments: Array<{ taskId: string; payload: AddTaskCommentPayload }>
} {
  const uploadTokens: Array<{
    scope: string
    fileName: string
    fileSize: number
    fileType: string
  }> = []
  const uploadedBodies: Buffer[] = []
  const comments: Array<{ taskId: string; payload: AddTaskCommentPayload }> = []

  const deps: AddTaskCommentDeps = {
    getTaskDetail: async () => ({ result: [{ taskId: 'task-1' }] }),
    createUploadToken: async (params) => {
      uploadTokens.push({
        scope: params.scope,
        fileName: params.fileName,
        fileSize: params.fileSize,
        fileType: params.fileType,
      })
      return {
        token: `tok-${uploadTokens.length}`,
        upload: { Key: `k-${uploadTokens.length}`, ContentType: params.fileType },
        sdk: {},
        form: { host: 'oss.example.com', policy: 'p', signature: 's', accessKeyId: 'a' },
      }
    },
    ossFormUpload: async (_cred, body) => {
      uploadedBodies.push(body)
    },
    addTaskComment: async (taskId, payload) => {
      comments.push({ taskId, payload })
      return { ok: true }
    },
  }
  return { deps, uploadTokens, uploadedBodies, comments }
}

test('addTaskCommentTool：支持 filePath（默认与自定义 filename）与 contentBase64 混合上传', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tb-comment-file-'))
  const imgPath = join(dir, 'fail-shot.png')
  const logPath = join(dir, 'network.json')
  writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  writeFileSync(logPath, '{"status":500}')

  try {
    const { deps, uploadTokens, uploadedBodies, comments } = makeDeps()
    const res = (await addTaskCommentTool(
      {
        tbId: 'OYUZ-1728',
        content: '附失败证据',
        files: [
          { filePath: imgPath },
          { filePath: logPath, filename: 'err-log.json' },
          { filename: 'note.txt', contentBase64: Buffer.from('hello').toString('base64') },
        ],
      },
      deps,
    )) as { uploadedTokens?: string[] }

    assert.deepEqual(res.uploadedTokens, ['tok-1', 'tok-2', 'tok-3'])
    assert.deepEqual(uploadTokens, [
      { scope: 'task:task-1', fileName: 'fail-shot.png', fileSize: 4, fileType: 'image/png' },
      {
        scope: 'task:task-1',
        fileName: 'err-log.json',
        fileSize: 14,
        fileType: 'application/json',
      },
      { scope: 'task:task-1', fileName: 'note.txt', fileSize: 5, fileType: 'text/plain' },
    ])
    assert.equal(uploadedBodies[0]?.length, 4)
    assert.equal(uploadedBodies[1]?.toString('utf8'), '{"status":500}')
    assert.equal(uploadedBodies[2]?.toString('utf8'), 'hello')
    assert.deepEqual(comments[0]?.payload.fileTokens, ['tok-1', 'tok-2', 'tok-3'])
    assert.equal(comments[0]?.payload.isDingtalkPM, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('addTaskCommentTool：filePath 不存在或为空文件时抛出明确错误', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tb-comment-empty-'))
  const emptyPath = join(dir, 'empty.png')
  writeFileSync(emptyPath, '')

  try {
    const { deps } = makeDeps()
    await assert.rejects(
      () =>
        addTaskCommentTool(
          { taskId: 'task-1', content: 'x', files: [{ filePath: join(dir, 'missing.png') }] },
          deps,
        ),
      /附件文件不存在/,
    )
    await assert.rejects(
      () =>
        addTaskCommentTool(
          { taskId: 'task-1', content: 'x', files: [{ filePath: emptyPath }] },
          deps,
        ),
      /附件文件为空/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
