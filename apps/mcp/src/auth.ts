/**
 * 请求级鉴权（http 模式）。三种模式（env EASYWORK_AUTH_MODE）：
 *
 * - personal：每人独立 ewp_ token，逐请求经 broker /auth/personal-token/verify
 *   校验（结果缓存 60s，吊销 ≤60s 生效；broker 不可达时 fail-closed 拒绝），通过后得到
 *   用户身份，token 池按用户隔离——同人多宿主共享，跨人互不可见。
 * - oauth（OAuth 2.1 资源服务器，MCP 授权规范）：宿主持 Bearer access token（broker 签发
 *   的 ES256 JWT）访问，本地 JWKS 验签 + exp/iss/aud 校验（见 authOauth.ts），sub 即用户，
 *   池按人隔离。需 EASYWORK_BROKER_URL 与 EASYWORK_PUBLIC_URL。
 * - static（缺省兼容）：EASYWORK_HTTP_TOKEN 字符串比对，全部请求共享同一 token 池。
 * - 三者都未配置：放行（仅限完全可信内网），启动日志打 ⚠。
 *
 * token 携带方式：header `x-easywork-token` 或 query `?token=`（oauth 模式常规 Bearer）。
 */
import { runWithSessionTokens } from '@easywork/shared'
import { verifyAccessToken } from './authOauth'

const VERIFY_CACHE_TTL_MS = 60_000
const VERIFY_TIMEOUT_MS = 5_000

const verifyCache = new Map<string, { user: string; verifiedAt: number }>()

export type AuthMode = 'oauth' | 'personal' | 'static' | 'none'

export function authMode(): AuthMode {
  const mode = process.env.EASYWORK_AUTH_MODE
  if (mode === 'oauth' || mode === 'personal') return mode
  if (process.env.EASYWORK_HTTP_TOKEN) return 'static'
  return 'none'
}

/** 静态共享模式与 none 模式共用的单例池。 */
const sharedTokens: Record<string, unknown> = {}

/** personal 模式的 per-user 池：userId → 会话内存 token 集（同人多宿主共享）。 */
const userPools = new Map<string, Record<string, unknown>>()

function extractToken(
  req: { headers: Record<string, string | string[] | undefined> },
  url: URL,
): string {
  const header = req.headers['x-easywork-token'] ?? req.headers['authorization']
  const raw = Array.isArray(header) ? header[0] : header
  if (typeof raw === 'string' && raw.length > 0) {
    return raw.startsWith('Bearer ') ? raw.slice('Bearer '.length).trim() : raw.trim()
  }
  return url.searchParams.get('token') ?? ''
}

/** broker 校验（fail-closed：网络失败/非 ok 视为校验不通过）。 */
async function verifyRemote(token: string, brokerUrl: string): Promise<string | null> {
  const cached = verifyCache.get(token)
  if (cached && Date.now() - cached.verifiedAt < VERIFY_CACHE_TTL_MS) return cached.user
  try {
    const res = await fetch(`${brokerUrl}/auth/personal-token/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    })
    if (!res.ok) return null
    const data: unknown = await res.json()
    if (typeof data !== 'object' || data === null || !('ok' in data) || data.ok !== true)
      return null
    if (!('user' in data) || typeof data.user !== 'string' || data.user === '') return null
    verifyCache.set(token, { user: data.user, verifiedAt: Date.now() })
    return data.user
  } catch {
    return null
  }
}

function getOrCreateUserPool(user: string): Record<string, unknown> {
  let pool = userPools.get(user)
  if (!pool) {
    pool = {}
    userPools.set(user, pool)
  }
  return pool
}

export interface AuthorizeResult {
  ok: boolean
  /** 401 时的响应体（ok:false 时有值）。 */
  status?: number
  /** 鉴权通过后：本请求应运行所在的 token 池作用域。 */
  tokens?: Record<string, unknown>
  /** personal 模式命中的用户标识（日志/审计用）。 */
  user?: string
}

/**
 * 逐请求鉴权。通过时返回 tokens 池（调用方以 runWithSessionTokens(tokens, …) 包住请求处理，
 * 使 packages 的 token 读写落在正确的作用域）。
 */
export async function authorize(
  req: { headers: Record<string, string | string[] | undefined> },
  url: URL,
): Promise<AuthorizeResult> {
  const mode = authMode()
  if (mode === 'none') return { ok: true, tokens: sharedTokens }

  const token = extractToken(req, url)
  if (!token) return { ok: false, status: 401 }

  if (mode === 'static') {
    return token === process.env.EASYWORK_HTTP_TOKEN
      ? { ok: true, tokens: sharedTokens }
      : { ok: false, status: 401 }
  }

  if (mode === 'oauth') {
    const brokerUrl = process.env.EASYWORK_BROKER_URL
    const publicUrl = process.env.EASYWORK_PUBLIC_URL
    if (!brokerUrl || !publicUrl) return { ok: false, status: 500 }
    const verified = await verifyAccessToken(token, {
      jwksUrl: `${brokerUrl.replace(/\/+$/, '')}/.well-known/jwks.json`,
      issuer: brokerUrl.replace(/\/+$/, ''),
      audience: `${publicUrl.replace(/\/+$/, '')}/mcp`,
    })
    if (!verified) return { ok: false, status: 401 }
    return { ok: true, tokens: getOrCreateUserPool(verified.user), user: verified.user }
  }

  const brokerUrl = process.env.EASYWORK_BROKER_URL
  if (!brokerUrl) return { ok: false, status: 500 }
  const user = await verifyRemote(token, brokerUrl)
  if (!user) return { ok: false, status: 401 }
  return { ok: true, tokens: getOrCreateUserPool(user), user }
}

/** 在鉴权通过的 token 池作用域内执行请求处理。 */
export function withAuthorizedTokens<T>(result: AuthorizeResult, fn: () => Promise<T>): Promise<T> {
  return runWithSessionTokens(result.tokens ?? sharedTokens, fn)
}
