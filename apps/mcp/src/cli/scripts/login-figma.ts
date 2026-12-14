#!/usr/bin/env node
/**
 * login-figma — Figma OAuth 登录，获取 access_token 并写入本地。
 *
 * broker 地址来自 EASYWORK_BROKER_URL env（MCP client 配置时注入）或本地残留配置。
 * 流程：向 broker 取 authorize URL → 起本地 HTTP server(17381) → 打开浏览器 → 收 code → 调 broker 换 token → 写本地。
 */

import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { readUserTokenFile, writeUserTokenFile, resolveBrokerUrl } from '@easywork/shared'
import { resetSecretsCache } from '@easywork/figma'

const FIXED_PORT = 17381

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

/** 读取现有 token 文件（合并写入，不覆盖其他段；路径由 shared 统一：~/.easywork）。 */
function readExisting(): Record<string, unknown> {
  return readUserTokenFile() ?? {}
}

/**
 * Figma OAuth 登录主流程：取 authorize URL → 本地回调收 code → broker 换 token → 写本地。
 * @returns 登录成功标识
 */
export async function loginFigma(): Promise<{ success: true }> {
  const brokerUrl = resolveBrokerUrl()
  if (!brokerUrl) {
    throw new Error(
      '未配置 broker 地址：请在 MCP client 配置 easywork-mcp 时设置环境变量 EASYWORK_BROKER_URL（指向 oauth broker 服务地址）。',
    )
  }
  const redirectUri = `http://127.0.0.1:${FIXED_PORT}/callback`

  // 0. 向 broker 取拼好的 authorize URL（appId 由 broker 侧持有）
  const authUrlRes = await fetch(
    `${brokerUrl}/auth/figma/authorize?redirect_uri=${encodeURIComponent(redirectUri)}`,
  )
  if (!authUrlRes.ok) {
    const t = await authUrlRes.text()
    throw new Error(`获取 authorize URL 失败：${authUrlRes.status} ${authUrlRes.statusText} - ${t}`)
  }
  const { authorizeUrl } = (await authUrlRes.json()) as { authorizeUrl: string }

  // 1. 起本地 server，收 Figma OAuth 回调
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

  // 2. 调 broker 换 access_token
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
  const { accessToken, refreshToken, expiresIn } = (await res.json()) as {
    accessToken: string
    refreshToken: string
    expiresIn: number
  }

  // 3. 合并写入本地（保留 teambition/gitlab/dingtalk 段）
  const existing = readExisting()
  // 确保顶层有 brokerUrl（刷新 token 时 config.ts 依赖它）
  if (!existing.brokerUrl) {
    existing.brokerUrl = brokerUrl
  }
  existing.figma = {
    accessToken,
    refreshToken,
    expireAt: Date.now() + expiresIn * 1000,
  }

  writeUserTokenFile(existing)
  // 登录态变更：使 figma 包内的配置缓存失效（同进程后续调用立即生效）
  resetSecretsCache()

  console.error('Figma 登录成功！')
  return { success: true }
}
