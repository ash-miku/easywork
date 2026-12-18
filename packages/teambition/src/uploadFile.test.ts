import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { guessMimeType, createUploadToken, s3Upload, uploadTaskFile } from './uploadFile'

/** 固定凭证（mock upload-token 响应）。 */
const CRED = {
  token: 'file-token-1',
  upload: {
    Bucket: 'tb-bucket',
    Key: 'objects/task/abc/screenshot.png',
    ContentType: 'image/png',
  },
  sdk: {
    endpoint: 'https://s3.example.com',
    region: 'cn-hangzhou',
    accessKeyId: 'AKID',
    secretAccessKey: 'SECRET',
    sessionToken: 'STS',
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

test('s3Upload：SigV4 请求头齐全（authorization/content-sha256/security-token）且 URL 为 path-style', async () => {
  let calledUrl = ''
  let calledHeaders: Record<string, string> = {}
  await s3Upload({ upload: CRED.upload, sdk: CRED.sdk }, Buffer.from('abc'), async (url, init) => {
    calledUrl = String(url)
    calledHeaders = (init?.headers ?? {}) as Record<string, string>
    return { ok: true, status: 200 } as Response
  })
  assert.equal(calledUrl, 'https://s3.example.com/tb-bucket/objects/task/abc/screenshot.png')
  assert.match(calledHeaders['x-amz-date'] ?? '', /^\d{8}T\d{6}Z$/)
  assert.equal(
    calledHeaders['x-amz-content-sha256'],
    createHash('sha256').update('abc').digest('hex'),
  )
  assert.equal(calledHeaders['x-amz-security-token'], 'STS')
  assert.equal(calledHeaders['Content-Type'], 'image/png')
  const auth = calledHeaders.Authorization ?? ''
  assert.match(auth, /^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/cn-hangzhou\/s3\/aws4_request, /)
  assert.match(
    auth,
    /SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token, /,
  )
  assert.match(auth, /Signature=[0-9a-f]{64}$/)
})

test('s3Upload：非 2xx 抛错', async () => {
  await assert.rejects(
    s3Upload({ upload: CRED.upload, sdk: CRED.sdk }, Buffer.from('abc'), (async () => ({
      ok: false,
      status: 403,
      text: async () => 'denied',
    })) as never),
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
