#!/usr/bin/env node
/**
 * 人员接入 token 管理 CLI（在 broker 机器本地执行，不经过 HTTP）。
 *
 * 用法：
 *   tsx scripts/tokenCli.ts issue <user>   # 发放：输出明文 token（仅此一次可见）
 *   tsx scripts/tokenCli.ts revoke <user>  # 吊销：删除该用户全部 token
 *   tsx scripts/tokenCli.ts list           # 列出记录（hash + user）
 */
import {
  issuePersonalToken,
  revokePersonalTokens,
  listPersonalTokens,
  personalTokensFile,
  denyUser,
  allowUser,
} from '../src/personalTokens'

const [, , action, user] = process.argv
const file = personalTokensFile()

if (action === 'issue') {
  if (!user) {
    console.error('用法：tsx scripts/tokenCli.ts issue <user>')
    process.exit(1)
  }
  const { token, record } = issuePersonalToken(user, file)
  console.log(`user     : ${record.user}`)
  console.log(`token    : ${token}`)
  console.log('请妥善保存（明文仅此一次）；宿主接入 URL 以 ?token=<token> 携带。')
} else if (action === 'revoke') {
  if (!user) {
    console.error('用法：tsx scripts/tokenCli.ts revoke <user>')
    process.exit(1)
  }
  const removed = revokePersonalTokens(user, file)
  denyUser(user, file)
  console.log(`已吊销 ${user} 的 ${removed} 个 token 并拉黑该用户（含钉钉扫码身份，≤60s 生效）。`)
} else if (action === 'deny') {
  if (!user) {
    console.error('用法：tsx scripts/tokenCli.ts deny <user>')
    process.exit(1)
  }
  denyUser(user, file)
  console.log(`已拉黑 ${user}（钉钉扫码与 ewp_ 身份统一生效，≤60s）。`)
} else if (action === 'allow') {
  if (!user) {
    console.error('用法：tsx scripts/tokenCli.ts allow <user>')
    process.exit(1)
  }
  allowUser(user, file)
  console.log(`已解除 ${user} 的拉黑。`)
} else if (action === 'list') {
  const records = listPersonalTokens(file)
  if (records.length === 0) {
    console.log('（无记录）')
  } else {
    for (const r of records) console.log(`${r.user}\t${r.createdAt}\t${r.tokenHash.slice(0, 12)}…`)
  }
} else {
  console.error(
    '用法：tsx scripts/tokenCli.ts issue <user> | revoke <user> | deny <user> | allow <user> | list',
  )
  process.exit(1)
}
