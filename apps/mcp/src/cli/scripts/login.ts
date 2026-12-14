#!/usr/bin/env node
/**
 * login — Teambition SSO 登录，获取 userId + appToken 并写入本地。
 *
 * broker 地址来自 EASYWORK_BROKER_URL env（MCP client 配置时注入）或本地残留配置。
 * 流程：向 broker 取 SSO URL → 起本地 HTTP server(17380) → 打开浏览器 → 收 code → 调 broker 换 userId/orgId → 调 broker 拿 appToken → 写本地。
 */

import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import {
  readUserTokenFile,
  updateTokenSection,
  writeUserTokenFile,
  resolveBrokerUrl,
} from '@easywork/shared'
import { resetSecretsCache } from '@easywork/teambition'

const FIXED_PORT = 17380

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

/**
 * Teambition SSO 登录主流程：向 broker 取 SSO URL → 本地回调收 code → 换 userId/orgId/appToken → 写本地 token 文件。
 * @returns 登录结果 { userId, orgId? }
 */
export async function loginTeambition(): Promise<unknown> {
  const brokerUrl = resolveBrokerUrl()
  if (!brokerUrl) {
    throw new Error(
      '未配置 broker 地址：请在 MCP client 配置 easywork-mcp 时设置环境变量 EASYWORK_BROKER_URL（指向 oauth broker 服务地址），或运行一次旧版 login 后重试。',
    )
  }

  // 0. 向 broker 取拼好的 SSO URL（appId 等配置由 broker 侧持有）
  const authUrlRes = await fetch(
    `${brokerUrl}/auth/teambition/authorize?redirect_uri=${encodeURIComponent(`http://127.0.0.1:${FIXED_PORT}/callback`)}`,
  )
  if (!authUrlRes.ok) {
    const t = await authUrlRes.text()
    throw new Error(`获取 SSO URL 失败：${authUrlRes.status} ${authUrlRes.statusText} - ${t}`)
  }
  const { authorizeUrl } = (await authUrlRes.json()) as { authorizeUrl: string }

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

  // 2. 调 broker 换 userId + orgId
  console.error('收到授权码，正在获取 userId...')
  const exchangeRes = await fetch(`${brokerUrl}/auth/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  })
  if (!exchangeRes.ok) {
    const text = await exchangeRes.text()
    throw new Error(`获取 userId 失败：${exchangeRes.status} ${exchangeRes.statusText} - ${text}`)
  }
  const { userId, orgId } = (await exchangeRes.json()) as { userId: string; orgId?: string }

  // 3. 调 broker 拿 appToken
  console.error('正在获取 appToken...')
  const tokenRes = await fetch(`${brokerUrl}/auth/appToken`)
  if (!tokenRes.ok) {
    const text = await tokenRes.text()
    throw new Error(`获取 appToken 失败：${tokenRes.status} ${tokenRes.statusText} - ${text}`)
  }
  const { appToken, expire } = (await tokenRes.json()) as { appToken: string; expire: number }

  // 4. 合并写本地（保留 gitlab/figma/dingtalk 段）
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

  console.error(`登录成功！userId=${userId}`)
  return { userId, orgId }
}
