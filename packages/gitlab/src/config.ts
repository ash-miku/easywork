import { existsSync, readFileSync } from 'node:fs'
import { readUserTokenFile, writeUserTokenFile, sectionString, secretsFile } from '@easywork/shared'

export interface GitlabCredentials {
  TOKEN: string
  /** 可选,覆盖默认内网 API 地址 */
  API_BASE?: string
  /** GitLab webhook 校验 Secret(仅 webhook app 用) */
  webhookSecret?: string
}

export interface GitlabConfig {
  API_BASE: string
  TOKEN: string
}

const ENV_FILE = (): string | undefined => process.env.EASYWORK_CONFIG

/**
 * 读取凭证。查找链：EASYWORK_CONFIG（显式 env，只读该文件）→ user-token.json（路径由
 * @easywork/shared 统一：~/.easywork）→ ~/.easywork/secrets.json。
 */
function readRaw(): Record<string, unknown> | null {
  const envFile = ENV_FILE()
  if (envFile) {
    try {
      const raw = JSON.parse(readFileSync(envFile, 'utf8'))
      if (raw && typeof raw === 'object') return raw as Record<string, unknown>
    } catch {
      // 损坏则继续下一候选
    }
  }
  const userToken = readUserTokenFile()
  if (userToken) return userToken
  const secrets = secretsFile()
  if (existsSync(secrets)) {
    try {
      const raw = JSON.parse(readFileSync(secrets, 'utf8'))
      if (raw && typeof raw === 'object') return raw as Record<string, unknown>
    } catch {
      // 损坏继续
    }
  }
  return null
}

let cached: Record<string, unknown> | null | undefined
function secrets(): Record<string, unknown> {
  if (cached === undefined) cached = readRaw()
  return cached ?? {}
}

/** 取 gitlab 凭证段(兼容：user-token.json 的 accessToken/secrets.json 的 TOKEN)。 */
export function getGitlabCredentials(): GitlabCredentials {
  const gl = (secrets().gitlab ?? {}) as Record<string, unknown>
  const rawApiBase = gl.API_BASE ? String(gl.API_BASE) : gl.apiBase ? String(gl.apiBase) : undefined
  return {
    TOKEN: String(gl.TOKEN ?? gl.token ?? gl.accessToken ?? ''),
    API_BASE: rawApiBase?.endsWith('/api/v4')
      ? rawApiBase
      : rawApiBase
        ? `${rawApiBase}/api/v4`
        : undefined,
    webhookSecret: gl.webhookSecret ? String(gl.webhookSecret) : undefined,
  }
}

const REFRESH_LEAD_MS = 60 * 1000

/**
 * 取 gitlab client 配置。
 * user-token.json 有 refreshToken 且过期时，自动经 broker 刷新并更新本地文件。
 * 无 refreshToken（旧 secrets.json 模式）直接返回，不刷新。
 */
export async function getGitlabConfig(): Promise<GitlabConfig> {
  const raw = secrets()
  const gl = (raw.gitlab ?? {}) as Record<string, unknown>
  const accessToken = String(gl.TOKEN ?? gl.token ?? gl.accessToken ?? '')
  // 地址优先级：凭证文件（API_BASE/apiBase，登录时由 broker 下发落盘）→ 用户级 appConfig（旧配置兜底）。
  // 均缺失时报错（内网地址不硬编码进代码）
  const rawApiBase = gl.API_BASE ? String(gl.API_BASE) : gl.apiBase ? String(gl.apiBase) : ''
  const fallbackApiBase = sectionString('gitlab', 'apiBase')
  if (!rawApiBase && !fallbackApiBase) {
    throw new Error(
      '未配置 GitLab API 地址：请先调 gl_login 工具完成登录（apiBase 会由 broker 下发落盘），或在 MCP client 配置 EASYWORK_BROKER_URL',
    )
  }
  const base = rawApiBase || fallbackApiBase
  // apiBase 可能只含 host（如 http://<gitlab-host>），自动补 /api/v4 后缀
  const apiBase = base.endsWith('/api/v4') ? base : `${base}/api/v4`

  const refreshToken = gl.refreshToken ? String(gl.refreshToken) : ''
  const expireAt = gl.expireAt ? Number(gl.expireAt) : 0
  const brokerUrl = raw.brokerUrl ? String(raw.brokerUrl) : ''

  // 有 refreshToken 且过期 → 经 broker 刷新
  if (refreshToken && expireAt && Date.now() >= expireAt - REFRESH_LEAD_MS) {
    if (!brokerUrl) {
      return { API_BASE: apiBase, TOKEN: accessToken }
    }
    try {
      const res = await fetch(`${brokerUrl}/auth/gitlab/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refreshToken,
          redirectUri: 'http://127.0.0.1:8765/callback',
        }),
      })
      if (res.ok) {
        const data = (await res.json()) as { accessToken?: string; expiresIn?: number }
        if (data.accessToken) {
          // 更新本地 token 文件
          const updated = {
            ...raw,
            gitlab: {
              ...gl,
              accessToken: data.accessToken,
              expireAt: Date.now() + (data.expiresIn ?? 7200) * 1000,
            },
          }
          cached = updated
          writeUserTokenFile(updated)
          return { API_BASE: apiBase, TOKEN: data.accessToken }
        }
      }
    } catch {
      // 刷新失败，用旧 token（可能已过期，API 调用会报错）；stderr 预警提示重登
      console.error(
        '[easywork-gitlab] token 刷新失败（refresh_token 可能已失效），建议尽快执行 gl_login 重新授权。',
      )
    }
  }

  return { API_BASE: apiBase, TOKEN: accessToken }
}

/** 重置凭证缓存（测试隔离、登录态变更后调用）。 */
export function resetSecretsCache(): void {
  cached = undefined
}
