/**
 * 异常邮件告警与请求超时测试（离线）
 *
 * 覆盖：
 * - evaluateAlert 三类告警触发条件、去重与信息脱敏
 * - sendAlertEmail 通道优先级（Cloudflare [[send_email]] > Resend）与未配置静默跳过
 * - executeCheckin 告警端到端集成（状态转换发一次、重复不刷屏、恢复后重置）
 * - kugouRequest 超时保护（AbortSignal.timeout）
 *
 * 运行：node test/notify.mjs
 */

import { evaluateAlert, hasAlertChannel, maskUid, parseVipExpiryMs, sendAlertEmail } from '../src/lib/notify.js'
import { kugouRequest } from '../src/lib/request.js'
import * as store from '../src/store.js'
import { runCheckinForAccount, shanghaiNow } from '../src/tasks.js'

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
    SECRET_KEY: 'notify-test-secret',
    ADMIN_PASSWORD: 'admin-password',
    KG_KV: {
      get: async (k) => (map.has(k) ? map.get(k) : null),
      put: async (k, v) => { map.set(k, v) },
      delete: async (k) => { map.delete(k) },
    },
  }, extra)
}

console.log('1. 工具函数：脱敏与时间解析')
{
  check('UID 脱敏', maskUid('800000001'), '800***001')
  check('短 UID 脱敏', maskUid('1234'), '***')
  const ms = parseVipExpiryMs('2026-12-26 12:00:00')
  check('北京时间完整解析', ms, Date.parse('2026-12-26T12:00:00+08:00'))
  const dayMs = parseVipExpiryMs('2026-12-26')
  check('日期仅年月解析到当日 23:59:59', dayMs, Date.parse('2026-12-26T23:59:59+08:00'))
}

console.log('\n2. 告警判定与去重（零噪音策略）')
{
  const account = {
    id: 'acc_1',
    name: '主账号',
    userid: '800000001',
    token: 'SUPER_SECRET_TOKEN_12345',
    lastAlertType: '',
    lastAlertKey: '',
  }

  // 正常完成绝不发信
  const okAlert = evaluateAlert({
    account,
    result: { ok: true, tokenInvalid: false, steps: [], svipEndTime: '2026-12-26 12:00:00' },
    finished: true,
    conceptDone: true,
    attemptsToday: 0,
    maxAttempts: 3,
    today: '2026-12-25',
    beijingTime: '2026-12-25 08:00',
    nowMs: Date.parse('2026-12-25T08:00:00+08:00'),
  })
  check('正常完成不触发告警', okAlert, null)

  // token 失效首次触发，且正文不泄露任何敏感字段
  const invAlert = evaluateAlert({
    account,
    result: { ok: false, tokenInvalid: true, message: 'token 已失效，请重新登录', steps: [{ name: '登录校验', ok: false, message: 'error_code=20018' }] },
    finished: true,
    conceptDone: false,
    attemptsToday: 0,
    maxAttempts: 3,
    today: '2026-12-25',
    beijingTime: '2026-12-25 08:00',
  })
  check('token 失效触发告警', invAlert && invAlert.type, 'token_invalid')
  check('告警正文不含明文 token', invAlert.text.includes('SUPER_SECRET_TOKEN_12345'), false)
  check('告警正文脱敏 UID', invAlert.text.includes('800***001'), true)

  // 已处于 token_invalid 告警态时不重复刷屏
  const dupInv = evaluateAlert({
    account: Object.assign({}, account, { lastAlertType: 'token_invalid' }),
    result: { ok: false, tokenInvalid: true, steps: [] },
    finished: true,
    conceptDone: false,
    attemptsToday: 0,
    maxAttempts: 3,
    today: '2026-12-26',
  })
  check('重复 token 失效被去重', dupInv, null)

  // 当日重试耗尽触发 failed 告警，且同日去重
  const failAlert = evaluateAlert({
    account,
    result: { ok: false, tokenInvalid: false, message: '网络异常', steps: [] },
    finished: false,
    conceptDone: false,
    attemptsToday: 3,
    maxAttempts: 3,
    today: '2026-12-25',
  })
  check('重试耗尽触发 failed 告警', failAlert && failAlert.type, 'failed')
  const dupFail = evaluateAlert({
    account: Object.assign({}, account, { lastAlertKey: '2026-12-25:failed' }),
    result: { ok: false, tokenInvalid: false, steps: [] },
    finished: false,
    conceptDone: false,
    attemptsToday: 3,
    maxAttempts: 3,
    today: '2026-12-25',
  })
  check('同日重复 failed 被去重', dupFail, null)

  // 概念版 VIP 剩余 < 48 小时且今日未领到 -> 触发临期告警
  const nowMs = Date.parse('2026-12-25T10:00:00+08:00')
  const expAlert = evaluateAlert({
    account,
    result: { ok: true, tokenInvalid: false, svipEndTime: '2026-12-26 20:00:00', steps: [] },
    finished: false,
    conceptDone: false,
    attemptsToday: 1,
    maxAttempts: 3,
    today: '2026-12-25',
    nowMs,
  })
  check('概念版临期且未领到触发告警', expAlert && expAlert.type, 'vip_expiring')

  // 剩余 > 48 小时不触发
  const farAlert = evaluateAlert({
    account,
    result: { ok: true, tokenInvalid: false, svipEndTime: '2027-01-10 20:00:00', steps: [] },
    finished: false,
    conceptDone: false,
    attemptsToday: 1,
    maxAttempts: 3,
    today: '2026-12-25',
    nowMs,
  })
  check('剩余超过 48 小时不触发临期告警', farAlert, null)
}

console.log('\n3. 发信通道：Cloudflare 原生 Email Sending 优先于 Resend')
{
  const envNone = fakeEnv()
  check('未配置通道时 hasAlertChannel 为假', hasAlertChannel(envNone), false)
  const skipped = await sendAlertEmail(envNone, { subject: 's', text: 't' })
  check('未配置时静默跳过', skipped.skipped, true)

  // Cloudflare [[send_email]] 绑定优先，不发外部 fetch
  let cfSent = null
  let fetchCalled = 0
  const origFetch = globalThis.fetch
  globalThis.fetch = async () => { fetchCalled++; return { ok: true, status: 200 } }
  try {
    const envCf = fakeEnv({
      EMAIL_TO: 'me@example.com',
      EMAIL_FROM: 'alert@example.com',
      RESEND_API_KEY: 're_dummy_key',
      EMAIL: { send: async (msg) => { cfSent = msg } },
    })
    check('配置 EMAIL 绑定时 hasAlertChannel 为真', hasAlertChannel(envCf), true)
    const res = await sendAlertEmail(envCf, { subject: '测试主题', text: '测试正文' })
    check('优先走 Cloudflare 通道', res.channel, 'cloudflare')
    check('发送成功', res.ok, true)
    check('不消耗外部 fetch 配额', fetchCalled, 0)
    check('收件人正确', cfSent.to, 'me@example.com')

    // 仅配置 Resend 时走 Resend，且带超时信号
    let resendInit = null
    globalThis.fetch = async (url, init) => {
      resendInit = { url, init }
      return { ok: true, status: 200 }
    }
    const envResend = fakeEnv({ EMAIL_TO: 'me@example.com', RESEND_API_KEY: 're_dummy_key' })
    const res2 = await sendAlertEmail(envResend, { subject: 'Resend 主题', text: 'Resend 正文' })
    check('无 EMAIL 绑定时走 Resend', res2.channel, 'resend')
    check('Resend 请求携带超时信号', !!(resendInit && resendInit.init && resendInit.init.signal), true)
  } finally {
    globalThis.fetch = origFetch
  }
}

console.log('\n4. 签到流程端到端告警集成（去重 + 恢复重置）')
{
  const sentList = []
  const env = fakeEnv({
    EMAIL_TO: 'me@example.com',
    EMAIL: { send: async (msg) => { sentList.push(msg) } },
  })
  await store.saveSettings(env, { adRounds: 0, adIntervalSeconds: 0, enableAlertEmail: true })
  await store.updateAccounts(env, (list) => {
    list.push(store.newAccountRecord({ userid: '88001122', token: 'expired-tok', name: '测试号', source: 'qr' }))
    return list
  })
  const id = (await store.getAccounts(env))[0].id

  const invalidApi = {
    fetchUserDetail: async () => ({ status: 0, error_code: 20018 }),
    loginByToken: async () => ({ ok: false, error: { message: 'expired' } }),
    reportListenSong: async () => ({ status: 1 }),
    reportAdPlay: async () => ({ status: 0, error_code: 30002 }),
    fetchVipMonthRecord: async () => ({ status: 1, data: { list: [] } }),
    upgradeConceptVip: async () => ({ status: 1 }),
    fetchVipDetail: async () => ({ status: 1, data: { busi_vip: [] } }),
    registerDevice: async () => ({ ok: true, dfid: '-' }),
  }

  await runCheckinForAccount(env, id, { trigger: 'cron', budgetMs: 10000, api: invalidApi })
  check('首次失效发送 1 封告警邮件', sentList.length, 1)

  // 再次执行同一失效账号不应重复发信
  await runCheckinForAccount(env, id, { trigger: 'manual', budgetMs: 10000, api: invalidApi })
  check('持续失效不重复发信', sentList.length, 1)

  // 已处于 token_invalid 告警态时若中间发生一次网络超时，不应重置告警态导致后续重复发信
  const transientTimeoutApi = Object.assign({}, invalidApi, {
    fetchUserDetail: async () => ({ status: 0, msg: '请求超时（10s）', networkError: true }),
  })
  await runCheckinForAccount(env, id, { trigger: 'manual', budgetMs: 10000, api: transientTimeoutApi })
  const afterTimeout = (await store.getAccounts(env))[0]
  check('失效账号遇网络超时不清除 lastAlertType', afterTimeout.lastAlertType, 'token_invalid')
  await runCheckinForAccount(env, id, { trigger: 'manual', budgetMs: 10000, api: invalidApi })
  check('超时后再次确认失效仍不重复发信', sentList.length, 1)

  // 恢复正常后再执行：清空 lastAlertType
  const today = shanghaiNow().date
  const okApi = Object.assign({}, invalidApi, {
    fetchUserDetail: async () => ({ status: 1, data: { nickname: '测试号' } }),
    fetchVipMonthRecord: async () => ({ status: 1, data: { list: [{ day: today, vip_type: 'svip' }] } }),
    fetchVipDetail: async () => ({ status: 1, data: { busi_vip: [{ product_type: 'svip', is_vip: 1, vip_end_time: '2027-02-01 00:00:00' }] } }),
  })
  await runCheckinForAccount(env, id, { trigger: 'manual', budgetMs: 10000, api: okApi })
  const recovered = (await store.getAccounts(env))[0]
  check('恢复成功后重置告警态', recovered.lastAlertType, '')
  check('正常完成不新增邮件', sentList.length, 1)
}

console.log('\n5. kugouRequest 超时保护')
{
  const origFetch = globalThis.fetch
  let receivedSignal = null
  globalThis.fetch = async (url, init) => {
    receivedSignal = init && init.signal
    const err = new Error('The operation was aborted due to timeout')
    err.name = 'TimeoutError'
    throw err
  }
  try {
    const res = await kugouRequest({ url: '/v3/get_my_info', timeoutMs: 2000 })
    check('出站请求挂载了 AbortSignal', !!receivedSignal, true)
    check('超时返回 502 状态', res.status, 502)
    check('超时标记 networkError', res.body && res.body.networkError, true)
    check('超时文案友好可读', res.body && res.body.msg, '请求超时（2s）')

    // HTTP 502 非 JSON 响应也应识别为失败（502）并标记 networkError
    globalThis.fetch = async () => ({
      ok: false,
      status: 502,
      headers: new Headers({ 'Content-Type': 'text/html' }),
      text: async () => '<html>502 Bad Gateway</html>',
    })
    const badGateway = await kugouRequest({ url: '/v3/get_my_info' })
    check('上游 502 HTML 返回 502 状态', badGateway.status, 502)
    check('上游 502 HTML 标记 networkError', badGateway.body && badGateway.body.networkError, true)

    // HTTP 503 JSON 网关报错（无酷狗 error_code/errcode）也应标记 networkError
    globalThis.fetch = async () => ({
      ok: false,
      status: 503,
      headers: new Headers({ 'Content-Type': 'application/json' }),
      text: async () => JSON.stringify({ message: 'Service Unavailable' }),
    })
    const json503 = await kugouRequest({ url: '/v3/get_my_info' })
    check('上游 503 JSON 网关报错标记 networkError', json503.body && json503.body.networkError, true)
    check('上游 503 JSON 保留错误信息', json503.body && json503.body.msg, 'Service Unavailable')
  } finally {
    globalThis.fetch = origFetch
  }
}

console.log('\n6. 请求超时不会误判为 token_invalid 或误发失效告警')
{
  const sentList = []
  const env = fakeEnv({
    EMAIL_TO: 'me@example.com',
    EMAIL: { send: async (msg) => { sentList.push(msg) } },
  })
  await store.saveSettings(env, { adRounds: 0, adIntervalSeconds: 0, enableAlertEmail: true })
  await store.updateAccounts(env, (list) => {
    const rec = store.newAccountRecord({ userid: '88009900', token: 'good-tok', name: '超时号', source: 'qr' })
    rec.svipActive = true
    rec.svipEndTime = '2027-03-01 00:00:00'
    list.push(rec)
    return list
  })
  const id = (await store.getAccounts(env))[0].id

  let refreshCalled = 0
  const timeoutApi = {
    fetchUserDetail: async () => ({ status: 0, msg: '请求超时（10s）', networkError: true }),
    loginByToken: async () => { refreshCalled++; return { ok: false } },
    reportListenSong: async () => ({ status: 1 }),
    reportAdPlay: async () => ({ status: 0, error_code: 30002 }),
    fetchVipMonthRecord: async () => ({ status: 1, data: { list: [] } }),
    upgradeConceptVip: async () => ({ status: 1 }),
    fetchVipDetail: async () => ({ status: 1, data: { busi_vip: [] } }),
    registerDevice: async () => ({ ok: true, dfid: '-' }),
  }

  const res = await runCheckinForAccount(env, id, { trigger: 'cron', budgetMs: 10000, api: timeoutApi })
  const saved = (await store.getAccounts(env))[0]
  check('超时不标记 tokenInvalid', !res.tokenInvalid, true)
  check('超时不浪费 loginByToken 调用', refreshCalled, 0)
  check('超时落库为可重试 failed 而非 token_invalid', saved.lastStatus, 'failed')
  check('超时不写 lastRunDate（允许当天重试）', saved.lastRunDate, '')
  check('超时不误发登录失效告警邮件', sentList.length, 0)
  check('超时保留既有概念版 VIP 有效期', saved.svipEndTime, '2027-03-01 00:00:00')
  check('超时保留既有概念版激活状态', saved.svipActive, true)
}

console.log(`\n${'='.repeat(48)}`)
console.log(`通过 ${passed} 项，失败 ${failed} 项`)
if (failed) process.exitCode = 1
else console.log('异常告警与请求超时行为正确 \u2705')
