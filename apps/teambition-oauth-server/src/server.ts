import Fastify, { type FastifyInstance } from 'fastify'
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { type ServerConfig, loadConfig } from './config'
import { verifyPersonalToken } from './personalTokens'
import {
  getAppToken,
  exchangeUserId,
  exchangeDingtalkToken,
  fetchDingtalkUserInfo,
  refreshDingtalkToken,
  getCorpAccessToken,
} from './oauth'
import { buildOauthRoutes } from './oauthAs'

/**
 * Figma OAuth 授权 scope（空格分隔，名称以 figma/rest-api-spec OpenAPI 为准）：
 * - file_content:read        读文件/节点树（转代码、annotations）
 * - file_comments:read       读评论
 * - file_dev_resources:read  读 Dev resources
 * - file_metadata:read       读文件元数据（GET /files/:key/meta，原型/设计稿文件夹判定）
 * 升级 scope 后旧授权 token 不自动升级，客户端遇 403 Invalid scope 需引导重新 login。
 */
export const FIGMA_OAUTH_SCOPES =
  'file_content:read file_comments:read file_dev_resources:read file_metadata:read'

/** OAuth 依赖接口（便于测试注入 mock）。 */
export interface OauthDeps {
  getAppToken: typeof getAppToken
  exchangeUserId: typeof exchangeUserId
  exchangeGitlabToken: typeof exchangeGitlabToken
  refreshGitlabToken: typeof refreshGitlabToken
  exchangeFigmaToken: typeof exchangeFigmaToken
  refreshFigmaToken: typeof refreshFigmaToken
  exchangeDingtalkToken: typeof exchangeDingtalkToken
  fetchDingtalkUserInfo: typeof fetchDingtalkUserInfo
  refreshDingtalkToken: typeof refreshDingtalkToken
  getCorpAccessToken: typeof getCorpAccessToken
}

/** 用 code 换 GitLab access_token + refresh_token（POST /oauth/token, standard OAuth2）。 */
export async function exchangeGitlabToken(
  appId: string,
  appSecret: string,
  code: string,
  redirectUri: string,
  apiBase: string,
): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  const params = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  })
  const res = await fetch(`${apiBase}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`换取 GitLab access_token 失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
  }
  if (!data.access_token) throw new Error('换取 GitLab access_token 失败：响应缺少 access_token')
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? '',
    expiresIn: data.expires_in ?? 7200,
  }
}

/** 用 refresh_token 刷新 GitLab access_token（POST /oauth/token, grant_type=refresh_token）。 */
export async function refreshGitlabToken(
  appId: string,
  appSecret: string,
  refreshToken: string,
  redirectUri: string,
  apiBase: string,
): Promise<{ accessToken: string; expiresIn: number }> {
  const params = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
    redirect_uri: redirectUri,
  })
  const res = await fetch(`${apiBase}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`刷新 GitLab access_token 失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number }
  if (!data.access_token) throw new Error('刷新 GitLab access_token 失败：响应缺少 access_token')
  return { accessToken: data.access_token, expiresIn: data.expires_in ?? 7200 }
}

/** 用 code 换 Figma access_token + refresh_token（POST /api/oauth/token, standard OAuth2）。 */
export async function exchangeFigmaToken(
  appId: string,
  appSecret: string,
  code: string,
  redirectUri: string,
): Promise<{ accessToken: string; refreshToken: string; expiresIn: number; scope: string }> {
  const params = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  })
  const res = await fetch('https://api.figma.com/v1/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`换取 Figma access_token 失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    scope?: string
  }
  if (!data.access_token) throw new Error('换取 Figma access_token 失败：响应缺少 access_token')
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? '',
    expiresIn: data.expires_in ?? 86400,
    scope: data.scope ?? '',
  }
}

/**
 * 用 refresh_token 刷新 Figma access_token（POST /api/oauth/token, grant_type=refresh_token）。
 * Figma 刷新响应含 scope；与 FIGMA_OAUTH_SCOPES 对比，缺少任一期望 scope 时标记 needsReauth
 * （OAuth scope 无法经 refresh 升级，客户端需引导用户重新授权）。
 */
export async function refreshFigmaToken(
  appId: string,
  appSecret: string,
  refreshToken: string,
  redirectUri: string,
): Promise<{
  accessToken: string
  expiresIn: number
  scope: string
  needsReauth: boolean
}> {
  const params = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
    redirect_uri: redirectUri,
  })
  const res = await fetch('https://api.figma.com/v1/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`刷新 Figma access_token 失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number; scope?: string }
  if (!data.access_token) throw new Error('刷新 Figma access_token 失败：响应缺少 access_token')
  const scope = data.scope ?? ''
  const granted = new Set(scope.split(/\s+/).filter(Boolean))
  const needsReauth = FIGMA_OAUTH_SCOPES.split(' ').some((s) => !granted.has(s))
  return { accessToken: data.access_token, expiresIn: data.expires_in ?? 86400, scope, needsReauth }
}

const defaultDeps: OauthDeps = {
  getAppToken,
  exchangeUserId,
  exchangeGitlabToken,
  refreshGitlabToken,
  exchangeFigmaToken,
  refreshFigmaToken,
  exchangeDingtalkToken,
  fetchDingtalkUserInfo,
  refreshDingtalkToken,
  getCorpAccessToken,
}

/**
 * 构建 Fastify 实例（便于测试注入依赖）。
 * @param config 服务配置（appId/appSecret/apiBase/port）
 * @param deps oauth 依赖注入（测试用 mock）
 */
export const buildServer = (
  config: ServerConfig,
  deps: OauthDeps = defaultDeps,
): FastifyInstance => {
  const app = Fastify({ logger: false })
  buildOauthRoutes(app, {
    dingtalk:
      config.dingtalk.appKey && config.dingtalk.appSecret
        ? {
            appKey: config.dingtalk.appKey,
            appSecret: config.dingtalk.appSecret,
            corpId: process.env.DINGTALK_CORP_ID || undefined,
            exchange: deps.exchangeDingtalkToken,
            fetchUser: deps.fetchDingtalkUserInfo,
          }
        : undefined,
  })

  app.get('/healthz', async () => ({ status: 'ok' }))

  /** GET /auth/config — 下发客户端鉴权配置（appId/apiBase 等公开值，不含任何 secret）。 */
  app.get('/auth/config', async () => ({
    brokerUrl: config.publicUrl || '',
    teambition: { appId: config.appId, orgId: config.orgId || '' },
    gitlab: { appId: config.gitlab.appId, apiBase: config.gitlab.apiBase },
    figma: { appId: config.figma.appId },
    dingtalk: { appKey: config.dingtalk.appKey },
  }))

  /** GET /auth/teambition/authorize?redirect_uri=... — 返回拼好的 Teambition SSO URL。 */
  app.get('/auth/teambition/authorize', async (req, reply) => {
    const redirectUri = (req.query as { redirect_uri?: string }).redirect_uri
    if (!redirectUri) return reply.code(400).send({ error: '缺少 redirect_uri' })
    const state = Math.random().toString(36).slice(2)
    const params = new URLSearchParams({
      app_id: config.appId,
      redirect_uri: redirectUri,
      state,
    })
    return {
      authorizeUrl: `https://open.teambition.com/api/oauth/sso?${params.toString()}`,
    }
  })

  /** GET /auth/gitlab/authorize?redirect_uri=... — 返回拼好的 GitLab authorize URL。 */
  app.get('/auth/gitlab/authorize', async (req, reply) => {
    if (!config.gitlab.appId || !config.gitlab.apiBase) {
      return reply.code(500).send({ error: 'GitLab OAuth 未配置（GITLAB_APP_ID/GITLAB_API_BASE）' })
    }
    const redirectUri = (req.query as { redirect_uri?: string }).redirect_uri
    if (!redirectUri) return reply.code(400).send({ error: '缺少 redirect_uri' })
    const params = new URLSearchParams({
      client_id: config.gitlab.appId,
      redirect_uri: redirectUri,
      response_type: 'code',
    })
    return { authorizeUrl: `${config.gitlab.apiBase}/oauth/authorize?${params.toString()}` }
  })

  /** GET /auth/figma/authorize?redirect_uri=... — 返回拼好的 Figma authorize URL。 */
  app.get('/auth/figma/authorize', async (req, reply) => {
    if (!config.figma.appId) {
      return reply.code(500).send({ error: 'Figma OAuth 未配置（FIGMA_APP_ID）' })
    }
    const redirectUri = (req.query as { redirect_uri?: string }).redirect_uri
    if (!redirectUri) return reply.code(400).send({ error: '缺少 redirect_uri' })
    const state = Math.random().toString(36).slice(2)
    const params = new URLSearchParams({
      client_id: config.figma.appId,
      redirect_uri: redirectUri,
      scope: FIGMA_OAUTH_SCOPES,
      state,
      response_type: 'code',
    })
    return { authorizeUrl: `https://www.figma.com/oauth?${params.toString()}` }
  })

  /** GET /auth/dingtalk/authorize?redirect_uri=... — 返回拼好的钉钉 authorize URL。 */
  app.get('/auth/dingtalk/authorize', async (req, reply) => {
    if (!config.dingtalk.appKey) {
      return reply.code(500).send({ error: '钉钉 OAuth 未配置（DINGTALK_APP_KEY）' })
    }
    const redirectUri = (req.query as { redirect_uri?: string }).redirect_uri
    if (!redirectUri) return reply.code(400).send({ error: '缺少 redirect_uri' })
    const params = new URLSearchParams({
      client_id: config.dingtalk.appKey,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid',
      prompt: 'consent',
    })
    return { authorizeUrl: `https://login.dingtalk.com/oauth2/auth?${params.toString()}` }
  })

  /** POST /auth/exchange — SSO code 换 userId（登录时用一次）。 */
  app.post('/auth/exchange', async (req, reply) => {
    const { code } = req.body as { code?: string }
    if (!code) return reply.code(400).send({ error: '缺少 code' })
    try {
      const appToken = await deps.getAppToken(config.appId, config.appSecret, config.apiBase)
      const result = await deps.exchangeUserId(appToken.appToken, code, config.apiBase)
      return { ...result, orgId: config.orgId || '' }
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message })
    }
  })

  /** GET /auth/appToken — 换 appToken 返回给 CLI（每次独立，不复用）。 */
  app.get('/auth/appToken', async (_req, reply) => {
    try {
      const result = await deps.getAppToken(config.appId, config.appSecret, config.apiBase)
      return result
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message })
    }
  })

  /** POST /auth/gitlab/exchange — code 换 GitLab access_token + refresh_token。 */
  app.post('/auth/gitlab/exchange', async (req, reply) => {
    const { code, redirectUri } = req.body as { code?: string; redirectUri?: string }
    if (!code) return reply.code(400).send({ error: '缺少 code' })
    if (!redirectUri) return reply.code(400).send({ error: '缺少 redirectUri' })
    if (!config.gitlab.appId || !config.gitlab.appSecret) {
      return reply
        .code(500)
        .send({ error: 'GitLab OAuth 未配置（GITLAB_APP_ID/GITLAB_APP_SECRET）' })
    }
    try {
      const result = await deps.exchangeGitlabToken(
        config.gitlab.appId,
        config.gitlab.appSecret,
        code,
        redirectUri,
        config.gitlab.apiBase,
      )
      return { ...result, apiBase: config.gitlab.apiBase }
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message })
    }
  })

  /** POST /auth/gitlab/refresh — refresh_token 刷新 GitLab access_token。 */
  app.post('/auth/gitlab/refresh', async (req, reply) => {
    const { refreshToken, redirectUri } = req.body as {
      refreshToken?: string
      redirectUri?: string
    }
    if (!refreshToken) return reply.code(400).send({ error: '缺少 refreshToken' })
    if (!redirectUri) return reply.code(400).send({ error: '缺少 redirectUri' })
    if (!config.gitlab.appId || !config.gitlab.appSecret) {
      return reply
        .code(500)
        .send({ error: 'GitLab OAuth 未配置（GITLAB_APP_ID/GITLAB_APP_SECRET）' })
    }
    try {
      const result = await deps.refreshGitlabToken(
        config.gitlab.appId,
        config.gitlab.appSecret,
        refreshToken,
        redirectUri,
        config.gitlab.apiBase,
      )
      return result
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message })
    }
  })

  /** POST /auth/figma/exchange — code 换 Figma access_token + refresh_token。 */
  app.post('/auth/figma/exchange', async (req, reply) => {
    const { code, redirectUri } = req.body as { code?: string; redirectUri?: string }
    if (!code) return reply.code(400).send({ error: '缺少 code' })
    if (!redirectUri) return reply.code(400).send({ error: '缺少 redirectUri' })
    if (!config.figma.appId || !config.figma.appSecret) {
      return reply.code(500).send({ error: 'Figma OAuth 未配置（FIGMA_APP_ID/FIGMA_APP_SECRET）' })
    }
    try {
      const result = await deps.exchangeFigmaToken(
        config.figma.appId,
        config.figma.appSecret,
        code,
        redirectUri,
      )
      return result
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message })
    }
  })

  /** POST /auth/figma/refresh — refresh_token 刷新 Figma access_token。 */
  app.post('/auth/figma/refresh', async (req, reply) => {
    const { refreshToken, redirectUri } = req.body as {
      refreshToken?: string
      redirectUri?: string
    }
    if (!refreshToken) return reply.code(400).send({ error: '缺少 refreshToken' })
    if (!redirectUri) return reply.code(400).send({ error: '缺少 redirectUri' })
    if (!config.figma.appId || !config.figma.appSecret) {
      return reply.code(500).send({ error: 'Figma OAuth 未配置（FIGMA_APP_ID/FIGMA_APP_SECRET）' })
    }
    try {
      const result = await deps.refreshFigmaToken(
        config.figma.appId,
        config.figma.appSecret,
        refreshToken,
        redirectUri,
      )
      return result
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message })
    }
  })

  /** POST /auth/dingtalk/exchange — authCode 换钉钉 accessToken + refreshToken。 */
  app.post('/auth/dingtalk/exchange', async (req, reply) => {
    const { authCode, redirectUri } = req.body as { authCode?: string; redirectUri?: string }
    if (!authCode) return reply.code(400).send({ error: '缺少 authCode' })
    if (!redirectUri) return reply.code(400).send({ error: '缺少 redirectUri' })
    if (!config.dingtalk.appKey || !config.dingtalk.appSecret) {
      return reply
        .code(500)
        .send({ error: '钉钉 OAuth 未配置（DINGTALK_APP_KEY/DINGTALK_APP_SECRET）' })
    }
    try {
      const result = await deps.exchangeDingtalkToken(
        config.dingtalk.appKey,
        config.dingtalk.appSecret,
        authCode,
      )
      return result
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message })
    }
  })

  /** POST /auth/dingtalk/refresh — refreshToken 刷新钉钉 accessToken。 */
  app.post('/auth/dingtalk/refresh', async (req, reply) => {
    const { refreshToken, redirectUri } = req.body as {
      refreshToken?: string
      redirectUri?: string
    }
    if (!refreshToken) return reply.code(400).send({ error: '缺少 refreshToken' })
    if (!redirectUri) return reply.code(400).send({ error: '缺少 redirectUri' })
    if (!config.dingtalk.appKey || !config.dingtalk.appSecret) {
      return reply
        .code(500)
        .send({ error: '钉钉 OAuth 未配置（DINGTALK_APP_KEY/DINGTALK_APP_SECRET）' })
    }
    try {
      const result = await deps.refreshDingtalkToken(
        config.dingtalk.appKey,
        config.dingtalk.appSecret,
        refreshToken,
      )
      return result
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message })
    }
  })

  /** GET /auth/dingtalk/corpToken — 获取钉钉企业级 access_token。 */
  app.get('/auth/dingtalk/corpToken', async (_req, reply) => {
    if (!config.dingtalk.appKey || !config.dingtalk.appSecret) {
      return reply
        .code(500)
        .send({ error: '钉钉 OAuth 未配置（DINGTALK_APP_KEY/DINGTALK_APP_SECRET）' })
    }
    try {
      const result = await deps.getCorpAccessToken(
        config.dingtalk.appKey,
        config.dingtalk.appSecret,
      )
      return result
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message })
    }
  })

  /** POST /auth/personal-token/verify — 校验人员接入 token（easywork-mcp http 模式每请求鉴权用）。 */
  app.post('/auth/personal-token/verify', async (req, reply) => {
    const body: unknown = req.body ?? {}
    const token =
      typeof body === 'object' && body !== null && 'token' in body && typeof body.token === 'string'
        ? body.token
        : ''
    if (!token) return reply.code(400).send({ error: '缺少 token' })
    const hit = verifyPersonalToken(token)
    return hit ? { ok: true, user: hit.user } : { ok: false }
  })

  return app
}

const start = async (): Promise<void> => {
  const config = loadConfig()
  const app = buildServer(config)
  try {
    await app.listen({ port: config.port, host: '0.0.0.0' })
    console.log(`teambition-oauth-server listening on :${config.port}`)
  } catch (e) {
    console.error(e)
    process.exit(1)
  }
}

const isMain = (): boolean => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
  } catch {
    return false
  }
}
if (isMain()) start()
