import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildServer, type OauthDeps } from '../src/server'

const config = {
  appId: 'test-app',
  appSecret: 'test-secret',
  apiBase: 'https://open.teambition.com/api',
  port: 0,
  publicUrl: 'http://broker.example:3001',
  orgId: 'test-org',
  gitlab: { appId: 'gl-app', appSecret: 'gl-secret', apiBase: 'http://10.0.0.110' },
  figma: { appId: 'fig-app', appSecret: 'fig-secret' },
  dingtalk: { appKey: 'dt-key', appSecret: 'dt-secret' },
}

/** 构建 mock oauth deps，返回固定结果。 */
function mockDeps(overrides?: Partial<OauthDeps>): OauthDeps {
  return {
    getAppToken: async () => ({ appToken: 'mock-app-token', expire: 7200 }),
    exchangeUserId: async () => ({ userId: 'mock-user' }),
    exchangeGitlabToken: async () => ({
      accessToken: 'gl-access-token',
      refreshToken: 'gl-refresh-token',
      expiresIn: 7200,
    }),
    refreshGitlabToken: async () => ({ accessToken: 'gl-new-access', expiresIn: 7200 }),
    exchangeFigmaToken: async () => ({
      accessToken: 'fig-access-token',
      refreshToken: 'fig-refresh-token',
      expiresIn: 86400,
      scope: 'file_content:read file_comments:read file_dev_resources:read file_metadata:read',
    }),
    refreshFigmaToken: async () => ({
      accessToken: 'fig-new-access',
      expiresIn: 86400,
      scope: 'file_content:read file_comments:read file_dev_resources:read file_metadata:read',
      needsReauth: false,
    }),
    fetchDingtalkUserInfo: async () => ({
      nick: '钉钉用户',
      unionId: 'mock-union-id',
      corpId: undefined,
    }),
    exchangeDingtalkToken: async () => ({
      accessToken: 'dt-access',
      refreshToken: 'dt-refresh',
      expiresIn: 7200,
    }),
    refreshDingtalkToken: async () => ({ accessToken: 'dt-new-access', expiresIn: 7200 }),
    getCorpAccessToken: async () => ({ accessToken: 'dt-corp-token', expireIn: 7200 }),
    ...overrides,
  }
}

test('GET /healthz 返回 ok', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({ method: 'GET', url: '/healthz' })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { status: 'ok' })
})

test('POST /auth/exchange 成功返回 userId', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/exchange',
    payload: { code: 'test-code' },
  })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().userId, 'mock-user')
})

test('POST /auth/exchange 缺 code 返回 400', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({ method: 'POST', url: '/auth/exchange', payload: {} })
  assert.equal(res.statusCode, 400)
})

test('POST /auth/exchange oauth 失败返回 502', async () => {
  const app = buildServer(
    config,
    mockDeps({
      exchangeUserId: async () => {
        throw new Error('invalid code')
      },
    }),
  )
  const res = await app.inject({
    method: 'POST',
    url: '/auth/exchange',
    payload: { code: 'bad' },
  })
  assert.equal(res.statusCode, 502)
  assert.match(res.json().error, /invalid code/)
})

test('GET /auth/appToken 成功返回 appToken', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({ method: 'GET', url: '/auth/appToken' })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().appToken, 'mock-app-token')
  assert.equal(res.json().expire, 7200)
})

test('GET /auth/appToken 失败返回 502', async () => {
  const app = buildServer(
    config,
    mockDeps({
      getAppToken: async () => {
        throw new Error('secret invalid')
      },
    }),
  )
  const res = await app.inject({ method: 'GET', url: '/auth/appToken' })
  assert.equal(res.statusCode, 502)
  assert.match(res.json().error, /secret invalid/)
})

test('POST /auth/gitlab/exchange 成功返回 accessToken + refreshToken', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/gitlab/exchange',
    payload: { code: 'gl-code', redirectUri: 'http://127.0.0.1:8765/callback' },
  })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().accessToken, 'gl-access-token')
  assert.equal(res.json().refreshToken, 'gl-refresh-token')
  assert.equal(res.json().expiresIn, 7200)
})

test('POST /auth/gitlab/exchange 缺 code 返回 400', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/gitlab/exchange',
    payload: { redirectUri: 'http://127.0.0.1:8765/callback' },
  })
  assert.equal(res.statusCode, 400)
})

test('POST /auth/gitlab/exchange oauth 失败返回 502', async () => {
  const app = buildServer(
    config,
    mockDeps({
      exchangeGitlabToken: async () => {
        throw new Error('invalid code')
      },
    }),
  )
  const res = await app.inject({
    method: 'POST',
    url: '/auth/gitlab/exchange',
    payload: { code: 'bad', redirectUri: 'http://127.0.0.1:8765/callback' },
  })
  assert.equal(res.statusCode, 502)
  assert.match(res.json().error, /invalid code/)
})

test('POST /auth/gitlab/refresh 成功返回新 accessToken', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/gitlab/refresh',
    payload: { refreshToken: 'gl-refresh', redirectUri: 'http://127.0.0.1:8765/callback' },
  })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().accessToken, 'gl-new-access')
})

test('POST /auth/gitlab/refresh 缺 refreshToken 返回 400', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/gitlab/refresh',
    payload: { redirectUri: 'http://127.0.0.1:8765/callback' },
  })
  assert.equal(res.statusCode, 400)
})

test('POST /auth/figma/exchange — code 换 Figma token', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/figma/exchange',
    body: { code: 'figma-code', redirectUri: 'http://127.0.0.1:17381/callback' },
  })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.body), {
    accessToken: 'fig-access-token',
    refreshToken: 'fig-refresh-token',
    expiresIn: 86400,
    scope: 'file_content:read file_comments:read file_dev_resources:read file_metadata:read',
  })
})

test('POST /auth/figma/exchange — 缺 FIGMA_APP_ID 返回 500', async () => {
  const noFigmaConfig = { ...config, figma: { appId: '', appSecret: '' } }
  const app = buildServer(noFigmaConfig, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/figma/exchange',
    body: { code: 'c', redirectUri: 'http://127.0.0.1:17381/callback' },
  })
  assert.equal(res.statusCode, 500)
})

test('POST /auth/figma/refresh — refresh_token 刷新', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/figma/refresh',
    body: { refreshToken: 'old-rt', redirectUri: 'http://127.0.0.1:17381/callback' },
  })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.body), {
    accessToken: 'fig-new-access',
    expiresIn: 86400,
    scope: 'file_content:read file_comments:read file_dev_resources:read file_metadata:read',
    needsReauth: false,
  })
})

test('POST /auth/figma/refresh — scope 缺失时返回 needsReauth: true', async () => {
  const app = buildServer(
    config,
    mockDeps({
      refreshFigmaToken: async () => ({
        accessToken: 'fig-old-scope',
        expiresIn: 86400,
        scope: 'file_content:read',
        needsReauth: true,
      }),
    }),
  )
  const res = await app.inject({
    method: 'POST',
    url: '/auth/figma/refresh',
    body: { refreshToken: 'old-rt', redirectUri: 'http://127.0.0.1:17381/callback' },
  })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.body), {
    accessToken: 'fig-old-scope',
    expiresIn: 86400,
    scope: 'file_content:read',
    needsReauth: true,
  })
})

test('POST /auth/dingtalk/exchange 成功返回 token', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/dingtalk/exchange',
    payload: { authCode: 'dt-code', redirectUri: 'http://127.0.0.1:17382/callback' },
  })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().accessToken, 'dt-access')
  assert.equal(res.json().refreshToken, 'dt-refresh')
})

test('POST /auth/dingtalk/exchange 缺 authCode 返回 400', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/dingtalk/exchange',
    payload: { redirectUri: 'http://127.0.0.1:17382/callback' },
  })
  assert.equal(res.statusCode, 400)
})

test('POST /auth/dingtalk/refresh 成功返回新 token', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/dingtalk/refresh',
    payload: { refreshToken: 'dt-refresh', redirectUri: 'http://127.0.0.1:17382/callback' },
  })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().accessToken, 'dt-new-access')
})

test('POST /auth/dingtalk/exchange 未配置凭证返回 500', async () => {
  const cfgNoDt = { ...config, dingtalk: { appKey: '', appSecret: '' } }
  const app = buildServer(cfgNoDt, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/dingtalk/exchange',
    payload: { authCode: 'dt-code', redirectUri: 'http://127.0.0.1:17382/callback' },
  })
  assert.equal(res.statusCode, 500)
})

test('GET /auth/dingtalk/corpToken 成功返回企业 token', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({ method: 'GET', url: '/auth/dingtalk/corpToken' })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().accessToken, 'dt-corp-token')
  assert.equal(res.json().expireIn, 7200)
})

test('GET /auth/dingtalk/corpToken 未配置凭证返回 500', async () => {
  const cfgNoDt = { ...config, dingtalk: { appKey: '', appSecret: '' } }
  const app = buildServer(cfgNoDt, mockDeps())
  const res = await app.inject({ method: 'GET', url: '/auth/dingtalk/corpToken' })
  assert.equal(res.statusCode, 500)
})

test('GET /auth/teambition/authorize 返回拼好的 SSO URL', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'GET',
    url: '/auth/teambition/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A17380%2Fcallback',
  })
  assert.equal(res.statusCode, 200)
  const url = new URL(res.json().authorizeUrl)
  assert.equal(url.origin + url.pathname, 'https://open.teambition.com/api/oauth/sso')
  assert.equal(url.searchParams.get('app_id'), 'test-app')
  assert.equal(url.searchParams.get('redirect_uri'), 'http://127.0.0.1:17380/callback')
  assert.ok(url.searchParams.get('state'))
})

test('GET /auth/teambition/authorize 缺 redirect_uri 返回 400', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({ method: 'GET', url: '/auth/teambition/authorize' })
  assert.equal(res.statusCode, 400)
})

test('GET /auth/gitlab/authorize 返回拼好的 authorize URL', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'GET',
    url: '/auth/gitlab/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A8765%2Fcallback',
  })
  assert.equal(res.statusCode, 200)
  const url = new URL(res.json().authorizeUrl)
  assert.equal(url.origin, 'http://10.0.0.110')
  assert.equal(url.pathname, '/oauth/authorize')
  assert.equal(url.searchParams.get('client_id'), 'gl-app')
})

test('GET /auth/figma/authorize 返回拼好的 authorize URL', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'GET',
    url: '/auth/figma/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A17381%2Fcallback',
  })
  assert.equal(res.statusCode, 200)
  const url = new URL(res.json().authorizeUrl)
  assert.equal(url.origin + url.pathname, 'https://www.figma.com/oauth')
  assert.equal(url.searchParams.get('client_id'), 'fig-app')
  assert.equal(
    url.searchParams.get('scope'),
    'file_content:read file_comments:read file_dev_resources:read file_metadata:read',
  )
})

test('GET /auth/dingtalk/authorize 返回拼好的 authorize URL', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'GET',
    url: '/auth/dingtalk/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A17382%2Fcallback',
  })
  assert.equal(res.statusCode, 200)
  const url = new URL(res.json().authorizeUrl)
  assert.equal(url.origin + url.pathname, 'https://login.dingtalk.com/oauth2/auth')
  assert.equal(url.searchParams.get('client_id'), 'dt-key')
  assert.equal(url.searchParams.get('scope'), 'openid')
})

test('POST /auth/exchange 响应附带 orgId', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/exchange',
    payload: { code: 'test-code' },
  })
  assert.equal(res.json().orgId, 'test-org')
})

test('POST /auth/gitlab/exchange 响应附带 apiBase', async () => {
  const app = buildServer(config, mockDeps())
  const res = await app.inject({
    method: 'POST',
    url: '/auth/gitlab/exchange',
    payload: { code: 'gl-code', redirectUri: 'http://127.0.0.1:8765/callback' },
  })
  assert.equal(res.json().apiBase, 'http://10.0.0.110')
})
