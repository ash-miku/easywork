/**
 * Teambition 文件上传（评论/富文本附件，纯库，无 CLI 副作用）。
 *
 * 流程：POST /v3/awos/upload-token 拿上传凭证（token + S3 临时凭证 + 上传参数）
 * → 按凭证 SigV4 直传文件到 S3 兼容网关（零依赖，node:crypto 计算 AWS4-HMAC-SHA256 签名）
 * → 返回文件 token，配合 addTaskComment 的 fileTokens 发表带附件评论。
 *
 * 权限：需应用开通 tb-core:teambition:file:create（未开通时接口 403，错误信息含 scope 名）。
 */
import { createHash, createHmac } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { request, type RequestOptions } from './request'

type RequestFn = (path: string, options?: RequestOptions) => Promise<unknown>

/** upload-token 接口的 S3 上传参数。 */
interface UploadTarget {
  Bucket?: string
  Key?: string
  ContentType?: string
  ContentDisposition?: string
}

/** upload-token 接口的 S3 临时凭证。 */
interface SdkCredentials {
  endpoint?: string
  region?: string
  accessKeyId?: string
  secretAccessKey?: string
  sessionToken?: string
}

/** 上传凭证（upload-token 返回的精简形态）。 */
export interface UploadToken {
  /** 文件 token（发评论时作为 fileTokens 传入） */
  token: string
  upload: UploadTarget
  sdk: SdkCredentials
}

/** uploadTaskFile 入参。 */
export interface UploadTaskFileOptions {
  /** 必填。任务长 id（scope 用 task:<taskId>） */
  taskId: string
  /** 必填。本地文件路径 */
  filePath: string
  /** 可选。文件业务类别：评论附件 attachment（默认）/ 富文本内联图 rich-text / 富文本附件 rich-text-attachment */
  category?: 'attachment' | 'rich-text' | 'rich-text-attachment'
  /** 请求函数（默认包内 request，测试注入） */
  requestFn?: RequestFn
  /** 上传用 fetch（默认全局 fetch，测试注入） */
  fetchFn?: typeof fetch
}

/** 扩展名 → mimeType（覆盖常见类型，其余兜底 application/octet-stream）。 */
const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.mp4': 'video/mp4',
}

/**
 * 按文件扩展名推断 mimeType（小写扩展名匹配，未知类型 application/octet-stream）。
 * @param fileName 文件名（含扩展名）
 */
export const guessMimeType = (fileName: string): string => {
  const dot = fileName.lastIndexOf('.')
  const ext = dot > 0 ? fileName.slice(dot).toLowerCase() : ''
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

/**
 * 创建文件上传凭证（POST /v3/awos/upload-token）。
 * @param params.scope 文件业务范围 `task:<taskId>`
 * @param params.fileName 文件名（含扩展名）
 * @param params.fileSize 字节数
 * @param params.fileType mimeType
 * @param params.category 业务类别（attachment / rich-text / rich-text-attachment / work）
 * @param options.requestFn 请求函数（默认包内 request，测试注入）
 * @returns 上传凭证（token + S3 上传参数 + 临时凭证）
 */
export const createUploadToken = async (
  params: {
    scope: string
    fileName: string
    fileSize: number
    fileType: string
    category?: string
  },
  options: { requestFn?: RequestFn } = {},
): Promise<UploadToken> => {
  const req = options.requestFn ?? request
  const data = (await req('/v3/awos/upload-token', {
    method: 'POST',
    body: {
      scope: params.scope,
      fileName: params.fileName,
      fileSize: params.fileSize,
      fileType: params.fileType,
      category: params.category ?? 'attachment',
    },
  })) as {
    result?: { token?: string; upload?: UploadTarget; sdk?: SdkCredentials }
    code?: number
    errorMessage?: string
  }
  if (data?.code && data.code !== 200) {
    throw new Error(`获取上传凭证失败（HTTP ${data.code}）：${data.errorMessage ?? '未知错误'}`)
  }
  const token = data?.result?.token ?? ''
  if (!token) {
    throw new Error('上传凭证响应缺少 token')
  }
  return {
    token,
    upload: data.result?.upload ?? {},
    sdk: data.result?.sdk ?? {},
  }
}

/**
 * S3 SigV4 直传：按 upload-token 返回的凭证 PUT 文件体到 S3 兼容网关（path-style）。
 * 签名头：host / x-amz-content-sha256 / x-amz-date / x-amz-security-token，
 * Content-Type / Content-Disposition 按凭证下发值携带。
 * @param cred upload-token 返回（upload + sdk）
 * @param body 文件体
 * @param fetchFn 上传用 fetch（默认全局 fetch，测试注入）
 * @throws 上传响应非 2xx 时抛错（含状态码）
 */
export const s3Upload = async (
  cred: { upload: UploadTarget; sdk: SdkCredentials },
  body: Buffer,
  fetchFn: typeof fetch = fetch,
): Promise<void> => {
  const { upload, sdk } = cred
  const endpoint = (sdk.endpoint ?? '').replace(/\/+$/, '')
  const bucket = upload.Bucket ?? ''
  const key = upload.Key ?? ''
  if (!endpoint || !bucket || !key) {
    throw new Error('上传凭证缺少 endpoint/Bucket/Key，无法直传')
  }

  const now = new Date()
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '') // yyyyMMddTHHmmssZ
  const dateStamp = amzDate.slice(0, 8)
  const region = sdk.region ?? 'us-east-1'
  const payloadHash = createHash('sha256').update(body).digest('hex')
  const host = endpoint.replace(/^https?:\/\//, '')
  const path = `/${bucket}/${key}`

  // 按字母序排列的签名头（c < d < h < s：content-sha256 < date < host < security-token）
  const headers: Record<string, string> = {
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    host,
    'x-amz-security-token': sdk.sessionToken ?? '',
  }
  const contentType = upload.ContentType
  if (contentType) headers['Content-Type'] = contentType
  if (upload.ContentDisposition) headers['Content-Disposition'] = upload.ContentDisposition

  const signedHeaderNames = Object.keys(headers)
    .map((h) => h.toLowerCase())
    .sort()
  const signedHeaders = signedHeaderNames.join(';')
  const canonicalHeaders = signedHeaderNames.map((h) => `${h}:${headers[h]}\n`).join('')

  const canonicalRequest = [
    'PUT',
    path,
    '', // 无查询串
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')
  const scope = `${dateStamp}/${region}/s3/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n')

  const hmac = (key: Buffer | string, data: string) =>
    createHmac('sha256', key).update(data).digest()
  const kDate = hmac(`AWS4${sdk.secretAccessKey ?? ''}`, dateStamp)
  const kRegion = hmac(kDate, region)
  const kService = hmac(kRegion, 's3')
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')

  const res = await fetchFn(`${endpoint}${path}`, {
    method: 'PUT',
    headers: {
      ...headers,
      Authorization: `AWS4-HMAC-SHA256 Credential=${sdk.accessKeyId ?? ''}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body: new Uint8Array(body),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`文件上传失败 HTTP ${res.status}${text ? `：${text.slice(0, 200)}` : ''}`)
  }
}

/**
 * 上传本地文件为任务附件：upload-token → SigV4 直传 → 返回文件 token。
 * @param options 见 UploadTaskFileOptions
 * @returns 文件 token（配合 addTaskComment 的 fileTokens 使用）
 */
export const uploadTaskFile = async (options: UploadTaskFileOptions): Promise<string> => {
  const { taskId, filePath, category } = options
  if (!taskId) throw new Error('taskId 不能为空')
  const stat = statSync(filePath)
  if (!stat.isFile()) throw new Error(`不是文件：${filePath}`)
  const fileName = filePath.split('/').pop() ?? filePath
  const body = readFileSync(filePath)

  const cred = await createUploadToken(
    {
      scope: `task:${taskId}`,
      fileName,
      fileSize: body.byteLength,
      fileType: guessMimeType(fileName),
      category,
    },
    { requestFn: options.requestFn },
  )
  await s3Upload(cred, body, options.fetchFn)
  return cred.token
}
