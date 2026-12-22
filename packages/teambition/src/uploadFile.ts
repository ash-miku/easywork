/**
 * Teambition 文件上传（评论/富文本附件，纯库，无 CLI 副作用）。
 *
 * 流程：POST /v3/awos/upload-token 拿上传凭证（token + S3 临时凭证 + 上传参数）
 * → OSS PostObject 表单直传（凭证接口下发 uploadFormData，免本地签名）
 * → 返回文件 token，配合 addTaskComment 的 fileTokens 发表带附件评论。
 *
 * 权限：需应用开通 tb-core:teambition:file:create（未开通时接口 403，错误信息含 scope 名）。
 */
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

/** upload-token 接口的 OSS 表单直传凭证（PostObject 用）。 */
export interface UploadFormData {
  /** 上传地址（可能不带协议头） */
  host?: string
  /** 策略串（base64） */
  policy?: string
  /** policy 签名 */
  signature?: string
  /** 与 OSS 表单字段 OSSAccessKeyId 对应 */
  accessKeyId?: string
}

/** 上传凭证（upload-token 返回的精简形态）。 */
export interface UploadToken {
  /** 文件 token（发评论时作为 fileTokens 传入） */
  token: string
  upload: UploadTarget
  sdk: SdkCredentials
  /** OSS 表单直传凭证（ossFormUpload 用） */
  form: UploadFormData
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
    result?: {
      token?: string
      upload?: UploadTarget
      sdk?: SdkCredentials
      uploadFormData?: UploadFormData
    }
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
    form: data.result?.uploadFormData ?? {},
  }
}

/**
 * OSS PostObject 表单直传：用 upload-token 返回的 uploadFormData（host/policy/signature）POST multipart 表单。
 * 不自行计算签名；Content-Type 由 fetch 按 multipart 边界生成，勿手动设置。
 * 凭证字段名映射：accessKeyId → OSSAccessKeyId、signature → Signature。
 * @param cred upload-token 返回（upload.Key/ContentType/ContentDisposition + form）
 * @param body 文件体
 * @param fetchFn 上传用 fetch（默认全局 fetch，测试注入）
 * @throws 凭证缺表单字段或响应非 2xx（成功为 204）时抛错
 */
export const ossFormUpload = async (
  cred: { upload: UploadTarget; form: UploadFormData },
  body: Buffer,
  fetchFn: typeof fetch = fetch,
): Promise<void> => {
  const { upload, form } = cred
  if (!form.host || !form.policy || !form.signature || !form.accessKeyId || !upload.Key) {
    throw new Error(
      '上传凭证缺少表单直传字段（uploadFormData.host/policy/signature/accessKeyId 或 upload.Key）',
    )
  }

  const url = /^https?:\/\//.test(form.host)
    ? form.host
    : `https://${form.host.replace(/^\/+/, '')}`
  const contentType = upload.ContentType || 'application/octet-stream'

  const fd = new FormData()
  fd.append('key', upload.Key)
  fd.append('OSSAccessKeyId', form.accessKeyId)
  fd.append('policy', form.policy)
  fd.append('Signature', form.signature)
  fd.append('Content-Type', contentType)
  if (upload.ContentDisposition) fd.append('Content-Disposition', upload.ContentDisposition)
  // file 域必须放最后（OSS PostObject 约定：file 之前为签名覆盖的表单域）
  fd.append('file', new Blob([new Uint8Array(body)], { type: contentType }), 'file')

  const res = await fetchFn(url, { method: 'POST', body: fd })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`文件上传失败 HTTP ${res.status}${text ? `：${text.slice(0, 200)}` : ''}`)
  }
}

/**
 * 上传本地文件为任务附件：upload-token → OSS 表单直传 → 返回文件 token。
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
  await ossFormUpload(cred, body, options.fetchFn)
  return cred.token
}
