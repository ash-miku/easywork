import { readUserTokenFile, writeUserTokenFile } from '@easywork/shared'

export interface DingtalkConfig {
  /** 用户级 accessToken（OAuth userAccessToken） */
  accessToken: string
  /** 用户 unionId（文档导出 operatorId 用） */
  unionId: string
}

const REFRESH_LEAD_MS = 60 * 1000

/**
 * 读取 user-token.json 的 dingtalk 段（路径由 @easywork/shared 统一：EASYWORK_HOME env
 * → 默认 ~/.easywork）。
 */
function readRaw(): Record<string, unknown> | null {
  return readUserTokenFile()
}

let cached: Record<string, unknown> | null | undefined
function secrets(): Record<string, unknown> {
  if (cached === undefined) cached = readRaw()
  return cached ?? {}
}

/**
 * 获取钉钉用户 token（自动续期）。
 * 过期前 60s + 有 refreshToken + 有 brokerUrl → 调 broker 刷新并写回本地。
 * @returns { accessToken, unionId }
 * @throws 若未登录（无 dingtalk 段）
 */
export async function getDingtalkUserToken(): Promise<DingtalkConfig> {
  const raw = secrets()
  const dt = (raw.dingtalk ?? {}) as Record<string, unknown>
  const accessToken = String(dt.accessToken ?? '')
  const refreshToken = dt.refreshToken ? String(dt.refreshToken) : ''
  const expireAt = dt.expireAt ? Number(dt.expireAt) : 0
  const unionId = dt.unionId ? String(dt.unionId) : ''
  const brokerUrl = raw.brokerUrl ? String(raw.brokerUrl) : ''

  if (!accessToken) {
    throw new Error('未登录钉钉。请调 dingtalk_login 工具。')
  }

  // 有 refreshToken 且过期 → 经 broker 刷新
  if (refreshToken && expireAt && Date.now() >= expireAt - REFRESH_LEAD_MS) {
    if (!brokerUrl) {
      return { accessToken, unionId }
    }
    try {
      const res = await fetch(`${brokerUrl}/auth/dingtalk/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refreshToken,
          redirectUri: 'http://127.0.0.1:17382/callback',
        }),
      })
      if (res.ok) {
        const data = (await res.json()) as { accessToken?: string; expiresIn?: number }
        if (data.accessToken) {
          const updated = {
            ...raw,
            dingtalk: {
              ...dt,
              accessToken: data.accessToken,
              expireAt: Date.now() + (data.expiresIn ?? 7200) * 1000,
            },
          }
          cached = updated

          writeUserTokenFile(updated)
          return { accessToken: data.accessToken, unionId }
        }
      }
    } catch {
      // 刷新失败，用旧 token；stderr 预警提示重登
      console.error(
        '[easywork-dingtalk] token 刷新失败（refresh_token 可能已失效），建议尽快执行 dingtalk_login 重新授权。',
      )
    }
  }

  return { accessToken, unionId }
}

// ── 企业 token 缓存 ──────────────────────────────────────────

let corpToken: string | null = null
let corpTokenExpireAt = 0

/**
 * 获取钉钉企业级 access_token（内存缓存，过期前 60s 调 broker 重取）。
 * broker 用 appKey/appSecret 换取，plugin 不接触 appSecret。
 * @returns { accessToken }
 */
export async function getCorpAccessToken(): Promise<{ accessToken: string }> {
  const now = Date.now()
  if (corpToken && now < corpTokenExpireAt - REFRESH_LEAD_MS) {
    return { accessToken: corpToken }
  }

  const raw = secrets()
  const brokerUrl = raw.brokerUrl ? String(raw.brokerUrl) : ''
  if (!brokerUrl) {
    throw new Error('未配置 brokerUrl。请调 dingtalk_login 工具。')
  }

  const res = await fetch(`${brokerUrl}/auth/dingtalk/corpToken`)
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`获取钉钉企业 token 失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as { accessToken?: string; expireIn?: number }
  if (!data.accessToken) throw new Error('获取钉钉企业 token 失败：响应缺少 accessToken')

  corpToken = data.accessToken
  corpTokenExpireAt = Date.now() + (data.expireIn ?? 7200) * 1000
  return { accessToken: corpToken }
}

/** 重置凭证缓存（测试隔离、登录态变更后调用）。 */
export function resetCache(): void {
  cached = undefined
  corpToken = null
  corpTokenExpireAt = 0
}
