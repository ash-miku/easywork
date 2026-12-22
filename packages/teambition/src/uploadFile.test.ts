import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { guessMimeType, createUploadToken, ossFormUpload, uploadTaskFile } from './uploadFile'

/** 固定凭证（mock upload-token 响应，host 不带协议头——对齐线上真实形态）。 */
const CRED = {
  token: 'file-token-1',
  upload: {
    Bucket: 'tb-bucket',
    Key: 'objects/task/abc/screenshot.png',
    ContentType: 'image/png',
    ContentDisposition: "attachment; filename='screenshot.png'",
  },
  sdk: {
    endpoint: 'oss-cn-zhangjiakou.aliyuncs.com',
  },
  uploadFormData: {
    host: 'https://tb-bucket.oss-cn-zhangjiakou.aliyuncs.com',
    policy: 'POLICY_BASE64',
    signature: 'SIG',
    accessKeyId: 'AKID',
  },
}

test('guessMimeType：常见扩展名与未知类型兜底', () => {
  assert.equal(guessMimeType('截图.PNG'), 'image/png')
  assert.equal(guessMimeType('需求.pdf'), 'application/pdf')
  assert.equal(guessMimeType('no-ext'), 'application/octet-stream')
})

test('createUploadToken：透传参数并返回凭证，接口错误抛错', async () => {
  let capturedPath = ''
  let capturedBody: Record<string, unknown> = {}
  const cred = await createUploadToken(
    {
      scope: 'task:t1',
      fileName: 'a.png',
      fileSize: 3,
      fileType: 'image/png',
      category: 'attachment',
    },
    {
      requestFn: async (path, options) => {
        capturedPath = path
        capturedBody = (options?.body ?? {}) as Record<string, unknown>
        return { code: 200, result: CRED }
      },
    },
  )
  assert.equal(capturedPath, '/v3/awos/upload-token')
  assert.equal(capturedBody.scope, 'task:t1')
  assert.equal(capturedBody.category, 'attachment')
  assert.equal(cred.token, 'file-token-1')
  assert.equal(cred.form.policy, 'POLICY_BASE64')

  await assert.rejects(
    createUploadToken(
      { scope: 'task:t1', fileName: 'a.png', fileSize: 3, fileType: 'image/png' },
      {
        requestFn: async () => ({
          code: 403,
          errorMessage: '没有调用该API的权限',
          accessDeniedDetail: { requiredScopes: ['tb-core:teambition:file:create'] },
        }),
      },
    ),
    /403/,
  )
})

test('ossFormUpload：POST multipart 表单（host 补协议头、file 域最后、不手动设 Content-Type）', async () => {
  let calledUrl = ''
  let method = ''
  let initHeaders: unknown
  let fd!: FormData
  await ossFormUpload(
    { upload: CRED.upload, form: { ...CRED.uploadFormData, host: '//tb-bucket.oss.example.com' } },
    Buffer.from('abc'),
    async (url, init) => {
      calledUrl = String(url)
      method = init?.method ?? ''
      initHeaders = init?.headers
      fd = init?.body as FormData
      return { ok: true, status: 204 } as Response
    },
  )
  assert.equal(calledUrl, 'https://tb-bucket.oss.example.com')
  assert.equal(method, 'POST')
  // Content-Type 由 fetch 按 multipart 边界生成，不手动设置
  assert.equal(initHeaders, undefined)
  assert.equal(fd.get('key'), 'objects/task/abc/screenshot.png')
  assert.equal(fd.get('OSSAccessKeyId'), 'AKID')
  assert.equal(fd.get('policy'), 'POLICY_BASE64')
  assert.equal(fd.get('Signature'), 'SIG')
  assert.equal(fd.get('Content-Type'), 'image/png')
  assert.equal(fd.get('Content-Disposition'), "attachment; filename='screenshot.png'")
  // OSS PostObject 约定：file 之前为签名覆盖的表单域，file 必须最后
  const keys = Array.from(fd.keys())
  assert.equal(keys.indexOf('file'), keys.length - 1)
  const file = fd.get('file') as File
  assert.equal(file.name, 'file')
  assert.equal(file.type, 'image/png')
  assert.equal(Buffer.from(await file.arrayBuffer()).toString(), 'abc')
})

test('ossFormUpload：凭证缺表单直传字段抛错', async () => {
  await assert.rejects(
    ossFormUpload(
      { upload: CRED.upload, form: { host: 'https://tb-bucket.oss.example.com' } },
      Buffer.from('abc'),
      (async () => ({ ok: true, status: 204 })) as never,
    ),
    /缺少表单直传字段/,
  )
})

test('ossFormUpload：非 2xx 抛错', async () => {
  await assert.rejects(
    ossFormUpload(
      { upload: CRED.upload, form: CRED.uploadFormData },
      Buffer.from('abc'),
      (async () => ({
        ok: false,
        status: 403,
        text: async () => 'denied',
      })) as never,
    ),
    /HTTP 403/,
  )
})

test('uploadTaskFile：读文件 → 上传凭证 → 直传，返回 token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tb-upload-'))
  const file = join(dir, '截图.png')
  writeFileSync(file, Buffer.from('png-data'))
  try {
    const tokenCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const token = await uploadTaskFile({
      taskId: 'task-9',
      filePath: file,
      requestFn: async (path, options) => {
        tokenCalls.push({ path, body: (options?.body ?? {}) as Record<string, unknown> })
        return { code: 200, result: CRED }
      },
      fetchFn: (async () => ({ ok: true, status: 200 })) as never,
    })
    assert.equal(token, 'file-token-1')
    assert.equal(tokenCalls.length, 1)
    assert.equal(tokenCalls[0]!.body.scope, 'task:task-9')
    assert.equal(tokenCalls[0]!.body.fileName, '截图.png')
    assert.equal(tokenCalls[0]!.body.fileType, 'image/png')
    assert.equal(tokenCalls[0]!.body.category, 'attachment')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
