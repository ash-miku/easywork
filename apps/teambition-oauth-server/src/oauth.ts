/**
 * 拼接 Teambition SSO 授权 URL（GET /oauth/sso）。
 * @returns 完整的 SSO URL，浏览器打开后用户登录，TB 302 重定向到 redirect_uri?code=X&state=Y
 */
export function buildSsoUrl(
  appId: string,
  redirectUri: string,
  state: string,
  apiBase: string,
): string {
  const params = new URLSearchParams({
    app_id: appId,
    redirect_uri: redirectUri,
    state,
  })
  return `${apiBase}/oauth/sso?${params.toString()}`
}

/** getAppToken 的返回。 */
interface AppTokenResult {
  appToken: string
  expire: number
}

/**
 * 用 appId + appSecret 换取应用级 appToken（POST /appToken）。
 * 每次调用返回独立的 token（不同 jti），不复用缓存。
 * @returns { appToken, expire }
 */
export async function getAppToken(
  appId: string,
  appSecret: string,
  apiBase: string,
): Promise<AppTokenResult> {
  const res = await fetch(`${apiBase}/appToken`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appId, appSecret }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`换取 appToken 失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as { appToken?: string; expire?: number }
  if (!data.appToken) throw new Error('换取 appToken 失败：响应缺少 appToken')
  return { appToken: data.appToken, expire: data.expire ?? 0 }
}

/** exchangeUserId 的返回。 */
interface ExchangeResult {
  userId: string
}

/**
 * 用 appToken + authorization code 换取登录用户 userId（POST /oauth/userAccessToken, grantType=authorization_code）。
 * 只取 userId，其余字段（accessToken/refreshToken）不使用（/v3/ API 只认 appToken）。
 * @returns { userId }
 */
export async function exchangeUserId(
  appToken: string,
  code: string,
  apiBase: string,
): Promise<ExchangeResult> {
  const res = await fetch(`${apiBase}/oauth/userAccessToken`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${appToken}`,
    },
    body: JSON.stringify({ code, grantType: 'authorization_code' }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`换取 userId 失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as {
    result?: { userId?: string }
  }
  const r = data.result
  if (!r?.userId) throw new Error('换取 userId 失败：响应缺少 userId')
  return { userId: r.userId }
}

/** exchangeDingtalkToken 的返回。 */
interface DingtalkTokenResult {
  accessToken: string
  refreshToken: string
  expiresIn: number
}

/**
 * 用 appKey + appSecret + authCode 换取钉钉用户 token（POST /v1.0/oauth2/userAccessToken, grantType=authorization_code）。
 * @returns { accessToken, refreshToken, expiresIn }
 */
export async function exchangeDingtalkToken(
  appKey: string,
  appSecret: string,
  authCode: string,
): Promise<DingtalkTokenResult> {
  const res = await fetch('https://api.dingtalk.com/v1.0/oauth2/userAccessToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: appKey,
      clientSecret: appSecret,
      code: authCode,
      grantType: 'authorization_code',
    }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`换取钉钉 accessToken 失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as {
    accessToken?: string
    refreshToken?: string
    expireIn?: number
  }
  if (!data.accessToken) throw new Error('换取钉钉 accessToken 失败：响应缺少 accessToken')
  return {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken ?? '',
    expiresIn: data.expireIn ?? 7200,
  }
}

/** refreshDingtalkToken 的返回。 */
interface DingtalkRefreshResult {
  accessToken: string
  expiresIn: number
}

/**
 * 用 refreshToken 刷新钉钉用户 token（POST /v1.0/oauth2/userAccessToken, grantType=refresh_token）。
 * @returns { accessToken, expiresIn }
 */
export async function refreshDingtalkToken(
  appKey: string,
  appSecret: string,
  refreshToken: string,
): Promise<DingtalkRefreshResult> {
  const res = await fetch('https://api.dingtalk.com/v1.0/oauth2/userAccessToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: appKey,
      clientSecret: appSecret,
      refreshToken,
      grantType: 'refresh_token',
    }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`刷新钉钉 accessToken 失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as { accessToken?: string; expireIn?: number }
  if (!data.accessToken) throw new Error('刷新钉钉 accessToken 失败：响应缺少 accessToken')
  return { accessToken: data.accessToken, expiresIn: data.expireIn ?? 7200 }
}

/** getCorpAccessToken 的返回。 */
interface CorpTokenResult {
  accessToken: string
  expireIn: number
}

/**
 * 用 appKey + appSecret 换取钉钉企业级 access_token（GET /gettoken）。
 * @returns { accessToken, expireIn }
 */
export async function getCorpAccessToken(
  appKey: string,
  appSecret: string,
): Promise<CorpTokenResult> {
  const res = await fetch(
    `https://oapi.dingtalk.com/gettoken?appkey=${encodeURIComponent(appKey)}&appsecret=${encodeURIComponent(appSecret)}`,
  )
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`获取钉钉企业 token 失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as {
    access_token?: string
    expires_in?: number
    errcode?: number
    errmsg?: string
  }
  if (data.errcode && data.errcode !== 0) {
    throw new Error(`获取钉钉企业 token 失败：${data.errmsg ?? data.errcode}`)
  }
  if (!data.access_token) throw new Error('获取钉钉企业 token 失败：响应缺少 access_token')
  return { accessToken: data.access_token, expireIn: data.expires_in ?? 7200 }
}

/**
 * 用钉钉用户 accessToken 拉当前用户信息（授权页钉钉扫码登录的身份源）。
 * @returns { nick, unionId, corpId? }——nick 作为接入身份名，corpId 供企业校验
 */
export async function fetchDingtalkUserInfo(
  accessToken: string,
): Promise<{ nick: string; unionId: string; corpId?: string }> {
  const res = await fetch('https://api.dingtalk.com/v1.0/contact/users/me', {
    headers: { 'x-acs-dingtalk-access-token': accessToken },
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`获取钉钉用户信息失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data: unknown = await res.json()
  if (typeof data !== 'object' || data === null) throw new Error('获取钉钉用户信息失败：响应异常')
  const nick = 'nick' in data && typeof data.nick === 'string' ? data.nick : ''
  const unionId = 'unionId' in data && typeof data.unionId === 'string' ? data.unionId : ''
  const corpId = 'corpId' in data && typeof data.corpId === 'string' ? data.corpId : undefined
  if (!nick || !unionId) throw new Error('获取钉钉用户信息失败：缺少 nick/unionId')
  return { nick, unionId, corpId }
}
