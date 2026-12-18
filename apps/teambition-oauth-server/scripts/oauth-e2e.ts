#!/usr/bin/env node
/**
 * 端到端联调：模拟 MCP 宿主走完整 OAuth 2.1 流程打 broker(AS) + mcp(RS)。
 *
 * 流程：DCR 注册 → authorize(PKCE S256 + state + resource) → 表单贴 ewp_ token →
 * 302 拿 code → token 交换 → Bearer 调 /mcp initialize → tools/list → refresh 续期 → 复用旧 refresh 应失败。
 *
 * 用法：tsx scripts/oauth-e2e.ts <brokerBase> <mcpBase> <ewpToken>
 */
import { createHash, randomBytes } from 'node:crypto'

const [brokerBase, mcpBase, ewpToken] = process.argv.slice(2)
if (!brokerBase || !mcpBase || !ewpToken) {
  console.error('用法：tsx oauth-e2e.ts <brokerBase> <mcpBase> <ewpToken>')
  process.exit(1)
}

function assert(cond: boolean, label: string) {
  if (!cond) {
    console.error(`✗ ${label}`)
    process.exit(1)
  }
  console.log(`✓ ${label}`)
}

const b64url = (buf: Uint8Array) => Buffer.from(buf).toString('base64url')
const verifier = b64url(randomBytes(32))
const challenge = b64url(createHash('sha256').update(verifier).digest())
const state = b64url(randomBytes(8))

// 1. DCR
const reg = await fetch(`${brokerBase}/oauth/register`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ client_name: 'e2e-host', redirect_uris: ['http://127.0.0.1:9999/cb'] }),
})
assert(reg.status === 201, 'DCR 注册 201')
const regBody: unknown = await reg.json()
const clientId =
  typeof regBody === 'object' && regBody !== null && 'client_id' in regBody
    ? regBody.client_id
    : undefined
assert(typeof clientId === 'string' && clientId.length > 0, '拿到 client_id')
const client_id = clientId as string

// 2. AS metadata 发现
const asMeta: unknown = await (
  await fetch(`${brokerBase}/.well-known/oauth-authorization-server`)
).json()
const grants =
  typeof asMeta === 'object' && asMeta !== null && 'grant_types_supported' in asMeta
    ? asMeta.grant_types_supported
    : undefined
assert(
  Array.isArray(grants) && grants.includes('authorization_code'),
  'AS metadata 含 authorization_code',
)

// 3. authorize（PKCE）：GET 拿表单 → POST 贴 ewp_
const authQ = new URLSearchParams({
  response_type: 'code',
  client_id,
  redirect_uri: 'http://127.0.0.1:9999/cb',
  code_challenge: challenge,
  code_challenge_method: 'S256',
  state,
  resource: `${mcpBase}/mcp`,
})
const form = await (await fetch(`${brokerBase}/oauth/authorize?${authQ}`)).text()
assert(form.includes('token'), 'authorize 返回表单')
const post = await fetch(`${brokerBase}/oauth/authorize`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  redirect: 'manual',
  body: `${authQ}&token=${encodeURIComponent(ewpToken)}`,
})
assert(post.status === 302 || post.status === 303, 'authorize POST 302')
const loc = new URL(post.headers.get('location') ?? '')
const code = loc.searchParams.get('code') ?? ''
assert(code !== '' && loc.searchParams.get('state') === state, '302 带 code + state 回传')

// 4. token 交换
const tokenRes = await fetch(`${brokerBase}/oauth/token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: 'http://127.0.0.1:9999/cb',
    client_id,
    code_verifier: verifier,
  }),
})
assert(tokenRes.status === 200, 'token 交换 200')
const tok = (await tokenRes.json()) as { access_token: string; refresh_token: string }
assert(!!tok.access_token && !!tok.refresh_token, 'access+refresh 形态')

// 5. Bearer 打 /mcp（先无 token 应 401 + WWW-Authenticate）
const noAuth = await fetch(`${mcpBase}/mcp`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: '{}',
})
assert(
  noAuth.status === 401 && /resource_metadata/.test(noAuth.headers.get('www-authenticate') ?? ''),
  '无 Bearer → 401 + resource_metadata challenge',
)

const init = await fetch(`${mcpBase}/mcp`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${tok.access_token}`,
  },
  body: JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'e2e', version: '0' },
    },
  }),
})
assert(init.status === 200, 'initialize 200')
const sid = init.headers.get('mcp-session-id')
assert(!!sid, '拿到 mcp-session-id')
const initBody = await init.text()
assert(/easywork-mcp/.test(initBody), 'serverInfo 回包')

// 6. 错 token 401
const bad = await fetch(`${mcpBase}/mcp`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer x.y.z' },
  body: '{}',
})
assert(bad.status === 401, '坏 JWT → 401')

// 7. refresh 轮换
const ref = await fetch(`${brokerBase}/oauth/token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: tok.refresh_token,
    client_id,
  }),
})
assert(ref.status === 200, 'refresh 续期 200')
const refTok = (await ref.json()) as { refresh_token: string }
assert(refTok.refresh_token !== tok.refresh_token, 'refresh 已轮换')
const refReuse = await fetch(`${brokerBase}/oauth/token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: tok.refresh_token,
    client_id,
  }),
})
assert(refReuse.status === 400, '旧 refresh 复用被拒')

// 8. Origin 防护（MCP 2.0）：恶意 Origin → 403；无 Origin（CLI 宿主）→ 正常
const evil = await fetch(`${mcpBase}/mcp`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' },
  body: '{}',
})
assert(evil.status === 403, '恶意 Origin → 403')

// 9. RS metadata
const rsMeta = (await (await fetch(`${mcpBase}/.well-known/oauth-protected-resource`)).json()) as {
  authorization_servers: string[]
}
assert(
  rsMeta.authorization_servers[0].includes(brokerBase.replace('http://', '')),
  'RS metadata 指向 AS',
)

// 10. OIDC Discovery 别名
const oidc = await fetch(`${brokerBase}/.well-known/openid-configuration`)
assert(oidc.status === 200, 'OIDC discovery 别名可用')

console.log('\n端到端 OAuth 2.1 全流程通过 ✅')
