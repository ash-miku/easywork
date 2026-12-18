/**
 * HTTP 会话的内存 token 存储（AsyncLocalStorage）。
 *
 * 背景：remote 模式下服务端是多人可登录的共享机器，token 落盘即泄漏（明确约束：
 * token 不落共享服务端）。因此 HTTP 会话的 token 只存在于会话级内存上下文——login
 * 写入、packages 读 token 均在 AsyncLocalStorage 作用域内完成，进程重启/会话关闭
 * 即失效，磁盘零凭据。stdio 模式不进入此作用域，行为与历史版本一致（读写
 * ~/.easywork/user-token.json）。
 */
import { AsyncLocalStorage } from 'node:async_hooks'

const sessionStore = new AsyncLocalStorage<Record<string, unknown>>()

/** 在会话 token 作用域内执行 fn：作用域内 readUserTokenFile/writeUserTokenFile 全部走内存。 */
export function runWithSessionTokens<T>(
  tokens: Record<string, unknown>,
  fn: () => Promise<T>,
): Promise<T> {
  return sessionStore.run(tokens, fn)
}

/** 当前是否处于 HTTP 会话作用域。 */
export function inSessionScope(): boolean {
  return sessionStore.getStore() !== undefined
}

/** 会话内快照（tokenFile 读拦截用）；作用域外返回 undefined。 */
export function snapshotSessionTokens(): Record<string, unknown> | undefined {
  const cur = sessionStore.getStore()
  return cur ? { ...cur } : undefined
}

/** 会话内整体替换（tokenFile 写拦截用）。作用域外调用为空操作。 */
export function replaceSessionTokens(data: Record<string, unknown>): void {
  const cur = sessionStore.getStore()
  if (!cur) return
  for (const key of Object.keys(cur)) delete cur[key]
  Object.assign(cur, data)
}
