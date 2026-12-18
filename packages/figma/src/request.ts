import { getFigmaConfig } from './config'

/** Figma REST API 基础地址。 */
export const API_BASE = 'https://api.figma.com/v1'

export interface RequestOptions {
  method?: string
  body?: unknown
  headers?: Record<string, string>
  /** query 参数；undefined 值会被跳过。 */
  query?: Record<string, string | number | boolean | undefined>
  /** 请求超时（毫秒），默认 30000。 */
  timeout?: number
  /** 网络层错误重试次数，默认 2。 */
  retries?: number
  /** 重试间隔（毫秒），默认 2000。 */
  retryDelay?: number
}

/** Figma API 错误（非 2xx 响应抛出），含状态/路径/响应体便于上层区分。 */
export class FigmaApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly statusText: string,
    public readonly path: string,
    public readonly responseBody: string,
  ) {
    super(`Figma 请求失败 ${status} ${statusText} - ${path}`)
    this.name = 'FigmaApiError'
  }
}

/** Figma 权限不足错误（403 Invalid scope），提示用户重新授权升级 scope。 */
export class FigmaScopeError extends FigmaApiError {
  constructor(path: string, responseBody: string) {
    super(403, 'Invalid scope', path, responseBody)
    this.name = 'FigmaScopeError'
    this.message =
      `Figma 权限不足（token 缺少访问 ${path} 所需的 scope）。` +
      `请调用 figma_login 工具（或 easywork login --figma）重新授权以升级权限。`
  }
}

/** 序列化 query 对象为 ?a=b&c=d 字符串（undefined 跳过）。 */
function buildQuery(query: RequestOptions['query']): string {
  if (!query) return ''
  const pairs: string[] = []
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue
    pairs.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
  }
  return pairs.length ? `?${pairs.join('&')}` : ''
}

/**
 * 发起 Figma REST API 请求，注入 Authorization: Bearer。
 * 网络层错误（fetch failed / abort）按 opts.retries 重试：重试耗尽后，最后一次为
 * 超时 abort 时抛 FigmaApiError(0, 'TIMEOUT')（responseBody 为 `TIMEOUT after <ms>`），
 * 其余抛 FigmaApiError(0, 'NETWORK_ERROR')；HTTP 错误（非 2xx，FigmaApiError）不重试直接抛出。
 * @param path 形如 /files/:key 的路径（不含 base）
 * @param opts method/body/headers/query/timeout/retries/retryDelay
 * @returns 解析后的 JSON 响应
 */
export const request = async <T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> => {
  const { method, body, headers, query, timeout = 30000, retries = 2, retryDelay = 2000 } = opts
  const { TOKEN } = await getFigmaConfig()
  const reqHeaders: Record<string, string> = {
    Authorization: `Bearer ${TOKEN}`,
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...headers,
  }

  const url = `${API_BASE}${path}${buildQuery(query)}`
  let lastError: unknown
  let lastTimedOut = false

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(retryDelay)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      const res = await fetch(url, {
        method: method || 'GET',
        headers: reqHeaders,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      })

      if (!res.ok) {
        const text = await res.text()
        clearTimeout(timer)
        // 403 Invalid scope：token 缺少所需 scope（refresh 无法升级，需重新授权）
        if (res.status === 403 && text.includes('Invalid scope')) {
          throw new FigmaScopeError(path, text)
        }
        throw new FigmaApiError(res.status, res.statusText, path, text)
      }

      const json = (await res.json()) as T
      clearTimeout(timer)
      return json
    } catch (err) {
      clearTimeout(timer)
      // HTTP 错误（FigmaApiError）不重试，直接抛出
      if (err instanceof FigmaApiError) throw err
      // 网络层错误（fetch failed / abort）记录并重试；signal.aborted 标记本次是否超时
      lastError = err
      lastTimedOut = controller.signal.aborted
    }
  }

  // 重试耗尽：超时 abort 单独标记（含时长），便于定位大文件下载超时
  if (lastTimedOut) {
    throw new FigmaApiError(0, 'TIMEOUT', path, `TIMEOUT after ${timeout}ms`)
  }
  const msg = lastError instanceof Error ? lastError.message : String(lastError)
  throw new FigmaApiError(0, 'NETWORK_ERROR', path, msg)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
