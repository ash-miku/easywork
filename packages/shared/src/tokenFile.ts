/**
 * user-token.json 读写原语（多平台共享：teambition / gitlab / figma / dingtalk 段同居一文件）。
 *
 * 读写均在 <easyworkHome>/user-token.json（EASYWORK_HOME env 可覆盖家目录）；写入自动
 * mkdir + chmod 600。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { userTokenFile } from './paths'
import { inSessionScope, snapshotSessionTokens, replaceSessionTokens } from './sessionTokens'

/** 读取 token 文件；不存在或损坏返回 null。HTTP 会话作用域内读会话内存（磁盘零凭据）。 */
export function readUserTokenFile(): Record<string, unknown> | null {
  if (inSessionScope()) return snapshotSessionTokens() ?? {}
  const f = userTokenFile()
  if (!existsSync(f)) return null
  try {
    const raw = JSON.parse(readFileSync(f, 'utf8'))
    if (raw && typeof raw === 'object') return raw as Record<string, unknown>
  } catch {
    // 损坏文件按不存在处理
  }
  return null
}

/** 写入 token 文件（权限 600；目录不存在自动创建）。HTTP 会话作用域内写会话内存。 **/
export function writeUserTokenFile(data: Record<string, unknown>): void {
  if (inSessionScope()) {
    replaceSessionTokens(data)
    return
  }
  const f = userTokenFile()
  mkdirSync(dirname(f), { recursive: true })
  writeFileSync(f, JSON.stringify(data, null, 2) + '\n', 'utf8')
  try {
    chmodSync(f, 0o600)
  } catch {
    // chmod 失败不阻断（Windows 不支持）
  }
}

/**
 * 合并更新 token 文件的一个段（其余段原样保留）。
 * @param section 段名（teambition / gitlab / figma / dingtalk）
 * @param value 段内容
 * @returns 写入后的完整文件内容
 */
export function updateTokenSection(
  section: string,
  value: Record<string, unknown>,
): Record<string, unknown> {
  const current = readUserTokenFile() ?? {}
  const updated = { ...current, [section]: value }
  writeUserTokenFile(updated)
  return updated
}
