/**
 * 人员接入 token（ewp_ 前缀）：easywork-mcp remote 接入的身份凭证。
 *
 * 与上游平台 token 严格分层：本 token 只回答「谁在接入」（verify 返回 user），
 * 不持有任何上游凭据。存储仅存 sha256 hash（不可逆），明文只在发放时返回一次。
 * 发放/吊销走 broker 机器本地 CLI（scripts/tokenCli.ts），HTTP 面只暴露 verify——
 * 管理动作不上网，无需管理鉴权。吊销后生效延迟取决于 MCP server 的校验缓存（60s）。
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const TOKEN_PREFIX = 'ewp_'

/** 人员 token 记录（存储形态：只含 hash，不含明文）。 */
export interface PersonalTokenRecord {
  tokenHash: string
  user: string
  createdAt: string
}

/** 存储文件：<EASYWORK_HOME 或 ~/.easywork>/personal-tokens.json。 */
export function personalTokensFile(
  home = process.env.EASYWORK_HOME ?? join(homedir(), '.easywork'),
): string {
  return join(home, 'personal-tokens.json')
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function loadRecords(file: string): PersonalTokenRecord[] {
  if (!existsSync(file)) return []
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(parsed) ? (parsed as PersonalTokenRecord[]) : []
  } catch {
    return []
  }
}

function saveRecords(file: string, records: PersonalTokenRecord[]): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(records, null, 2) + '\n', 'utf8')
}

/**
 * 为用户发放一个新的人员 token：返回明文 token（仅此一次可见）并落 hash 记录。
 * @param user 用户标识（姓名/工号，审计与吊销粒度）
 */
export function issuePersonalToken(
  user: string,
  file = personalTokensFile(),
): { token: string; record: PersonalTokenRecord } {
  if (!user?.trim()) throw new Error('缺少必填参数：user')
  const token = TOKEN_PREFIX + randomBytes(24).toString('base64url')
  const record: PersonalTokenRecord = {
    tokenHash: hashToken(token),
    user: user.trim(),
    createdAt: new Date().toISOString(),
  }
  const records = loadRecords(file)
  records.push(record)
  saveRecords(file, records)
  return { token, record }
}

/**
 * 校验人员 token：hash 命中返回 { user }，否则 null。
 * @param token 明文 token（ewp_ 前缀）
 */
export function verifyPersonalToken(
  token: string,
  file = personalTokensFile(),
): { user: string } | null {
  if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX)) return null
  const hash = hashToken(token)
  const hit = loadRecords(file).find((r) => r.tokenHash === hash)
  return hit ? { user: hit.user } : null
}

/**
 * 吊销某用户的全部人员 token（换人/离职场景；单人多个 token 一次清空）。
 * @returns 删除的记录数
 */
export function revokePersonalTokens(user: string, file = personalTokensFile()): number {
  const records = loadRecords(file)
  const kept = records.filter((r) => r.user !== user)
  saveRecords(file, kept)
  return records.length - kept.length
}

/** 列出全部记录（管理查看；不含明文）。 */
export function listPersonalTokens(file = personalTokensFile()): PersonalTokenRecord[] {
  return loadRecords(file)
}

const DENIED_FILE = 'denied-users.json'

function deniedFile(file = personalTokensFile()): string {
  return join(dirname(file), DENIED_FILE)
}

function loadDenied(file: string): string[] {
  const df = deniedFile(file)
  if (!existsSync(df)) return []
  try {
    const parsed: unknown = JSON.parse(readFileSync(df, 'utf8'))
    return Array.isArray(parsed) ? parsed.filter((u): u is string => typeof u === 'string') : []
  } catch {
    return []
  }
}

/**
 * 用户黑名单（钉钉扫码登录等无 ewp_ token 的身份的吊销手段；ewp_ 用户 revoke 记录后也应 deny）。
 * @returns true 表示已拉黑
 */
export function isUserDenied(user: string, file = personalTokensFile()): boolean {
  return loadDenied(file).includes(user)
}

/** 拉黑用户（refresh/authorize 立即拒绝；对已持 token 在缓存过期后生效）。 */
export function denyUser(user: string, file = personalTokensFile()): void {
  const df = deniedFile(file)
  const list = loadDenied(file)
  if (!list.includes(user)) list.push(user)
  mkdirSync(dirname(df), { recursive: true })
  writeFileSync(df, JSON.stringify(list, null, 2) + '\n', 'utf8')
}

/** 解除拉黑。 */
export function allowUser(user: string, file = personalTokensFile()): void {
  const list = loadDenied(file).filter((u) => u !== user)
  writeFileSync(deniedFile(file), JSON.stringify(list, null, 2) + '\n', 'utf8')
}
