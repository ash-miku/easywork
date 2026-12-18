/**
 * OAuth 2.1 资源服务器（RS）access token 本地校验（MCP 授权规范）。
 *
 * broker（AS）签发的 ES256 JWT：验签走 JWKS（按 kid 缓存、TTL 5min、kid 未命中重拉一次），
 * 声明校验 exp/iss/aud（aud 需含配置的 audience 或缺省资源名 "easywork-mcp"），sub 即用户名。
 * 任何失败（网络/格式/验签/声明）一律返回 null，绝不抛错——调用方只需区分通过与拒绝。
 */
import type { webcrypto } from 'node:crypto'

const JWKS_CACHE_TTL_MS = 5 * 60_000
const JWKS_FETCH_TIMEOUT_MS = 5_000
/** AS 在 authorize 未携带 resource 参数时使用的缺省 aud（契约约定）。 */
const DEFAULT_AUDIENCE = 'easywork-mcp'

/** verifyAccessToken 的配置：JWKS 端点 + 期望的 issuer/audience。 */
export interface VerifyAccessTokenOptions {
  jwksUrl: string
  issuer: string
  audience: string
}

/** 校验通过的结果：sub 即用户名（与 personal 模式同一身份空间）。 */
export interface VerifiedAccessToken {
  user: string
}

/** JWKS 中可用的 EC P-256 公钥（仅验签所需字段）。 */
interface EcPublicJwk {
  kid: string
  kty: string
  crv: string
  x: string
  y: string
}

/** JWKS 拉取结果缓存：jwksUrl → { 拉取时间, kid → 已导入验签公钥 }。 */
const jwksCache = new Map<string, { fetchedAt: number; keys: Map<string, webcrypto.CryptoKey> }>()
/** 同一 jwksUrl 的在途拉取（并发请求共享一次网络往返）。 */
const jwksInflight = new Map<string, Promise<Map<string, webcrypto.CryptoKey> | null>>()

/** 从未知 JSON 值提取合法的 EC P-256 公钥 JWK（字段缺失/类型不符返回 null）。 */
function asEcPublicJwk(raw: unknown): EcPublicJwk | null {
  if (typeof raw !== 'object' || raw === null) return null
  const jwk = raw as Record<string, unknown>
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') return null
  if (jwk.alg !== undefined && jwk.alg !== 'ES256') return null
  if (jwk.use !== undefined && jwk.use !== 'sig') return null
  const kid = jwk.kid
  const x = jwk.x
  const y = jwk.y
  if (typeof kid !== 'string' || kid === '') return null
  if (typeof x !== 'string' || x === '') return null
  if (typeof y !== 'string' || y === '') return null
  return { kid, kty: 'EC', crv: 'P-256', x, y }
}

/** 拉取并导入一个 JWKS 端点的全部验签公钥；网络/格式失败返回 null。 */
async function fetchAndImportJwks(
  jwksUrl: string,
): Promise<Map<string, webcrypto.CryptoKey> | null> {
  try {
    const res = await fetch(jwksUrl, { signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS) })
    if (!res.ok) return null
    const data: unknown = await res.json()
    if (typeof data !== 'object' || data === null || !('keys' in data) || !Array.isArray(data.keys))
      return null
    const keys = new Map<string, webcrypto.CryptoKey>()
    for (const raw of data.keys) {
      const jwk = asEcPublicJwk(raw)
      if (!jwk) continue
      keys.set(
        jwk.kid,
        await crypto.subtle.importKey(
          'jwk',
          { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true, key_ops: ['verify'] },
          { name: 'ECDSA', namedCurve: 'P-256' },
          true,
          ['verify'],
        ),
      )
    }
    return keys
  } catch {
    return null
  }
}

/** 拉取 JWKS（并发去重）并更新缓存；失败返回 null。 */
async function refetchJwks(jwksUrl: string): Promise<Map<string, webcrypto.CryptoKey> | null> {
  const inflight = jwksInflight.get(jwksUrl)
  if (inflight) return inflight
  const pending = fetchAndImportJwks(jwksUrl)
  jwksInflight.set(jwksUrl, pending)
  try {
    const keys = await pending
    if (keys) jwksCache.set(jwksUrl, { fetchedAt: Date.now(), keys })
    return keys
  } finally {
    jwksInflight.delete(jwksUrl)
  }
}

/** 取 kid 对应的验签公钥：缓存命中（TTL 内）直接用，否则重拉一次 JWKS 再查。 */
async function verifyKeyFor(jwksUrl: string, kid: string): Promise<webcrypto.CryptoKey | null> {
  const cached = jwksCache.get(jwksUrl)
  if (cached && Date.now() - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    const key = cached.keys.get(kid)
    if (key) return key
  }
  const keys = await refetchJwks(jwksUrl)
  return keys?.get(kid) ?? null
}

/** JWT 三段拆解 + base64url 解码（header/payload JSON、签名定长 64 字节）；格式坏返回 null。 */
function parseJwt(token: string): {
  signedPart: Uint8Array
  header: Record<string, unknown>
  payload: Record<string, unknown>
  signature: Uint8Array
} | null {
  const parts = token.split('.')
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) return null
  const [headerB64, payloadB64, signatureB64] = parts
  let header: unknown
  let payload: unknown
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'))
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof header !== 'object' || header === null) return null
  if (typeof payload !== 'object' || payload === null) return null
  const signature = new Uint8Array(Buffer.from(signatureB64, 'base64url'))
  if (signature.length !== 64) return null // P-256 的 r||s 定长
  return {
    signedPart: new TextEncoder().encode(`${headerB64}.${payloadB64}`),
    header: header as Record<string, unknown>,
    payload: payload as Record<string, unknown>,
    signature,
  }
}

/** aud 是否包含期望的 audience 或缺省资源名（aud 可为字符串或数组）。 */
function audienceAccepts(aud: unknown, audience: string): boolean {
  const audiences = Array.isArray(aud) ? aud : [aud]
  return audiences.includes(audience) || audiences.includes(DEFAULT_AUDIENCE)
}

/**
 * 校验 broker 签发的 access token（ES256 JWT）。
 * @returns 验签与声明全部通过时 { user: sub }；任何失败（含网络错误）返回 null。
 */
export async function verifyAccessToken(
  token: string,
  opts: VerifyAccessTokenOptions,
): Promise<VerifiedAccessToken | null> {
  try {
    const parsed = parseJwt(token)
    if (!parsed) return null
    const { header, payload } = parsed
    if (header.alg !== 'ES256') return null
    if (typeof header.kid !== 'string' || header.kid === '') return null

    const key = await verifyKeyFor(opts.jwksUrl, header.kid)
    if (!key) return null
    const signatureOk = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      parsed.signature,
      parsed.signedPart,
    )
    if (!signatureOk) return null

    const now = Math.floor(Date.now() / 1000)
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || now >= payload.exp)
      return null
    if (payload.iss !== opts.issuer) return null
    if (!audienceAccepts(payload.aud, opts.audience)) return null
    if (typeof payload.sub !== 'string' || payload.sub === '') return null
    return { user: payload.sub }
  } catch {
    return null
  }
}
