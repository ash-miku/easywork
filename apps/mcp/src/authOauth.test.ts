/**
 * verifyAccessToken 行为测试：node:crypto 生成 EC 密钥，crypto.subtle 自签 ES256 JWT
 * （P1363 签名，与 broker/AS 产出一致），本地 http server 提供 JWKS。覆盖验签往返、
 * 过期/错签名/错 iss/错 aud/坏格式、kid 未命中触发 JWKS 重拉、broker 不可达 fail-closed。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { generateKeyPairSync } from 'node:crypto'
import { verifyAccessToken } from './authOauth'

const ISSUER = 'http://127.0.0.1:3001'
const AUDIENCE = 'https://mcp.example.work/mcp'

/** 一把测试用 P-256 密钥：私钥 JWK（自签）+ 公钥 JWK（serve 到 JWKS）。 */
interface TestKey {
  kid: string
  privateJwk: { kty: string; crv: string; x: string; y: string; d: string }
  publicJwk: Record<string, unknown>
}

function makeKey(kid: string): TestKey {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const privateJwk = privateKey.export({ format: 'jwk' }) as {
    kty: string
    crv: string
    x: string
    y: string
    d: string
  }
  return {
    kid,
    privateJwk,
    publicJwk: {
      kty: privateJwk.kty,
      crv: privateJwk.crv,
      x: privateJwk.x,
      y: privateJwk.y,
      kid,
      alg: 'ES256',
      use: 'sig',
    },
  }
}

/** 按 AS 契约签一个 access token：header {alg,typ,kid} + claims，ES256(P-256/SHA-256) P1363 签名。 */
async function signJwt(
  key: TestKey,
  claims: Record<string, unknown>,
  headerOverrides: Record<string, unknown> = {},
): Promise<string> {
  const header = JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: key.kid, ...headerOverrides })
  const payload = JSON.stringify(claims)
  const signingInput = `${Buffer.from(header).toString('base64url')}.${Buffer.from(payload).toString('base64url')}`
  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    key.privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    cryptoKey,
    new TextEncoder().encode(signingInput),
  )
  return `${signingInput}.${Buffer.from(signature).toString('base64url')}`
}

/** 契约缺省 claims（exp=600s）；overrides 覆盖单测关心的字段。 */
function claims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000)
  return {
    iss: ISSUER,
    aud: AUDIENCE,
    sub: 'wells',
    iat: now,
    exp: now + 600,
    scope: 'easywork:all',
    ...overrides,
  }
}

/** 本地 JWKS server：可热更新密钥集、统计拉取次数（每个用例独立端口 → 独立缓存槽）。 */
interface JwksServer {
  url: string
  fetchCount: () => number
  setKeys: (keys: Record<string, unknown>[]) => void
  close: () => Promise<void>
}

async function startJwksServer(keys: Record<string, unknown>[]): Promise<JwksServer> {
  let current = keys
  let count = 0
  const server = createServer((req, res) => {
    if (req.url !== '/.well-known/jwks.json') {
      res.writeHead(404)
      res.end()
      return
    }
    count++
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ keys: current }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('JWKS 测试服务器未拿到端口')
  return {
    url: `http://127.0.0.1:${address.port}/.well-known/jwks.json`,
    fetchCount: () => count,
    setKeys: (next) => {
      current = next
    },
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  }
}

test('验签往返：有效 ES256 token → { user: sub }；aud 接受数组与缺省资源名', async () => {
  const key = makeKey('k-roundtrip')
  const server = await startJwksServer([key.publicJwk])
  const opts = { jwksUrl: server.url, issuer: ISSUER, audience: AUDIENCE }
  try {
    assert.deepEqual(await verifyAccessToken(await signJwt(key, claims()), opts), { user: 'wells' })
    // AS 未收到 resource 参数时的缺省 aud
    assert.deepEqual(
      await verifyAccessToken(await signJwt(key, claims({ aud: 'easywork-mcp' })), opts),
      { user: 'wells' },
    )
    // aud 为数组且包含期望值
    assert.deepEqual(
      await verifyAccessToken(await signJwt(key, claims({ aud: ['other-api', AUDIENCE] })), opts),
      { user: 'wells' },
    )
  } finally {
    await server.close()
  }
})

test('过期 token → null', async () => {
  const key = makeKey('k-expired')
  const server = await startJwksServer([key.publicJwk])
  try {
    const now = Math.floor(Date.now() / 1000)
    const r = await verifyAccessToken(await signJwt(key, claims({ exp: now - 1 })), {
      jwksUrl: server.url,
      issuer: ISSUER,
      audience: AUDIENCE,
    })
    assert.equal(r, null)
  } finally {
    await server.close()
  }
})

test('错签名（kid 命中 JWKS 但签名来自另一把私钥）→ null', async () => {
  const good = makeKey('k-spoofed')
  const rogue = makeKey('k-rogue')
  const server = await startJwksServer([good.publicJwk])
  try {
    const token = await signJwt(rogue, claims(), { kid: good.kid })
    const r = await verifyAccessToken(token, {
      jwksUrl: server.url,
      issuer: ISSUER,
      audience: AUDIENCE,
    })
    assert.equal(r, null)
  } finally {
    await server.close()
  }
})

test('错 issuer → null', async () => {
  const key = makeKey('k-iss')
  const server = await startJwksServer([key.publicJwk])
  try {
    const r = await verifyAccessToken(await signJwt(key, claims({ iss: 'http://evil.example' })), {
      jwksUrl: server.url,
      issuer: ISSUER,
      audience: AUDIENCE,
    })
    assert.equal(r, null)
  } finally {
    await server.close()
  }
})

test('错 audience → null', async () => {
  const key = makeKey('k-aud')
  const server = await startJwksServer([key.publicJwk])
  try {
    const r = await verifyAccessToken(
      await signJwt(key, claims({ aud: 'https://other.example/api' })),
      {
        jwksUrl: server.url,
        issuer: ISSUER,
        audience: AUDIENCE,
      },
    )
    assert.equal(r, null)
  } finally {
    await server.close()
  }
})

test('坏 JWT 格式 / alg 不支持 / payload 非 JSON / sub 空 → null', async () => {
  const key = makeKey('k-format')
  const server = await startJwksServer([key.publicJwk])
  const opts = { jwksUrl: server.url, issuer: ISSUER, audience: AUDIENCE }
  try {
    for (const bad of ['', 'abc', 'a.b', 'a.b.c.d', '...']) {
      assert.equal(await verifyAccessToken(bad, opts), null)
    }
    assert.equal(
      await verifyAccessToken(await signJwt(key, claims(), { alg: 'HS256' }), opts),
      null,
    )
    const parts = (await signJwt(key, claims())).split('.')
    const brokenPayload = `${parts[0]}.${Buffer.from('not-json').toString('base64url')}.${parts[2]}`
    assert.equal(await verifyAccessToken(brokenPayload, opts), null)
    assert.equal(await verifyAccessToken(await signJwt(key, claims({ sub: '' })), opts), null)
  } finally {
    await server.close()
  }
})

test('kid 未命中触发 JWKS 重拉一次（AS 密钥轮换后新 token 可用）', async () => {
  const oldKey = makeKey('k-old')
  const newKey = makeKey('k-new')
  const server = await startJwksServer([oldKey.publicJwk])
  const opts = { jwksUrl: server.url, issuer: ISSUER, audience: AUDIENCE }
  try {
    assert.deepEqual(await verifyAccessToken(await signJwt(oldKey, claims()), opts), {
      user: 'wells',
    })
    assert.equal(server.fetchCount(), 1)
    // 缓存仍在 TTL 内，但新 kid 未命中 → 必须重拉
    server.setKeys([oldKey.publicJwk, newKey.publicJwk])
    assert.deepEqual(await verifyAccessToken(await signJwt(newKey, claims()), opts), {
      user: 'wells',
    })
    assert.equal(server.fetchCount(), 2)
  } finally {
    await server.close()
  }
})

test('JWKS 不可达 → null（fail-closed 不抛）', async () => {
  const r = await verifyAccessToken(await signJwt(makeKey('k-unreachable'), claims()), {
    jwksUrl: 'http://127.0.0.1:1/.well-known/jwks.json',
    issuer: ISSUER,
    audience: AUDIENCE,
  })
  assert.equal(r, null)
})
