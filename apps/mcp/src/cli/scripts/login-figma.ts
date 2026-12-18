#!/usr/bin/env node
/**
 * login-figma — Figma OAuth 登录，获取 access_token 并写入登录态存储。
 *
 * broker 地址来自 EASYWORK_BROKER_URL env（MCP client 配置时注入）或本地残留配置。
 * 两种模式：
 *   - stdio：起本地 HTTP server(17381) → 打开浏览器 → 收 code → 调 broker 换 token → 写本地（loginFigma）。
 *   - http：两步式（startLoginFigma / pollLoginFigma）——第一步取授权 URL 立即返回，
 *     回调由 httpTransport 的 /callback/<loginId> 路由接收；第二步等 code 后兑换并写入（ALS 自动入会话内存池）。
 */

import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readUserTokenFile, writeUserTokenFile, resolveBrokerUrl } from '@easywork/shared'
import { resetSecretsCache } from '@easywork/figma'
import { httpPublicBaseUrl, waitForLoginCode } from '../../httpTransport'

const FIXED_PORT = 17381

/** broker 兑换响应结构。 */
interface FigmaTokenResponse {
  accessToken: string
  refreshToken: string
  expiresIn: number
  scope?: string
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

/** 向 broker 取拼好的 authorize URL（appId 由 broker 侧持有）。 */
async function fetchAuthorizeUrl(brokerUrl: string, redirectUri: string): Promise<string> {
  const res = await fetch(
    `${brokerUrl}/auth/figma/authorize?redirect_uri=${encodeURIComponent(redirectUri)}`,
  )
  if (!res.ok) {
    const t = await res.text()
    throw new Error(`获取 authorize URL 失败：${res.status} ${res.statusText} - ${t}`)
  }
  const { authorizeUrl } = (await res.json()) as { authorizeUrl: string }
  return authorizeUrl
}

/** 调 broker 用授权码换 access_token。 */
async function exchangeFigmaToken(
  brokerUrl: string,
  code: string,
  redirectUri: string,
): Promise<FigmaTokenResponse> {
  console.error('收到授权码，正在换取 access_token...')
  const res = await fetch(`${brokerUrl}/auth/figma/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, redirectUri }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`换取 Figma access_token 失败：${res.status} ${res.statusText} - ${text}`)
  }
  return (await res.json()) as FigmaTokenResponse
}

/** 合并写入登录态（保留 teambition/gitlab/dingtalk 段）并使 figma 包内配置缓存失效。 */
function applyFigmaTokens(brokerUrl: string, token: FigmaTokenResponse): { success: true } {
  const existing = readUserTokenFile() ?? {}
  // 确保顶层有 brokerUrl（刷新 token 时 config.ts 依赖它）
  if (!existing.brokerUrl) {
    existing.brokerUrl = brokerUrl
  }
  existing.figma = {
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
    expireAt: Date.now() + token.expiresIn * 1000,
  }
  writeUserTokenFile(existing)
  // 登录态变更：使 figma 包内的配置缓存失效（同进程后续调用立即生效）
  resetSecretsCache()
  console.error('Figma 登录成功！')
  if (token.scope) console.error(`授权 scope: ${token.scope}`)
  return { success: true }
}

/**
 * Figma OAuth 登录（stdio 单步式）：取 authorize URL → 本地回调收 code → broker 换 token → 写本地。
 * @returns 登录成功标识
 */
export async function loginFigma(): Promise<{ success: true }> {
  const brokerUrl = requireBrokerUrl()
  const redirectUri = `http://127.0.0.1:${FIXED_PORT}/callback`
  const authorizeUrl = await fetchAuthorizeUrl(brokerUrl, redirectUri)

  // 起本地 server，收 Figma OAuth 回调
  const code = await new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      if (url.pathname !== '/callback') {
        res.writeHead(404)
        res.end('not found')
        return
      }
      const authCode = url.searchParams.get('code')
      if (!authCode) {
        res.writeHead(400)
        res.end('missing code')
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<html><body><h1>Figma 登录成功，可关闭此页面</h1></body></html>')
      server.close()
      resolve(authCode)
    })
    server.on('error', reject)
    server.listen(FIXED_PORT, '127.0.0.1', () => {
      console.error(`Figma Authorize URL: ${authorizeUrl}`)
      openBrowser(authorizeUrl)
      console.error('浏览器已打开，请在浏览器中完成 Figma 授权...')
    })
  })

  const token = await exchangeFigmaToken(brokerUrl, code, redirectUri)
  return applyFigmaTokens(brokerUrl, token)
}

/**
 * Figma 登录第一步（http 两步式）：生成 loginId，向 broker 取授权 URL 后立即返回。
 * 不监听端口不开浏览器——授权完成后用户浏览器会回调本服务的 /callback/<loginId>。
 * @returns loginId 与用户需在浏览器打开的 authorizeUrl
 */
export async function startLoginFigma(): Promise<{ loginId: string; authorizeUrl: string }> {
  const brokerUrl = requireBrokerUrl()
  const loginId = randomUUID()
  const redirectUri = `${httpPublicBaseUrl()}/callback/${loginId}`
  const authorizeUrl = await fetchAuthorizeUrl(brokerUrl, redirectUri)
  return { loginId, authorizeUrl }
}

/**
 * Figma 登录第二步（http 两步式）：等待 /callback/<loginId> 送达的授权码，
 * 兑换 access_token 并写入（HTTP 会话作用域内自动走内存池，磁盘零凭据）。
 * @param loginId 第一步返回的登录 id
 * @returns 与 loginFigma 相同结构的结果
 */
export async function pollLoginFigma(loginId: string): Promise<{ success: true }> {
  const brokerUrl = requireBrokerUrl()
  const code = await waitForLoginCode(loginId)
  const token = await exchangeFigmaToken(
    brokerUrl,
    code,
    `${httpPublicBaseUrl()}/callback/${loginId}`,
  )
  return applyFigmaTokens(brokerUrl, token)
}
