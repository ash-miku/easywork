#!/usr/bin/env node
/**
 * login-gitlab — GitLab OAuth 登录，获取 access_token 并写入本地（stdio 写文件，http 走会话内存池）。
 *
 * broker 地址来自 EASYWORK_BROKER_URL env（MCP client 配置时注入）或本地残留配置。
 * 单步（stdio）：向 broker 取 authorize URL → 起本地 HTTP server(8765) → 打开浏览器 → 收 code
 * → 调 broker 换 token → 写入。两步（http）：startLoginGitlab 取授权 URL，浏览器回调送达
 * /callback/<loginId> 后由 pollLoginGitlab 换 token 写入。
 */

import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readUserTokenFile, writeUserTokenFile, resolveBrokerUrl } from '@easywork/shared'
import { resetSecretsCache } from '@easywork/gitlab'
import { httpPublicBaseUrl, waitForLoginCode } from '../../httpTransport'

const FIXED_PORT = 8765

/** broker exchange 响应（token + broker 下发的 apiBase）。 */
interface GitlabExchangeResult {
  accessToken: string
  refreshToken: string
  expiresIn: number
  apiBase?: string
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

/** broker 地址（缺失时报错提示配置 EASYWORK_BROKER_URL）。 */
function requireBrokerUrl(): string {
  const brokerUrl = resolveBrokerUrl()
  if (!brokerUrl) {
    throw new Error(
      '未配置 broker 地址：请在 MCP client 配置 easywork-mcp 时设置环境变量 EASYWORK_BROKER_URL（指向 oauth broker 服务地址）。',
    )
  }
  return brokerUrl
}

/**
 * 向 broker 取拼好的 authorize URL（appId/apiBase 由 broker 侧持有）。
 * @param brokerUrl broker 服务地址
 * @param redirect_uri OAuth 回调地址
 */
async function fetchAuthorizeUrl(brokerUrl: string, redirect_uri: string): Promise<string> {
  const res = await fetch(
    `${brokerUrl}/auth/gitlab/authorize?redirect_uri=${encodeURIComponent(redirect_uri)}`,
  )
  if (!res.ok) {
    const t = await res.text()
    throw new Error(`获取 authorize URL 失败：${res.status} ${res.statusText} - ${t}`)
  }
  const { authorizeUrl } = (await res.json()) as { authorizeUrl: string }
  return authorizeUrl
}

/**
 * 调 broker 用授权码换 token。
 * @param brokerUrl broker 服务地址
 * @param code OAuth 授权码
 * @param redirectUri 与取授权 URL 时一致的回调地址
 */
async function exchangeGitlabCode(
  brokerUrl: string,
  code: string,
  redirectUri: string,
): Promise<GitlabExchangeResult> {
  const res = await fetch(`${brokerUrl}/auth/gitlab/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, redirectUri }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`换取 GitLab access_token 失败：${res.status} ${res.statusText} - ${text}`)
  }
  return (await res.json()) as GitlabExchangeResult
}

/**
 * token 合并写入（保留其他段；读写走 shared 的 ALS 分流：http 会话入内存池，stdio 写文件）。
 * @param tokens broker exchange 返回的 token 集
 */
function applyGitlabTokens(tokens: GitlabExchangeResult): void {
  const brokerUrl = requireBrokerUrl()
  const existing = readUserTokenFile() ?? {}
  if (!existing.brokerUrl) {
    existing.brokerUrl = brokerUrl
  }
  existing.gitlab = {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    ...(tokens.apiBase ? { apiBase: tokens.apiBase } : {}),
    expireAt: Date.now() + tokens.expiresIn * 1000,
  }
  writeUserTokenFile(existing)
  // 登录态变更：使 gitlab 包内的配置缓存失效（同进程后续调用立即生效）
  resetSecretsCache()
}

/**
 * GitLab OAuth 登录单步流程（stdio）：取 authorize URL → 本地回调收 code → broker 换 token → 写入。
 * @returns 登录结果（成功标志）
 */
export async function loginGitlab(): Promise<{ ok: true }> {
  const brokerUrl = requireBrokerUrl()
  const redirectUri = `http://127.0.0.1:${FIXED_PORT}/callback`

  const authorizeUrl = await fetchAuthorizeUrl(brokerUrl, redirectUri)

  // 起本地 server，收 GitLab OAuth 回调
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
      res.end('<html><body><h1>GitLab 登录成功，可关闭此页面</h1></body></html>')
      server.close()
      resolve(authCode)
    })
    server.on('error', reject)
    server.listen(FIXED_PORT, '127.0.0.1', () => {
      console.error(`GitLab Authorize URL: ${authorizeUrl}`)
      openBrowser(authorizeUrl)
      console.error('浏览器已打开，请在浏览器中完成 GitLab 登录...')
    })
  })

  // 调 broker 换 access_token
  console.error('收到授权码，正在换取 access_token...')
  const tokens = await exchangeGitlabCode(brokerUrl, code, redirectUri)
  applyGitlabTokens(tokens)

  console.error('GitLab 登录成功！')
  return { ok: true }
}

/**
 * GitLab OAuth 登录第一步（http）：生成 loginId，向 broker 取授权 URL 后立即返回。
 * 不监听端口不开浏览器；用户授权后浏览器回调送达本服务 /callback/<loginId>。
 * @returns { loginId, authorizeUrl }（authorizeUrl 需转交给用户在浏览器打开）
 */
export async function startLoginGitlab(): Promise<{ loginId: string; authorizeUrl: string }> {
  const brokerUrl = requireBrokerUrl()
  const loginId = randomUUID()
  const redirectUri = `${httpPublicBaseUrl()}/callback/${loginId}`
  const authorizeUrl = await fetchAuthorizeUrl(brokerUrl, redirectUri)
  return { loginId, authorizeUrl }
}

/**
 * GitLab OAuth 登录第二步（http）：等待回调 code → broker 换 token → 写入（ALS 自动入会话内存池）。
 * @param loginId startLoginGitlab 返回的登录 id
 * @returns 与 loginGitlab 相同结构的结果
 */
export async function pollLoginGitlab(loginId: string): Promise<{ ok: true }> {
  const brokerUrl = requireBrokerUrl()
  const redirectUri = `${httpPublicBaseUrl()}/callback/${loginId}`
  const code = await waitForLoginCode(loginId)
  console.error('收到授权码，正在换取 access_token...')
  const tokens = await exchangeGitlabCode(brokerUrl, code, redirectUri)
  applyGitlabTokens(tokens)
  console.error('GitLab 登录成功！')
  return { ok: true }
}
