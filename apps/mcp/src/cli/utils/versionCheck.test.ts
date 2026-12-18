import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkForUpdate, compareSemver, pickLatestVersion } from './versionCheck'

const PACKUMENT_OK = { 'dist-tags': { latest: '0.9.1' } }

/** 隔离 EASYWORK_HOME 与跳过开关，逐项保存/恢复。 */
function withIsolatedEnv(fn: () => Promise<void> | void): Promise<void> | void {
  const home = mkdtempSync(join(tmpdir(), 'ewm-updatecheck-'))
  const saved = {
    EASYWORK_HOME: process.env.EASYWORK_HOME,
    CI: process.env.CI,
    EASYWORK_SKIP_UPDATE_CHECK: process.env.EASYWORK_SKIP_UPDATE_CHECK,
  }
  process.env.EASYWORK_HOME = home
  delete process.env.CI
  delete process.env.EASYWORK_SKIP_UPDATE_CHECK
  const cleanup = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(home, { recursive: true, force: true })
  }
  try {
    const r = fn()
    if (r instanceof Promise) return r.finally(cleanup)
    cleanup()
  } catch (e) {
    cleanup()
    throw e
  }
}

const okFetch =
  (body: unknown): typeof fetch =>
  () =>
    Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))
const failFetch = (): typeof fetch => () => Promise.reject(new Error('network unreachable'))

test('pickLatestVersion：正常 packument / 缺 dist-tags / 坏输入', () => {
  assert.equal(pickLatestVersion(PACKUMENT_OK), '0.9.1')
  assert.equal(pickLatestVersion({ 'dist-tags': {} }), undefined)
  assert.equal(pickLatestVersion({ 'dist-tags': { latest: '' } }), undefined)
  assert.equal(pickLatestVersion({}), undefined)
  assert.equal(pickLatestVersion(null), undefined)
  assert.equal(pickLatestVersion('oops'), undefined)
})

test('compareSemver：逐位比较、忽略 prerelease 后缀', () => {
  assert.ok(compareSemver('0.9.2', '0.9.1') > 0)
  assert.ok(compareSemver('0.10.0', '0.9.9') > 0)
  assert.ok(compareSemver('1.0.0', '0.99.99') > 0)
  assert.equal(compareSemver('0.9.1', '0.9.1'), 0)
  assert.ok(compareSemver('0.9.1', '0.9.2') < 0)
  assert.ok(compareSemver('0.9.2-beta.1', '0.9.1') > 0)
})

test('checkForUpdate：有新版时返回 stderr 提示并落盘节流状态', () =>
  withIsolatedEnv(async () => {
    const r = await checkForUpdate({
      currentVersion: '0.9.1',
      fetchImpl: okFetch({ 'dist-tags': { latest: '0.10.0' } }),
    })
    assert.equal(r.latestVersion, '0.10.0')
    assert.match(r.notice ?? '', /0\.10\.0/)
    assert.match(r.notice ?? '', /npm i -g easywork-mcp@latest/)
    assert.ok(existsSync(join(process.env.EASYWORK_HOME!, 'update-check.json')))
  }))

test('checkForUpdate：已是最新版不提示', () =>
  withIsolatedEnv(async () => {
    const r = await checkForUpdate({ currentVersion: '0.9.1', fetchImpl: okFetch(PACKUMENT_OK) })
    assert.equal(r.notice, undefined)
    assert.equal(r.latestVersion, '0.9.1')
  }))

test('checkForUpdate：网络失败静默跳过且不写节流', () =>
  withIsolatedEnv(async () => {
    const r = await checkForUpdate({ currentVersion: '0.9.1', fetchImpl: failFetch() })
    assert.deepEqual(r, {})
    assert.equal(existsSync(join(process.env.EASYWORK_HOME!, 'update-check.json')), false)
  }))

test('checkForUpdate：registry 非 200 视为已检查（写节流）且不提示', () =>
  withIsolatedEnv(async () => {
    const fetchImpl: typeof fetch = () => Promise.resolve(new Response('oops', { status: 503 }))
    const r = await checkForUpdate({ currentVersion: '0.9.1', fetchImpl })
    assert.deepEqual(r, {})
    assert.ok(existsSync(join(process.env.EASYWORK_HOME!, 'update-check.json')))
  }))

test('checkForUpdate：节流期内不发起请求', () =>
  withIsolatedEnv(async () => {
    const stateFile = join(process.env.EASYWORK_HOME!, 'update-check.json')
    writeFileSync(stateFile, JSON.stringify({ lastCheckMs: Date.now() }), 'utf8')
    let calls = 0
    const fetchImpl: typeof fetch = () => {
      calls++
      return Promise.resolve(
        new Response(JSON.stringify({ 'dist-tags': { latest: '9.9.9' } }), { status: 200 }),
      )
    }
    const r = await checkForUpdate({ currentVersion: '0.9.1', fetchImpl })
    assert.deepEqual(r, {})
    assert.equal(calls, 0)
  }))

test('checkForUpdate：CI 与 EASYWORK_SKIP_UPDATE_CHECK=1 均跳过', () =>
  withIsolatedEnv(async () => {
    let calls = 0
    const fetchImpl: typeof fetch = () => {
      calls++
      return Promise.resolve(new Response('{}', { status: 200 }))
    }
    process.env.CI = '1'
    assert.deepEqual(await checkForUpdate({ currentVersion: '0.9.1', fetchImpl }), {})
    delete process.env.CI
    process.env.EASYWORK_SKIP_UPDATE_CHECK = '1'
    assert.deepEqual(await checkForUpdate({ currentVersion: '0.9.1', fetchImpl }), {})
    assert.equal(calls, 0)
  }))
