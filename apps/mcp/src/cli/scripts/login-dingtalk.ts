#!/usr/bin/env node
/**
 * login-dingtalk — 钉钉 OAuth 登录，获取 accessToken 并写入登录态存储。
 *
 * broker 地址来自 EASYWORK_BROKER_URL env（MCP client 配置时注入）或本地残留配置。
 * 两种模式：
 *   - stdio：起本地 HTTP server(17382) → 打开浏览器 → 收 authCode → 调 broker 换 token → 写本地（loginDingtalk）。
 *   - http：两步式（startLoginDingtalk / pollLoginDingtalk）——第一步取授权 URL 立即返回，
 *     回调由 httpTransport 的 /callback/<loginId> 路由接收；第二步等 authCode 后兑换并写入（ALS 自动入会话内存池）。
 */

import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readUserTokenFile, writeUserTokenFile, resolveBrokerUrl } from '@easywork/shared'
import { resetCache } from '@easywork/dingtalk'
import { httpPublicBaseUrl, waitForLoginCode } from '../../httpTransport'

const FIXED_PORT = 17382

/** broker 兑换响应结构。 */
interface DingtalkTokenResponse {
  accessToken: string
  refreshToken: string
  expiresIn: number
}

/** 平台无关打开浏览器。 */
function openBrowser(url: string): void {
  const cmd =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open'
  try {
    const child = spawn(cmd, [url], { detached: true, stdio: 'ignore' })
    child.on('error', () => {
      console.error(`无法自动打开浏览器，请手动访问：\n${url}`)
    })
    child.unref()
  } catch {
    console.error(`无法自动打开浏览器，请手动访问：\n${url}`)
  }
}

/** 校验并返回 broker 地址（未配置时给出可操作的报错）。 */
function requireBrokerUrl(): string {
  const brokerUrl = resolveBrokerUrl()
  if (!brokerUrl) {
    throw new Error(
      '未配置 broker 地址：请在 MCP client 配置 easywork-mcp 时设置环境变量 EASYWORK_BROKER_URL（指向 oauth broker 服务地址）。',
    )
  }
  return brokerUrl
}

/** 向 broker 取拼好的 authorize URL（appKey 由 broker 侧持有）。 */
async function fetchAuthorizeUrl(brokerUrl: string, redirectUri: string): Promise<string> {
  const res = await fetch(
    `${brokerUrl}/auth/dingtalk/authorize?redirect_uri=${encodeURIComponent(redirectUri)}`,
  )
  if (!res.ok) {
    const t = await res.text()
    throw new Error(`获取 authorize URL 失败：${res.status} ${res.statusText} - ${t}`)
  }
  const { authorizeUrl } = (await res.json()) as { authorizeUrl: string }
  return authorizeUrl
}

/** 调 broker 用授权码换 accessToken。 */
async function exchangeDingtalkToken(
  brokerUrl: string,
  authCode: string,
  redirectUri: string,
): Promise<DingtalkTokenResponse> {
  console.error('收到授权码，正在换取 accessToken...')
  const res = await fetch(`${brokerUrl}/auth/dingtalk/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ authCode, redirectUri }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`换取钉钉 accessToken 失败：${res.status} ${res.statusText} - ${text}`)
  }
  return (await res.json()) as DingtalkTokenResponse
}

/** 拉取当前登录用户信息（unionId / nick）；Contact.User.Read 权限未开通时静默降级。 */
async function fetchDingtalkMe(accessToken: string): Promise<{ unionId?: string; nick?: string }> {
  try {
    const meRes = await fetch('https://api.dingtalk.com/v1.0/contact/users/me', {
      headers: { 'x-acs-dingtalk-access-token': accessToken },
    })
    if (meRes.ok) {
      return (await meRes.json()) as { unionId?: string; nick?: string }
    }
  } catch {
    // Contact.User.Read 权限可能未开通，不影响登录
  }
  return {}
}

/** 合并写入登录态（保留 teambition/gitlab/figma 段）并使 dingtalk 包内配置缓存失效。 */
async function applyDingtalkTokens(
  brokerUrl: string,
  token: DingtalkTokenResponse,
): Promise<{ success: true; nick?: string }> {
  // 获取用户信息（unionId）
  const me = await fetchDingtalkMe(token.accessToken)
  const { unionId = '', nick = '' } = me
  const existing = readUserTokenFile() ?? {}
  if (!existing.brokerUrl) {
    existing.brokerUrl = brokerUrl
  }
  existing.dingtalk = {
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
    expireAt: Date.now() + token.expiresIn * 1000,
    ...(unionId ? { unionId } : {}),
    ...(nick ? { nick } : {}),
  }
  writeUserTokenFile(existing)
  // 登录态变更：使 dingtalk 包内的配置缓存失效（同进程后续调用立即生效）
  resetCache()
  console.error(`钉钉登录成功！${nick ? `用户：${nick}` : ''}`)
  return { success: true, ...(nick ? { nick } : {}) }
}

/**
 * 钉钉 OAuth 登录（stdio 单步式）：取 authorize URL → 本地回调收 authCode → broker 换 token → 写本地。
 * @returns 登录成功标识与用户昵称（获取失败时省略）
 */
export async function loginDingtalk(): Promise<{ success: true; nick?: string }> {
  const brokerUrl = requireBrokerUrl()
  const redirectUri = `http://127.0.0.1:${FIXED_PORT}/callback`
  const authorizeUrl = await fetchAuthorizeUrl(brokerUrl, redirectUri)

  // 起本地 server，收钉钉 OAuth 回调
  const authCode = await new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      if (url.pathname !== '/callback') {
        res.writeHead(404)
        res.end('not found')
        return
      }
      const code = url.searchParams.get('authCode')
      if (!code) {
        res.writeHead(400)
        res.end('missing authCode')
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<html><body><h1>钉钉登录成功，可关闭此页面</h1></body></html>')
      server.close()
      resolve(code)
    })
    server.on('error', reject)
    server.listen(FIXED_PORT, '127.0.0.1', () => {
      console.error(`钉钉 Authorize URL: ${authorizeUrl}`)
      openBrowser(authorizeUrl)
      console.error('浏览器已打开，请在浏览器中完成钉钉授权...')
    })
  })

  const token = await exchangeDingtalkToken(brokerUrl, authCode, redirectUri)
  return applyDingtalkTokens(brokerUrl, token)
}

/**
 * 钉钉登录第一步（http 两步式）：生成 loginId，向 broker 取授权 URL 后立即返回。
 * 不监听端口不开浏览器——授权完成后用户浏览器会回调本服务的 /callback/<loginId>。
 * @returns loginId 与用户需在浏览器打开的 authorizeUrl
 */
export async function startLoginDingtalk(): Promise<{ loginId: string; authorizeUrl: string }> {
  const brokerUrl = requireBrokerUrl()
  const loginId = randomUUID()
  const redirectUri = `${httpPublicBaseUrl()}/callback/${loginId}`
  const authorizeUrl = await fetchAuthorizeUrl(brokerUrl, redirectUri)
  return { loginId, authorizeUrl }
}

/**
 * 钉钉登录第二步（http 两步式）：等待 /callback/<loginId> 送达的授权码，
 * 兑换 accessToken 并写入（HTTP 会话作用域内自动走内存池，磁盘零凭据）。
 * @param loginId 第一步返回的登录 id
 * @returns 与 loginDingtalk 相同结构的结果
 */
export async function pollLoginDingtalk(
  loginId: string,
): Promise<{ success: true; nick?: string }> {
  const brokerUrl = requireBrokerUrl()
  const authCode = await waitForLoginCode(loginId)
  const token = await exchangeDingtalkToken(
    brokerUrl,
    authCode,
    `${httpPublicBaseUrl()}/callback/${loginId}`,
  )
  return applyDingtalkTokens(brokerUrl, token)
}
