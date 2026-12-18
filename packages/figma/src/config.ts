import { readUserTokenFile, writeUserTokenFile } from '@easywork/shared'

export interface FigmaConfig {
  TOKEN: string
}

/**
 * 读取凭证文件（user-token.json，路径由 @easywork/shared 统一：~/.easywork）。
 */
function readRaw(): Record<string, unknown> | null {
  return readUserTokenFile()
}

let cached: Record<string, unknown> | null | undefined
function secrets(): Record<string, unknown> {
  if (cached === undefined) cached = readRaw()
  return cached ?? {}
}

const REFRESH_LEAD_MS = 60 * 1000

/**
 * 取 Figma client 配置。
 * 优先级：env FIGMA_TOKEN（CI/生产直连，不刷新）> user-token.json figma 段（OAuth，过期经 broker 刷新）。
 * @returns { TOKEN: string } TOKEN 为 access_token
 */
export async function getFigmaConfig(): Promise<FigmaConfig> {
  // env 直连路径（不刷新）
  const env = process.env.FIGMA_TOKEN
  if (env) return { TOKEN: env }

  const raw = secrets()
  const figma = (raw.figma ?? {}) as Record<string, unknown>
  const accessToken = String(figma.accessToken ?? '')
  const refreshToken = figma.refreshToken ? String(figma.refreshToken) : ''
  const expireAt = figma.expireAt ? Number(figma.expireAt) : 0
  const brokerUrl = raw.brokerUrl ? String(raw.brokerUrl) : ''

  // 有 refreshToken 且过期 → 经 broker 刷新
  if (refreshToken && expireAt && Date.now() >= expireAt - REFRESH_LEAD_MS) {
    if (!brokerUrl) {
      return { TOKEN: accessToken }
    }
    try {
      const res = await fetch(`${brokerUrl}/auth/figma/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refreshToken,
          redirectUri: 'http://127.0.0.1:17381/callback',
        }),
      })
      if (res.ok) {
        const data = (await res.json()) as {
          accessToken?: string
          expiresIn?: number
          scope?: string
          needsReauth?: boolean
        }
        if (data.accessToken) {
          const updated = {
            ...raw,
            figma: {
              ...figma,
              accessToken: data.accessToken,
              expireAt: Date.now() + (data.expiresIn ?? 86400) * 1000,
            },
          }
          cached = updated
          writeUserTokenFile(updated)
          // broker 检测到 token scope 低于期望（scope 无法经 refresh 升级）：照常返回旧能力 token，
          // 但提示用户重新授权；具体 API 调用缺 scope 时会抛 FigmaScopeError 引导重登。
          if (data.needsReauth) {
            console.error(
              '[easywork-figma] 检测到授权权限低于最新要求（scope 无法随刷新升级），' +
                '建议尽快执行 easywork login --figma 重新授权。',
            )
          }
          return { TOKEN: data.accessToken }
        }
      }
    } catch {
      // 刷新失败，用旧 token
    }
  }

  return { TOKEN: accessToken }
}

/** 重置凭证缓存（测试隔离、登录态变更后调用）。 */
export function resetSecretsCache(): void {
  cached = undefined
}
