/**
 * OAuth 2.1 授权服务器（AS，MCP 授权用）。
 *
 * 身份源双路：钉钉扫码登录（主，opts.dingtalk 注入）或人员 token（ewp_，后备）。
 * 吊销统一走黑名单（denied-users.json，denyUser）；ewp_ 记录删除配合 deny。
 * code / refresh_token / client_id 均随机 ≥32 字节 base64url，code 与 refresh 存
 * 内存 Map（进程重启即失效，重新 authorize 即可，接受）。
 */
import {
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign as cryptoSign,
} from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { isUserDenied, verifyPersonalToken } from './personalTokens'

/** EC JWK（node 无 DOM lib，自定义最小结构）。 */
export interface EcJwk {
  kty: 'EC'
  crv: 'P-256'
  x: string
  y: string
  d?: string
  [key: string]: unknown
}

/** AS 签名密钥：EC P-256，私钥 JWK 形态 + kid。 */
export interface AsKeys {
  /** 私钥 JWK（含 d；仅落盘于 600 权限文件，内存持有） */
  privateJwk: EcJwk
  /** 公钥 JWK（无 d；JWKS 下发用） */
  publicJwk: EcJwk
  kid: string
}

/** access token JWT claims（契约：iss/aud/sub/iat/exp/scope）。 */
export interface AccessTokenClaims {
  iss: string
  aud: string
  sub: string
  iat: number
  exp: number
  scope: string
}

/** buildOauthRoutes 可注入项（时间/随机/token 文件，测试用；缺省真实实现）。 */
export interface OauthAsOptions {
  issuer?: string
  /** 密钥文件路径（缺省 <EASYWORK_HOME>/.as-keys.json） */
  keysFile?: string
  /** 人员 token 存储文件（吊销阻断检查用；缺省 personalTokensFile()） */
  personalTokensFile?: string
  now?: () => number
  random?: (size: number) => Buffer
  /** CIMD 拉取用 fetch（测试注入） */
  fetch?: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => Promise<Response>
  /** 钉钉扫码登录（授权页主身份源；不配则仅 ewp_ token 表单） */
  dingtalk?: {
    appKey: string
    appSecret: string
    /** 企业校验：配置后仅该 corpId 的钉钉用户可通过 */
    corpId?: string
    exchange: (
      appKey: string,
      appSecret: string,
      authCode: string,
    ) => Promise<{ accessToken: string }>
    fetchUser: (accessToken: string) => Promise<{ nick: string; unionId: string; corpId?: string }>
  }
}

/** 密钥文件默认路径：<EASYWORK_HOME 或 ~/.easywork>/.as-keys.json。 */
export function asKeysFile(
  home = process.env.EASYWORK_HOME ?? join(homedir(), '.easywork'),
): string {
  return join(home, '.as-keys.json')
}

/**
 * 加载（或首启生成并落盘，权限 600）AS 签名密钥。
 * @param file 密钥文件路径，缺省 <EASYWORK_HOME>/.as-keys.json
 */
export function loadOrCreateAsKeys(file = asKeysFile()): AsKeys {
  if (existsSync(file)) {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as AsKeys
    return { ...parsed, publicJwk: stripD(parsed.privateJwk) }
  }
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const privateJwk = privateKey.export({ format: 'jwk' }) as EcJwk
  const publicJwk = stripD(privateJwk)
  const keys: AsKeys = { privateJwk, publicJwk, kid: randomBytes(8).toString('hex') }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(keys, null, 2) + '\n', 'utf8')
  chmodSync(file, 0o600)
  return keys
}

/** 去掉私钥分量 d，得到公钥 JWK。 */
function stripD(jwk: EcJwk): EcJwk {
  const { d, ...publicJwk } = jwk
  void d
  return publicJwk
}

/** DER ECDSA 签名转 JWT 用的 P1364（r‖s）裸签名。 */
function derToP1364(der: Buffer): Buffer {
  const parts: Buffer[] = []
  let offset = 2
  while (offset < der.length && parts.length < 2) {
    const len = der[offset + 1]
    const start = offset + 2
    let value = der.subarray(start, start + len)
    if (value[0] === 0) value = value.subarray(1) // 去除符号位前导 0
    const padded = Buffer.concat([Buffer.alloc(32 - value.length), value])
    parts.push(padded)
    offset = start + len
  }
  return Buffer.concat(parts)
}

/**
 * 用 AS 密钥签发 ES256 JWT（access token）。
 * @param claims JWT claims
 * @param keys AS 签名密钥
 */
export function signAccessToken(claims: AccessTokenClaims, keys: AsKeys): string {
  const header = { alg: 'ES256', typ: 'JWT', kid: keys.kid }
  const enc = (value: string | Buffer): string => Buffer.from(value).toString('base64url')
  const signingInput = `${enc(JSON.stringify(header))}.${enc(JSON.stringify(claims))}`
  const key = createPrivateKey({ key: keys.privateJwk, format: 'jwk' })
  const der = cryptoSign('sha256', Buffer.from(signingInput), key)
  return `${signingInput}.${enc(derToP1364(der))}`
}

/** PKCE S256：BASE64URL(SHA256(code_verifier))。 */
export function pkceS256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

/** 已注册 client（DCR 产物）。 */
interface ClientRecord {
  clientId: string
  redirectUris: string[]
  clientName?: string
}

/** 授权码记录（5 分钟单次）。 */
interface CodeRecord {
  clientId: string
  redirectUri: string
  codeChallenge: string
  user: string
  resource: string
  expiresAt: number
  used: boolean
}

/** refresh token 记录（轮换制：用一次即作废）。 */
interface RefreshRecord {
  clientId: string
  user: string
  resource: string
  used: boolean
}

/** AS metadata（RFC 8414）。 */
interface AsMetadata {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  registration_endpoint: string
  jwks_uri: string
  response_types_supported: string[]
  grant_types_supported: string[]
  token_endpoint_auth_methods_supported: string[]
  code_challenge_methods_supported: string[]
  scopes_supported: string[]
}

/** authorize 页透传的 OAuth 参数（隐藏字段）。 */
const AUTHORIZE_PARAMS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'code_challenge',
  'code_challenge_method',
  'state',
  'resource',
] as const

/** 表单与 query 共用的参数读取（同一批键）。 */
type AuthorizeParams = Record<(typeof AUTHORIZE_PARAMS)[number], string | undefined>

function readParams(source: unknown): AuthorizeParams {
  const params = {} as AuthorizeParams
  const obj = (typeof source === 'object' && source !== null ? source : {}) as Record<
    string,
    unknown
  >
  for (const key of AUTHORIZE_PARAMS) {
    const value = obj[key]
    if (typeof value === 'string' && value !== '') params[key] = value
  }
  return params
}

/**
 * 在 Fastify 实例上挂载 OAuth 2.1 AS 全部 6 条路由。
 * @param app Fastify 实例
 * @param opts issuer / 密钥与随机时间注入（测试用）
 */
export function buildOauthRoutes(app: FastifyInstance, opts: OauthAsOptions = {}): void {
  const issuer = opts.issuer ?? process.env.OAUTH_PUBLIC_URL ?? 'http://127.0.0.1:3001'
  const keys = loadOrCreateAsKeys(opts.keysFile)
  const tokensFile = opts.personalTokensFile
  const now = opts.now ?? ((): number => Date.now())
  const fetcher =
    opts.fetch ??
    ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => fetch(input, init))
  const cimdCache = new Map<string, { redirectUris: string[]; fetchedAt: number }>()
  const random = opts.random ?? ((size: number) => randomBytes(size))
  const verify = (token: string): { user: string } | null =>
    tokensFile ? verifyPersonalToken(token, tokensFile) : verifyPersonalToken(token)
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body as string)))
    },
  )

  const dingtalk = opts.dingtalk
  const isDenied = (user: string): boolean => isUserDenied(user, tokensFile)
  const dingSessions = new Map<string, { params: AuthorizeParams; expiresAt: number }>()

  /** 签发授权码并 302 回宿主 redirect_uri（ewp_ 与钉钉两条身份路径共用）。 */
  const issueCodeAndRedirect = (
    reply: FastifyReply,
    params: AuthorizeParams,
    user: string,
  ): void => {
    const code = newToken()
    codes.set(code, {
      clientId: params.client_id!,
      redirectUri: params.redirect_uri!,
      codeChallenge: params.code_challenge!,
      user,
      resource: params.resource ?? 'easywork-mcp',
      expiresAt: now() + 5 * 60 * 1000,
      used: false,
    })
    const callback = new URL(params.redirect_uri!)
    callback.searchParams.set('code', code)
    if (params.state !== undefined) callback.searchParams.set('state', params.state)
    callback.searchParams.set('iss', issuer) // RFC 9207：MCP 2.0 宿主校验 issuer 一致性
    reply.code(302).redirect(callback.toString())
  }

  const clients = new Map<string, ClientRecord>()
  const codes = new Map<string, CodeRecord>()
  const refreshTokens = new Map<string, RefreshRecord>()

  const newToken = (): string => random(32).toString('base64url')

  const issueTokens = (user: string, clientId: string, resource: string): object => {
    const issuedAt = Math.floor(now() / 1000)
    const refreshToken = newToken()
    refreshTokens.set(refreshToken, { clientId, user, resource, used: false })
    const accessToken = signAccessToken(
      {
        iss: issuer,
        aud: resource,
        sub: user,
        iat: issuedAt,
        exp: issuedAt + 600,
        scope: 'easywork:all',
      },
      keys,
    )
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 600,
      refresh_token: refreshToken,
      scope: 'easywork:all',
    }
  }

  const asMetadata = (): AsMetadata => ({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    jwks_uri: `${issuer}/.well-known/jwks.json`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ['easywork:all'],
  })

  /** GET /.well-known/oauth-authorization-server — AS metadata（RFC 8414）。 */
  app.get('/.well-known/oauth-authorization-server', async (): Promise<AsMetadata> => asMetadata())

  /** GET /.well-known/openid-configuration — OIDC Discovery 别名（MCP 2.0 宿主可选发现路径）。 */
  app.get('/.well-known/openid-configuration', async (): Promise<AsMetadata> => asMetadata())

  /** POST /oauth/register — RFC 7591 动态客户端注册（public client，无认证）。 */
  app.post('/oauth/register', async (req, reply) => {
    const body = (req.body ?? {}) as { client_name?: string; redirect_uris?: unknown }
    const redirectUris = body.redirect_uris
    if (
      !Array.isArray(redirectUris) ||
      redirectUris.length === 0 ||
      !redirectUris.every((uri) => typeof uri === 'string' && /^https?:\/\//.test(uri))
    ) {
      return reply.code(400).send({ error: 'invalid_redirect_uri' })
    }
    const clientId = newToken()
    clients.set(clientId, {
      clientId,
      redirectUris: redirectUris as string[],
      clientName: typeof body.client_name === 'string' ? body.client_name : undefined,
    })
    return reply.code(201).send({ client_id: clientId })
  })

  /** GET /oauth/authorize — 身份选择页：钉钉扫码（主）或 ewp_ token 表单（后备）。 */
  app.get('/oauth/authorize', async (req, reply) => {
    const params = readParams(req.query)
    const invalid = await validateAuthorizeParams(params, clients, cimdCache, fetcher, now)
    if (invalid) return reply.code(400).send(invalid)
    const query = new URLSearchParams(
      AUTHORIZE_PARAMS.filter((key) => params[key] !== undefined).map(
        (key) => [key, params[key]!] as [string, string],
      ),
    ).toString()
    const hidden = AUTHORIZE_PARAMS.filter((key) => params[key] !== undefined)
      .map((key) => `<input type="hidden" name="${key}" value="${escapeHtml(params[key]!)}">`)
      .join('')
    const dingLink = dingtalk
      ? `<p><a href="/oauth/dingtalk/start?${query}">使用钉钉扫码登录（推荐）</a></p><hr>`
      : ''
    return reply
      .type('text/html; charset=utf-8')
      .send(
        `<!doctype html><html><body>${dingLink}` +
          `<form method="post" action="/oauth/authorize">${hidden}` +
          `<label>人员 token（ewp_）<input type="password" name="token" required></label>` +
          `<button type="submit">授权</button></form></body></html>`,
      )
  })

  /** GET /oauth/dingtalk/start — 暂存 MCP OAuth 参数后跳钉钉扫码。 */
  app.get('/oauth/dingtalk/start', async (req, reply) => {
    if (!dingtalk) return reply.code(404).send({ error: 'not_found' })
    const params = readParams(req.query)
    const invalid = await validateAuthorizeParams(params, clients, cimdCache, fetcher, now)
    if (invalid) return reply.code(400).send(invalid)
    const dingState = newToken()
    dingSessions.set(dingState, { params, expiresAt: now() + 5 * 60 * 1000 })
    const authorizeUrl = new URL('https://login.dingtalk.com/oauth2/auth')
    authorizeUrl.search = new URLSearchParams({
      client_id: dingtalk.appKey,
      redirect_uri: `${issuer}/oauth/dingtalk/callback`,
      response_type: 'code',
      scope: 'openid Corpid',
      prompt: 'consent',
      state: dingState,
    }).toString()
    return reply.code(302).redirect(authorizeUrl.toString())
  })

  /** GET /oauth/dingtalk/callback — 钉钉扫码回调：换身份 → 企业/黑名单校验 → 签发授权码。 */
  app.get('/oauth/dingtalk/callback', async (req, reply) => {
    if (!dingtalk) return reply.code(404).send({ error: 'not_found' })
    const q = (req.query ?? {}) as { authCode?: string; auth_code?: string; state?: string }
    const authCode = q.authCode ?? q.auth_code
    const session = dingSessions.get(q.state ?? '')
    if (!authCode || !session) {
      return reply
        .code(400)
        .type('text/html; charset=utf-8')
        .send('授权会话无效或已过期，请重新发起')
    }
    dingSessions.delete(q.state!)
    try {
      const { accessToken } = await dingtalk.exchange(dingtalk.appKey, dingtalk.appSecret, authCode)
      const user = await dingtalk.fetchUser(accessToken)
      if (dingtalk.corpId && user.corpId !== dingtalk.corpId) {
        return reply.code(403).type('text/html; charset=utf-8').send('仅限本企业钉钉账号登录')
      }
      if (isDenied(user.nick)) {
        return reply.code(403).type('text/html; charset=utf-8').send('该账号已被停用，请联系管理员')
      }
      issueCodeAndRedirect(reply, session.params, user.nick)
    } catch (err) {
      return reply.code(502).send({ error: `钉钉登录失败：${(err as Error).message}` })
    }
  })

  /** POST /oauth/authorize — 验 ewp_ token 通过后 302 回 redirect_uri 带 code/state。 */
  app.post('/oauth/authorize', async (req, reply) => {
    const params = readParams(req.body)
    const invalid = await validateAuthorizeParams(params, clients, cimdCache, fetcher, now)
    if (invalid) return reply.code(400).send(invalid)
    const form = (req.body ?? {}) as { token?: unknown }
    const token = typeof form.token === 'string' ? form.token : ''
    const hit = token ? verify(token) : null
    if (!hit) return reply.code(400).send({ error: 'invalid_token' })
    if (isDenied(hit.user)) return reply.code(403).send({ error: '该用户已被停用' })
    issueCodeAndRedirect(reply, params, hit.user)
  })

  /** POST /oauth/token — authorization_code（PKCE S256）/ refresh_token（轮换）。 */
  app.post('/oauth/token', async (req, reply) => {
    const form = (req.body ?? {}) as Record<string, string>
    if (form.grant_type === 'authorization_code') {
      const record = codes.get(form.code ?? '')
      if (
        !record ||
        record.used ||
        record.expiresAt < now() ||
        record.clientId !== form.client_id ||
        record.redirectUri !== form.redirect_uri ||
        typeof form.code_verifier !== 'string' ||
        pkceS256(form.code_verifier) !== record.codeChallenge
      ) {
        return reply.code(400).send({ error: 'invalid_grant' })
      }
      record.used = true
      return issueTokens(record.user, record.clientId, record.resource)
    }
    if (form.grant_type === 'refresh_token') {
      const record = refreshTokens.get(form.refresh_token ?? '')
      if (!record || record.used || isDenied(record.user)) {
        return reply.code(400).send({ error: 'invalid_grant' })
      }
      record.used = true
      return issueTokens(record.user, record.clientId, record.resource)
    }
    return reply.code(400).send({ error: 'unsupported_grant_type' })
  })

  /** GET /.well-known/jwks.json — 仅公钥。 */
  app.get('/.well-known/jwks.json', async () => ({
    keys: [
      {
        kty: 'EC',
        crv: 'P-256',
        x: keys.publicJwk.x,
        y: keys.publicJwk.y,
        kid: keys.kid,
        alg: 'ES256',
        use: 'sig',
      },
    ],
  }))
}

/**
 * authorize 参数校验：response_type=S256 等 + client 解析（DCR 注册命中，或 SEP-991
 * Client ID Metadata Document：client_id 即 metadata document URL，按需拉取验证 redirect_uris）。
 */
async function validateAuthorizeParams(
  params: AuthorizeParams,
  clients: Map<string, ClientRecord>,
  cimdCache: Map<string, { redirectUris: string[]; fetchedAt: number }>,
  fetcher: typeof fetch,
  now: () => number,
): Promise<{ error: string } | null> {
  if (params.response_type !== 'code') return { error: 'unsupported_response_type' }
  if (!params.client_id) return { error: 'missing client_id' }
  if (!params.redirect_uri) return { error: 'invalid_redirect_uri' }
  if (params.code_challenge_method !== 'S256' || !params.code_challenge) {
    return { error: 'invalid_request' }
  }
  const registered = clients.get(params.client_id)
  if (registered) {
    return registered.redirectUris.includes(params.redirect_uri)
      ? null
      : { error: 'invalid_redirect_uri' }
  }
  // CIMD（MCP 2.0 推荐注册机制）：client_id 是 metadata document URL 时拉取校验（5min 缓存）
  if (!/^https?:\/\//.test(params.client_id)) return { error: 'unauthorized_client' }
  let uris: string[] | null = null
  const cached = cimdCache.get(params.client_id)
  if (cached && now() - cached.fetchedAt < 5 * 60_000) {
    uris = cached.redirectUris
  } else {
    try {
      const res = await fetcher(params.client_id, { signal: AbortSignal.timeout(5_000) })
      if (!res.ok) return { error: 'unauthorized_client' }
      const doc: unknown = await res.json()
      const list =
        typeof doc === 'object' && doc !== null && 'redirect_uris' in doc
          ? doc.redirect_uris
          : undefined
      if (Array.isArray(list) && list.every((u) => typeof u === 'string')) {
        uris = list
        cimdCache.set(params.client_id, { redirectUris: list, fetchedAt: now() })
      }
    } catch {
      // 拉取失败按未注册处理
    }
  }
  if (!uris) return { error: 'unauthorized_client' }
  return uris.includes(params.redirect_uri) ? null : { error: 'invalid_redirect_uri' }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}
