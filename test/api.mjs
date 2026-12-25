/**
 * Worker HTTP API 回归测试（离线）
 *
 * 覆盖：
 * - /api/status 返回的版本号与 package.json 一致
 * - POST /api/settings 支持保存与边界夹取 timeDriftMinutes（含 0 关闭漂移）
 * - GET /api/accounts 返回漂移后的 effectiveSignTime 与 timeDriftMinutes
 *
 * 运行：node test/api.mjs
 */

import { readFileSync } from 'node:fs'
import worker from '../src/index.js'
import * as store from '../src/store.js'
import { createSession, setPassword } from '../src/lib/panel-auth.js'

let passed = 0
let failed = 0

function check(name, actual, expected) {
  if (actual === expected) {
    passed++
    console.log(`  \u2713 ${name}`)
  } else {
    failed++
    console.error(`  \u2717 ${name}\n      实际: ${JSON.stringify(actual)}\n      期望: ${JSON.stringify(expected)}`)
  }
}

function fakeEnv(extra = {}) {
  const map = new Map()
  return Object.assign({
    SECRET_KEY: 'test-secret-key-for-api-test',
    ADMIN_PASSWORD: 'test-admin-password',
    KG_KV: {
      get: async (k) => (map.has(k) ? map.get(k) : null),
      put: async (k, v) => { map.set(k, v) },
      delete: async (k) => { map.delete(k) },
    },
  }, extra)
}

const ctx = { waitUntil: () => {} }
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

function apiReq(path, { method = 'GET', token = 'test-admin-password', body } = {}) {
  const headers = {}
  if (token) headers['X-Admin-Token'] = token
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  return new Request('https://example.com' + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
}

console.log('1. /api/status 版本一致性')
{
  const env = fakeEnv()
  const res = await worker.fetch(apiReq('/api/status', { token: '' }), env, ctx)
  const data = await res.json()
  check('status 返回 200', res.status, 200)
  check('版本号与 package.json 一致', data.version, pkg.version)
}

console.log('\n2. POST /api/settings 保存 timeDriftMinutes')
{
  const env = fakeEnv()

  const res1 = await worker.fetch(apiReq('/api/settings', {
    method: 'POST',
    body: { timeDriftMinutes: 45 },
  }), env, ctx)
  const data1 = await res1.json()
  check('保存漂移幅度返回 200', res1.status, 200)
  check('响应返回更新后的 timeDriftMinutes', data1.settings.timeDriftMinutes, 45)

  const resGet = await worker.fetch(apiReq('/api/settings'), env, ctx)
  const dataGet = await resGet.json()
  check('持久化后重新读取为 45', dataGet.settings.timeDriftMinutes, 45)

  const resZero = await worker.fetch(apiReq('/api/settings', {
    method: 'POST',
    body: { timeDriftMinutes: 0 },
  }), env, ctx)
  const dataZero = await resZero.json()
  check('填 0 可关闭漂移', dataZero.settings.timeDriftMinutes, 0)

  const resClamp = await worker.fetch(apiReq('/api/settings', {
    method: 'POST',
    body: { timeDriftMinutes: 999 },
  }), env, ctx)
  const dataClamp = await resClamp.json()
  check('超出上限被夹取为 180', dataClamp.settings.timeDriftMinutes, 180)

  const resAlert = await worker.fetch(apiReq('/api/settings', {
    method: 'POST',
    body: { enableAlertEmail: false },
  }), env, ctx)
  const dataAlert = await resAlert.json()
  check('可关闭异常邮件告警开关', dataAlert.settings.enableAlertEmail, false)
}

console.log('\n3. GET /api/accounts 返回今日漂移时间')
{
  const env = fakeEnv()
  await store.saveSettings(env, { timeDriftMinutes: 0 })
  await store.updateAccounts(env, (list) => {
    list.push(store.newAccountRecord({ userid: '10086', token: 'tok', name: '演示', signTime: '02:30', source: 'qr' }))
    return list
  })

  const res = await worker.fetch(apiReq('/api/accounts'), env, ctx)
  const data = await res.json()
  check('accounts 返回 200', res.status, 200)
  check('关闭漂移时 effectiveSignTime 等于设定时间', data.accounts[0].effectiveSignTime, '02:30')
  check('返回当前 timeDriftMinutes', data.accounts[0].timeDriftMinutes, 0)
}

console.log('\n4. 会话令牌优先校验（不触发 PBKDF2 慢哈希）')
{
  const env = fakeEnv()
  await setPassword(env, 'my-strong-pass-2026')
  const sess = await createSession(env, { ip: '1.2.3.4', ua: 'test' })

  let pwdReads = 0
  const rawGet = env.KG_KV.get
  env.KG_KV.get = async (k) => {
    if (k === 'kg:panel:password') pwdReads++
    return rawGet(k)
  }

  const res1 = await worker.fetch(apiReq('/api/accounts', { token: sess.token }), env, ctx)
  check('会话令牌访问受保护接口返回 200', res1.status, 200)
  check('会话鉴权不读取口令哈希（零 PBKDF2 开销）', pwdReads, 0)

  const resLogout = await worker.fetch(apiReq('/api/auth/login/session', { method: 'DELETE', token: sess.token }), env, ctx)
  check('退出登录返回 200', resLogout.status, 200)
  check('退出登录也不触发 PBKDF2', pwdReads, 0)

  // 退出后原会话失效，而直接携带新口令仍可正常鉴权
  const resAfter = await worker.fetch(apiReq('/api/accounts', { token: sess.token }), env, ctx)
  check('退出后旧会话被拒', resAfter.status, 401)
  const resPwd = await worker.fetch(apiReq('/api/accounts', { token: 'my-strong-pass-2026' }), env, ctx)
  check('直接携带管理口令仍可回退通过', resPwd.status, 200)
}

console.log('\n5. /api/status 失败限流与告警通道状态')
{
  const env = fakeEnv({
    EMAIL: { send: async () => ({ messageId: 'm1' }) },
  })
  await setPassword(env, 'status-lock-pass-2026')

  // 无凭据查询状态：暴露 alertEmailConfigured（支持原生 [[send_email]]）且不计失败
  const pubRes = await worker.fetch(apiReq('/api/status', { token: '' }), env, ctx)
  const pubData = await pubRes.json()
  check('原生 EMAIL 绑定时 alertEmailConfigured 为真', pubData.alertEmailConfigured, true)
  check('无 Resend 时 emailConfigured 仍为假', pubData.emailConfigured, false)

  // 同一 IP 连续 10 次带错误口令打 /api/status 必须触发锁定，阻止无限爆破与 PBKDF2 放大
  let pwdReads = 0
  const rawGet = env.KG_KV.get
  env.KG_KV.get = async (k) => {
    if (k === 'kg:panel:password') pwdReads++
    return rawGet(k)
  }
  const bruteReq = (tok) => new Request('https://example.com/api/status', {
    headers: { 'X-Admin-Token': tok, 'CF-Connecting-IP': '8.8.8.8' },
  })
  for (let i = 0; i < 10; i++) {
    await worker.fetch(bruteReq('wrong-guess-' + i), env, ctx)
  }
  const readsAtLock = pwdReads
  const lockedRes = await worker.fetch(bruteReq('status-lock-pass-2026'), env, ctx)
  const lockedData = await lockedRes.json()
  check('锁定后 /api/status 即使给正确口令也不通过', lockedData.authenticated, false)
  check('锁定后 /api/status 不再触发 PBKDF2 读取', pwdReads, readsAtLock)
}

console.log('\n6. POST /api/accounts/:id/refresh-token 恢复失效账号状态')
{
  const env = fakeEnv()
  await store.updateAccounts(env, (list) => {
    const rec = store.newAccountRecord({ userid: '10099', token: 'old-tok', name: '待恢复', source: 'qr' })
    rec.lastStatus = 'token_invalid'
    rec.lastRunDate = '2026-12-25'
    rec.lastAlertType = 'token_invalid'
    list.push(rec)
    return list
  })
  const id = (await store.getAccounts(env))[0].id
  const origFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'Content-Type': 'application/json' }),
    text: async () => JSON.stringify({ status: 1, data: { userid: 10099, token: 'new-fresh-tok', t1: 't1' } }),
  })
  try {
    const res = await worker.fetch(apiReq(`/api/accounts/${id}/refresh-token`, { method: 'POST' }), env, ctx)
    check('手动续期返回 200', res.status, 200)
    const saved = (await store.getAccounts(env))[0]
    check('新 token 已写入', saved.token, 'new-fresh-tok')
    check('失效状态已重置为 idle', saved.lastStatus, 'idle')
    check('已清空 lastRunDate 允许当天重新执行', saved.lastRunDate, '')
    check('已清空 lastAlertType 重置告警去重', saved.lastAlertType, '')
  } finally {
    globalThis.fetch = origFetch
  }
}

console.log(`\n${'='.repeat(48)}`)
console.log(`通过 ${passed} 项，失败 ${failed} 项`)
if (failed) process.exitCode = 1
else console.log('Worker API 回归测试通过 \u2705')
