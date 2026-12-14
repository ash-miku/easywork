#!/usr/bin/env node
/**
 * login-dingtalk — 钉钉 OAuth 登录，获取 accessToken 并写入本地。
 *
 * broker 地址来自 EASYWORK_BROKER_URL env（MCP client 配置时注入）或本地残留配置。
 * 流程：向 broker 取 authorize URL → 起本地 HTTP server(17382) → 打开浏览器 → 收 authCode → 调 broker 换 token → 写本地。
 */

import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { readUserTokenFile, writeUserTokenFile, resolveBrokerUrl } from '@easywork/shared'
import { resetCache } from '@easywork/dingtalk'

const FIXED_PORT = 17382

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
 * 钉钉 OAuth 登录主流程：取 authorize URL → 本地回调收 authCode → broker 换 token → 写本地。
 * @returns 登录成功标识与用户昵称（获取失败时省略）
 */
export async function loginDingtalk(): Promise<{ success: true; nick?: string }> {
  const brokerUrl = resolveBrokerUrl()
  if (!brokerUrl) {
    throw new Error(
      '未配置 broker 地址：请在 MCP client 配置 easywork-mcp 时设置环境变量 EASYWORK_BROKER_URL（指向 oauth broker 服务地址）。',
    )
  }
  const redirectUri = `http://127.0.0.1:${FIXED_PORT}/callback`

  // 0. 向 broker 取拼好的 authorize URL（appKey 由 broker 侧持有）
  const authUrlRes = await fetch(
    `${brokerUrl}/auth/dingtalk/authorize?redirect_uri=${encodeURIComponent(redirectUri)}`,
  )
  if (!authUrlRes.ok) {
    const t = await authUrlRes.text()
    throw new Error(`获取 authorize URL 失败：${authUrlRes.status} ${authUrlRes.statusText} - ${t}`)
  }
  const { authorizeUrl } = (await authUrlRes.json()) as { authorizeUrl: string }

  // 1. 起本地 server，收钉钉 OAuth 回调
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

  // 2. 调 broker 换 accessToken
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
  const { accessToken, refreshToken, expiresIn } = (await res.json()) as {
    accessToken: string
    refreshToken: string
    expiresIn: number
  }

  // 3. 获取用户信息（unionId）
  let unionId = ''
  let nick = ''
  try {
    const meRes = await fetch('https://api.dingtalk.com/v1.0/contact/users/me', {
      headers: { 'x-acs-dingtalk-access-token': accessToken },
    })
    if (meRes.ok) {
      const me = (await meRes.json()) as { unionId?: string; nick?: string }
      unionId = me.unionId ?? ''
      nick = me.nick ?? ''
    }
  } catch {
    // Contact.User.Read 权限可能未开通，不影响登录
  }

  // 4. 合并写入本地（保留 teambition/gitlab/figma 段）
  const existing = readExisting()
  if (!existing.brokerUrl) {
    existing.brokerUrl = brokerUrl
  }
  existing.dingtalk = {
    accessToken,
    refreshToken,
    expireAt: Date.now() + expiresIn * 1000,
    ...(unionId ? { unionId } : {}),
    ...(nick ? { nick } : {}),
  }

  writeUserTokenFile(existing)
  // 登录态变更：使 dingtalk 包内的配置缓存失效（同进程后续调用立即生效）
  resetCache()

  console.error(`钉钉登录成功！${nick ? `用户：${nick}` : ''}`)
  return { success: true, ...(nick ? { nick } : {}) }
}
