/**
 * HTTP 传输入口（EASYWORK_TRANSPORT=http）：Streamable HTTP + 登录回调路由。
 *
 * - POST/GET/DELETE /mcp：MCP Streamable HTTP，每个 session 独立 McpServer + transport；
 * - GET /.well-known/oauth-protected-resource：RFC 9728 RS metadata（oauth 模式配套，
 *   公开端点，告知宿主去哪个 AS 授权、访问什么 resource）；
 * - GET /callback/<loginId>：各平台 OAuth 回调（remote login 的授权 code 送达通道），
 *   浏览器在内网可直接访问本服务端口，broker 无需任何改造。
 *
 * 每个 session 的工具执行都包在 runWithSessionTokens 作用域内：login 写入、packages
 * 读 token 全部走会话内存，磁盘零凭据；进程重启/会话关闭即失效，需重新 login。
 * 鉴权按 EASYWORK_AUTH_MODE（personal/oauth/static/none，见 auth.ts）；oauth 模式下
 * /mcp 401 带 WWW-Authenticate resource_metadata 指向 RS metadata。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createMcpServer } from './server'
import {
  authorize,
  authMode,
  withAuthorizedTokens,
  type AuthorizeResult as AuthResult,
  type AuthMode,
} from './auth'

const MAX_BODY_BYTES = 10 * 1024 * 1024
const LOGIN_TIMEOUT_MS = 5 * 60_000

interface SessionEntry {
  transport: StreamableHTTPServerTransport
  server: McpServer
}

const sessions = new Map<string, SessionEntry>()
const loginWaiters = new Map<string, (code: string) => void>()

/** 是否以 HTTP 传输启动（缺省 stdio）。 */
export function isHttpMode(): boolean {
  return process.env.EASYWORK_TRANSPORT === 'http'
}

function httpPort(): number {
  return Number(process.env.EASYWORK_PORT ?? 3002)
}

/** 浏览器可达的本服务外部地址（OAuth redirect_uri 前缀）；内网部署时配 EASYWORK_PUBLIC_URL。 */
export function httpPublicBaseUrl(): string {
  return process.env.EASYWORK_PUBLIC_URL ?? `http://127.0.0.1:${httpPort()}`
}

/**
 * 等待指定 loginId 的 OAuth 回调 code（remote login 两步式用）。回调到达返回 code，超时抛错。
 * @param loginId login 第一步生成的会话内登录 id
 */
export function waitForLoginCode(loginId: string, timeoutMs = LOGIN_TIMEOUT_MS): Promise<string> {
  // executor 形态：engines 承诺 node>=20，Promise.withResolvers（node21+）不可用
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      loginWaiters.delete(loginId)
      reject(new Error('登录超时：5 分钟内未完成浏览器授权，请重新发起登录'))
    }, timeoutMs)
    loginWaiters.set(loginId, (code) => {
      clearTimeout(timer)
      loginWaiters.delete(loginId)
      resolve(code)
    })
  })
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function isInitializeBody(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'method' in parsed &&
      parsed.method === 'initialize'
    )
  } catch {
    return false
  }
}

async function handleMcp(
  req: IncomingMessage,
  res: ServerResponse,
  auth: AuthResult,
): Promise<void> {
  const sidHeader = req.headers['mcp-session-id']
  const sid = Array.isArray(sidHeader) ? sidHeader[0] : sidHeader
  const raw = req.method === 'POST' ? await readBody(req) : ''

  if (typeof sid === 'string' && sessions.has(sid)) {
    const entry = sessions.get(sid)!
    const parsedBody = raw ? JSON.parse(raw) : undefined
    await withAuthorizedTokens(auth, () => entry.transport.handleRequest(req, res, parsedBody))
    return
  }

  if (req.method === 'POST' && isInitializeBody(raw)) {
    const sessionId = randomUUID()
    const entry: SessionEntry = {
      transport: new StreamableHTTPServerTransport({ sessionIdGenerator: () => sessionId }),
      server: createMcpServer(),
    }
    entry.transport.onclose = () => sessions.delete(sessionId)
    sessions.set(sessionId, entry)
    await withAuthorizedTokens(auth, async () => {
      await entry.server.connect(entry.transport)
      await entry.transport.handleRequest(req, res, JSON.parse(raw))
    })
    return
  }

  res.writeHead(400, { 'Content-Type': 'application/json' })
  res.end(
    JSON.stringify({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Bad Request: no valid session' },
      id: null,
    }),
  )
}

/** RFC 9728 RS metadata：公开端点，告知宿主本资源的授权服务器与 scope（oauth 模式配套）。 */
function handleProtectedResourceMetadata(res: ServerResponse): void {
  const brokerUrl = (process.env.EASYWORK_BROKER_URL ?? '').replace(/\/+$/, '')
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(
    JSON.stringify({
      resource: `${httpPublicBaseUrl().replace(/\/+$/, '')}/mcp`,
      authorization_servers: [`${brokerUrl}/.well-known/oauth-authorization-server`],
      scopes_supported: ['easywork:all'],
    }),
  )
}

/** 启动日志里的鉴权模式说明。 */
function authModeLabel(mode: AuthMode): string {
  if (mode === 'personal') return 'personal 模式（broker 校验、按人隔离）'
  if (mode === 'oauth')
    return 'oauth 模式（OAuth 2.1 资源服务器：Bearer access token 经 broker JWKS 验签、按人隔离；RS metadata 见 /.well-known/oauth-protected-resource）'
  if (mode === 'static') return 'static 模式（共享口令，全部请求同一 token 池）'
  return '⚠ 未配置鉴权（EASYWORK_AUTH_MODE=personal/oauth 或 EASYWORK_HTTP_TOKEN），任意内网请求可访问'
}

/**
 * MCP 2.0 传输安全要求：校验 Origin 防 DNS rebinding（无效 Origin 回 403）。
 * 策略：无 Origin（CLI 宿主）放行；同源（Origin host == 请求 Host）放行；
 * 其余需命中 EASYWORK_ALLOWED_ORIGINS 白名单（逗号分隔），否则拒绝。
 * @returns true 表示拒绝（调用方回 403）
 */
function validateOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin === '') return false
  let host: string
  try {
    host = new URL(origin).host
  } catch {
    return true
  }
  if (host && host === req.headers.host) return false
  const allowed = (process.env.EASYWORK_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  return !allowed.includes(origin)
}

function handleLoginCallback(res: ServerResponse, url: URL): void {
  const loginId = decodeURIComponent(url.pathname.slice('/callback/'.length))
  const code = url.searchParams.get('code')
  const waiter = loginWaiters.get(loginId)
  if (!waiter || !code) {
    res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end('<html><body><h1>无效或过期的登录回调，请重新发起登录</h1></body></html>')
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end('<html><body><h1>登录成功，可关闭此页面</h1></body></html>')
  waiter(code)
}

/** 启动 HTTP server（阻塞至进程退出；由入口在 http 模式下调用）。 */
export async function startHttpServer(): Promise<void> {
  const httpServer = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    if (url.pathname === '/mcp') {
      const originReject = validateOrigin(req)
      if (originReject) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('forbidden origin')
        return
      }
      authorize(req, url)
        .then((auth) => {
          if (!auth.ok) {
            const headers: Record<string, string> = { 'Content-Type': 'text/plain; charset=utf-8' }
            // oauth 模式 401 必带 RFC 9728 resource_metadata：宿主据此发现 RS metadata 并发起授权。
            if (authMode() === 'oauth') {
              const metadataUrl = `${httpPublicBaseUrl().replace(/\/+$/, '')}/.well-known/oauth-protected-resource`
              headers['WWW-Authenticate'] =
                `Bearer realm="easywork-mcp", resource_metadata="${metadataUrl}"`
            }
            res.writeHead(auth.status ?? 401, headers)
            res.end('unauthorized')
            return
          }
          return handleMcp(req, res, auth)
        })
        .catch((e: unknown) => {
          console.error('[http] /mcp 处理失败：', e)
          if (!res.headersSent) res.writeHead(500)
          res.end()
        })
      return
    }
    if (req.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource') {
      // 不鉴权：发现端点本身必须公开，宿主未持 token 时也要能读到。
      handleProtectedResourceMetadata(res)
      return
    }
    if (url.pathname.startsWith('/callback/')) {
      // 不鉴权：loginId 是随机一次性能力凭证，仅用于送达 OAuth code，无 code 时无意义。
      handleLoginCallback(res, url)
      return
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('not found')
  })
  httpServer.listen(httpPort(), '0.0.0.0', () => {
    console.error(
      `easywork-mcp http 传输已启动：http://0.0.0.0:${httpPort()}/mcp（${authModeLabel(authMode())}）`,
    )
  })
}
