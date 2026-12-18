/**
 * 启动时新版本自检提示（best-effort，绝不影响 server 启动）。
 *
 * 背景：全局安装（npm i -g）后版本固定、无自动更新；本包快速迭代，需要显式提示升级。
 * 与 npx 每次启动硬依赖 registry 解析不同：本检查异步执行、fetch 带超时、任何失败静默
 * 跳过——registry 不可达时行为与不检查完全一致，不构成启动期的网络硬依赖。
 * 提示走 stderr（stdout 为 MCP 协议专用），由入口在 server connect 之后打印。
 *
 * 节流：检查时间落盘 <easyworkHome>/update-check.json，6 小时至多真实请求一次；
 * registry 正常应答才写节流（网络层异常不写，恢复后下次启动即重试）。
 * 跳过条件：CI 环境、EASYWORK_SKIP_UPDATE_CHECK=1。
 */
import { easyworkHome } from '@easywork/shared'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const PACKUMENT_URL = 'https://registry.npmjs.org/easywork-mcp'
const FETCH_TIMEOUT_MS = 3_000
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

export interface UpdateCheckState {
  lastCheckMs: number
}

export interface UpdateCheckOptions {
  currentVersion: string
  /** 测试注入：packument 地址与 fetch 实现、时钟。 */
  packumentUrl?: string
  fetchImpl?: typeof fetch
  now?: () => number
}

export interface UpdateCheckResult {
  /** registry 的 dist-tags.latest；请求失败时缺省。 */
  latestVersion?: string
  /** 有新版时的 stderr 提示文案。 */
  notice?: string
}

/** 从 npm packument 提取 dist-tags.latest；结构不符返回 undefined。 */
export function pickLatestVersion(packument: unknown): string | undefined {
  if (typeof packument !== 'object' || packument === null || !('dist-tags' in packument))
    return undefined
  const distTags: unknown = packument['dist-tags']
  if (typeof distTags !== 'object' || distTags === null || !('latest' in distTags)) return undefined
  const latest: unknown = distTags.latest
  return typeof latest === 'string' && latest.trim() !== '' ? latest : undefined
}

/** 语义化版本比较（数字段逐位比，忽略 prerelease 后缀）：>0 / 0 / <0。 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .split('-')[0]
      .split('.')
      .map((s) => Number.parseInt(s, 10) || 0)
  const [pa, pb] = [parse(a), parse(b)]
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

function readState(stateFile: string): UpdateCheckState | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(stateFile, 'utf8'))
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'lastCheckMs' in parsed &&
      typeof parsed.lastCheckMs === 'number'
    ) {
      return { lastCheckMs: parsed.lastCheckMs }
    }
  } catch {
    // 无状态 / 文件损坏：视为从未检查
  }
  return undefined
}

function writeState(stateFile: string, state: UpdateCheckState): void {
  try {
    mkdirSync(dirname(stateFile), { recursive: true })
    writeFileSync(stateFile, JSON.stringify(state), 'utf8')
  } catch {
    // best-effort：家目录只读等场景下放弃节流记录，不影响检查本身
  }
}

/** 执行一次自检；返回 notice（有新版时）。失败、节流期内、CI 环境一律返回空对象。 */
export async function checkForUpdate(options: UpdateCheckOptions): Promise<UpdateCheckResult> {
  if (process.env.CI || process.env.EASYWORK_SKIP_UPDATE_CHECK === '1') return {}
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? Date.now
  const url = options.packumentUrl ?? PACKUMENT_URL
  const stateFile = join(easyworkHome(), 'update-check.json')
  const state = readState(stateFile)
  if (state && now() - state.lastCheckMs < CHECK_INTERVAL_MS) return {}

  let latest: string | undefined
  try {
    const res = await fetchImpl(url, {
      headers: { accept: 'application/vnd.npm+json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (!res.ok) {
      writeState(stateFile, { lastCheckMs: now() })
      return {}
    }
    latest = pickLatestVersion(await res.json())
  } catch {
    return {} // 网络层失败（含超时）：静默跳过，不写节流，恢复后下次启动即重试
  }
  if (!latest) return {}
  writeState(stateFile, { lastCheckMs: now() })

  if (compareSemver(latest, options.currentVersion) > 0) {
    return {
      latestVersion: latest,
      notice: `[easywork-mcp] 有新版 ${latest}（当前 ${options.currentVersion}），升级：npm i -g easywork-mcp@latest`,
    }
  }
  return { latestVersion: latest }
}
