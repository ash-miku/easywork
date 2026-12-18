#!/usr/bin/env node
/**
 * login — Teambition SSO 登录，获取 userId + appToken 并写入本地。
 *
 * broker 地址来自 EASYWORK_BROKER_URL env（MCP client 配置时注入）或本地残留配置。
 * stdio 单步流程：向 broker 取 SSO URL → 起本地 HTTP server(17380) → 打开浏览器 → 收 code
 *   → 调 broker 换 userId/orgId → 调 broker 拿 appToken → 写本地。
 * http 两步流程：startLoginTeambition 取授权 URL → 浏览器回调本服务 → pollLoginTeambition 完成兑换与写入。
 */

import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  readUserTokenFile,
  updateTokenSection,
  writeUserTokenFile,
  resolveBrokerUrl,
} from '@easywork/shared'
import { resetSecretsCache } from '@easywork/teambition'
import { httpPublicBaseUrl, waitForLoginCode } from '../../httpTransport'

const FIXED_PORT = 17380

/** broker 必配校验（未配置抛出可操作错误）。 */
function requireBrokerUrl(): string {
  const brokerUrl = resolveBrokerUrl()
  if (!brokerUrl) {
    throw new Error(
      '未配置 broker 地址：请在 MCP client 配置 easywork-mcp 时设置环境变量 EASYWORK_BROKER_URL（指向 oauth broker 服务地址），或运行一次旧版 login 后重试。',
    )
  }
  return brokerUrl
}

/** 向 broker 取拼好的 SSO 授权 URL（appId 等配置由 broker 侧持有）。 */
async function fetchAuthorizeUrl(brokerUrl: string, redirectUri: string): Promise<string> {
  const res = await fetch(
    `${brokerUrl}/auth/teambition/authorize?redirect_uri=${encodeURIComponent(redirectUri)}`,
  )
  if (!res.ok) {
    const t = await res.text()
    throw new Error(`获取 SSO URL 失败：${res.status} ${res.statusText} - ${t}`)
  }
  const { authorizeUrl } = (await res.json()) as { authorizeUrl: string }
  return authorizeUrl
}

/** 调 broker 用授权码换 userId + orgId。 */
async function exchangeCode(
  brokerUrl: string,
  code: string,
): Promise<{ userId: string; orgId?: string }> {
  console.error('收到授权码，正在获取 userId...')
  const res = await fetch(`${brokerUrl}/auth/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`获取 userId 失败：${res.status} ${res.statusText} - ${text}`)
  }
  return (await res.json()) as { userId: string; orgId?: string }
}

/** 调 broker 拿 appToken（带过期秒数）。 */
async function fetchAppToken(brokerUrl: string): Promise<{ appToken: string; expire: number }> {
  console.error('正在获取 appToken...')
  const res = await fetch(`${brokerUrl}/auth/appToken`)
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`获取 appToken 失败：${res.status} ${res.statusText} - ${text}`)
  }
  return (await res.json()) as { appToken: string; expire: number }
}

/** 合并写入 teambition 登录态（保留 gitlab/figma/dingtalk 段）并使包内缓存失效。 */
function saveTeambitionTokens(
  brokerUrl: string,
  userId: string,
  orgId: string | undefined,
  appToken: string,
  expire: number,
): void {
  const existing = readUserTokenFile() ?? {}
  updateTokenSection('teambition', {
    orgId: orgId ?? '',
    userId,
    appToken,
    appTokenExpireAt: Date.now() + (expire ?? 7200) * 1000,
  })
  // 确保顶层有 brokerUrl（各包刷新 token 时依赖它）
  if (!existing.brokerUrl) {
    writeUserTokenFile({ ...readUserTokenFile(), brokerUrl } as Record<string, unknown>)
  }
  // 登录态变更：使 teambition 包内的配置缓存失效（同进程后续调用立即生效）
  resetSecretsCache()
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

/** startLoginTeambition 返回：登录会话 id + 用户浏览器打开的授权 URL。 */
export interface StartLoginResult {
  loginId: string
  authorizeUrl: string
}

/**
 * http 两步式第一步：生成 loginId，向 broker 取授权 URL（redirect_uri 指向本服务回调路由）。
 * 不监听端口不开浏览器，立即返回；由调用方把 authorizeUrl 给用户在浏览器完成授权后 poll。
 */
export async function startLoginTeambition(): Promise<StartLoginResult> {
  const brokerUrl = requireBrokerUrl()
  const loginId = randomUUID()
  const authorizeUrl = await fetchAuthorizeUrl(
    brokerUrl,
    `${httpPublicBaseUrl()}/callback/${loginId}`,
  )
  return { loginId, authorizeUrl }
}

/**
 * http 两步式第二步：等待浏览器回调送达授权码，完成两跳兑换（code→userId/orgId→appToken）并写入登录态。
 * @param loginId startLoginTeambition 返回的登录会话 id
 * @returns 与 loginTeambition 相同结构的结果 { userId, orgId? }
 */
export async function pollLoginTeambition(loginId: string): Promise<unknown> {
  const brokerUrl = requireBrokerUrl()
  const code = await waitForLoginCode(loginId)
  const { userId, orgId } = await exchangeCode(brokerUrl, code)
  const { appToken, expire } = await fetchAppToken(brokerUrl)
  saveTeambitionTokens(brokerUrl, userId, orgId, appToken, expire)
  console.error(`登录成功！userId=${userId}`)
  return { userId, orgId }
}

/**
 * Teambition SSO 登录主流程（stdio 单步）：向 broker 取 SSO URL → 本地回调收 code → 换 userId/orgId/appToken → 写本地 token 文件。
 * @returns 登录结果 { userId, orgId? }
 */
export async function loginTeambition(): Promise<unknown> {
  const brokerUrl = requireBrokerUrl()

  // 0. 向 broker 取拼好的 SSO URL（appId 等配置由 broker 侧持有）
  const authorizeUrl = await fetchAuthorizeUrl(brokerUrl, `http://127.0.0.1:${FIXED_PORT}/callback`)

  // 1. 起本地 server，收 SSO 回调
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
      res.end('<html><body><h1>登录成功，可关闭此页面</h1></body></html>')
      server.close()
      resolve(authCode)
    })
    server.on('error', reject)
    server.listen(FIXED_PORT, '127.0.0.1', () => {
      console.error(`SSO URL: ${authorizeUrl}`)
      openBrowser(authorizeUrl)
      console.error('浏览器已打开，请在浏览器中完成 Teambition 登录...')
    })
  })

  // 2. 调 broker 换 userId + orgId → 3. 拿 appToken → 4. 写本地
  const { userId, orgId } = await exchangeCode(brokerUrl, code)
  const { appToken, expire } = await fetchAppToken(brokerUrl)
  saveTeambitionTokens(brokerUrl, userId, orgId, appToken, expire)

  console.error(`登录成功！userId=${userId}`)
  return { userId, orgId }
}
