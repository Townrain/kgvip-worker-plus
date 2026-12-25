/**
 * 签到流程测试（注入假的酷狗接口，不联网）
 *
 * 重点覆盖「执行不再卡在转圈」的修复：
 * - 单次执行受时间预算约束，领不完的广告次数会标记 pendingAds 交给定时任务续跑
 * - 新账号（20028）不记为失败，老账号次数用尽（30002）正常收尾
 * - token 失效不计入失败重试次数
 *
 * 运行：node test/checkin.mjs
 */

import { handleScheduled, performCheckin, runCheckinForAccount, shanghaiNow } from '../src/tasks.js'
import * as store from '../src/store.js'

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 北京时间「今天」，与 tasks.shanghaiNow().date 保持一致 */
const TODAY = shanghaiNow().date

function fakeEnv(secret = 'test-secret') {
  const map = new Map()
  return {
    SECRET_KEY: secret,
    ADMIN_TOKEN: 'admin',
    KG_KV: {
      get: async (key) => (map.has(key) ? map.get(key) : null),
      put: async (key, value) => { map.set(key, value) },
      delete: async (key) => { map.delete(key) },
    },
  }
}

const SETTINGS = {
  defaultSignTime: '01:15',
  adRounds: 8,
  adIntervalSeconds: 0,
  autoRefreshToken: false,
  catchUp: false,
  enableDeviceRegister: false,
}

const ACCOUNT = {
  id: 'acc_1',
  name: '测试账号',
  userid: '1000',
  token: 'token-abc',
  enabled: true,
  signTime: '01:15',
  adTier: 'unknown',
}

/** 构造可控的假接口 */
function fakeApi(overrides = {}) {
  const calls = { ad: 0, listen: 0, detail: 0, vip: 0, upgrade: 0, record: 0, refresh: 0 }
  return {
    calls,
    async loginByToken() {
      calls.refresh++
      if (overrides.refresh) return overrides.refresh(calls.refresh)
      return { ok: false, error: { message: 'token 已过期' } }
    },
    async upgradeConceptVip() {
      calls.upgrade++
      if (overrides.upgrade) return overrides.upgrade(calls.upgrade)
      return { status: 1 }
    },
    async fetchVipMonthRecord() {
      calls.record++
      if (overrides.record) return overrides.record()
      // 默认：今天已经领到概念版（与线上真实表现一致）
      return { status: 1, data: { list: [{ day: TODAY, receive_vip: 1, recharge_num: 1, vip_type: 'svip' }] } }
    },
    async fetchUserDetail() {
      calls.detail++
      if (overrides.detailDelayMs) await sleep(overrides.detailDelayMs)
      if (overrides.detail) return overrides.detail()
      return { status: 1, data: { nickname: '测试昵称' } }
    },
    async reportListenSong() {
      calls.listen++
      return { status: 1 }
    },
    async reportAdPlay() {
      calls.ad++
      if (overrides.ad) return overrides.ad(calls.ad)
      return { status: 0, error_code: 30002 }
    },
    async fetchVipDetail() {
      calls.vip++
      return {
        status: 1,
        data: {
          busi_vip: [
            { product_type: 'svip', is_vip: 1, vip_end_time: '2026-10-01 00:00:00' },
            { product_type: 'tvip', is_vip: 1, vip_end_time: '2026-10-01 00:00:00' },
          ],
        },
      }
    },
    async registerDevice() {
      return { ok: true, dfid: 'dfid-1' }
    },
  }
}

// ============ 1. 时间预算与续跑标记 ============

console.log('1. 单次执行时间预算')
{
  // 登录校验耗时 30ms，预算只有 10ms —— 进入广告循环时已超时，一次都不领
  const env = fakeEnv()
  const api = fakeApi({ detailDelayMs: 30, ad: () => ({ status: 1 }) })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 10, api })
  check('预算耗尽时不领广告', result.adSuccess, 0)
  check('标记待续跑', result.adPending, true)
  check('调用广告接口 0 次', api.calls.ad, 0)
  check('提示剩余次数将自动继续', result.message.includes('待续跑'), true)
}
{
  // 间隔 1 秒、预算 1.5 秒：可以领 2 次，之后因为等待时间不够而待续跑（时序有 0.5 秒余量）
  const env = fakeEnv()
  const settings = Object.assign({}, SETTINGS, { adIntervalSeconds: 1 })
  const api = fakeApi({ ad: () => ({ status: 1 }) })
  const result = await performCheckin(env, ACCOUNT, settings, { budgetMs: 1500, api })
  check('已领取次数', result.adSuccess, 2)
  check('标记待续跑', result.adPending, true)
  check('老账号判定', result.adTier, 'old')
  check('未领满 8 次', api.calls.ad < 8, true)
}
{
  // 预算充足且 8 次全部成功：正常收尾
  const env = fakeEnv()
  const api = fakeApi({ ad: () => ({ status: 1 }) })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('领满 8 次', result.adSuccess, 8)
  check('不标记待续跑', result.adPending, false)
  check('摘要显示 8 次', result.message.includes('广告 8 次'), true)
}
{
  // 第 5 次返回「次数已用尽」：正常结束
  const env = fakeEnv()
  const api = fakeApi({ ad: (n) => (n >= 5 ? { status: 0, error_code: 30002 } : { status: 1 }) })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('用尽前领取次数', result.adSuccess, 4)
  check('不标记待续跑', result.adPending, false)
  check('摘要显示今日已用尽', result.message.includes('今日已用尽'), true)
}

// ============ 2. 新老账号判定 ============

console.log('\n2. 新老账号判定')
{
  const env = fakeEnv()
  const api = fakeApi({ ad: () => ({ status: 0, error_code: 20028 }) })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('判定为新账号', result.adTier, 'new')
  check('新账号不算失败', result.ok, true)
  check('新账号无待续跑', result.adPending, false)
  check('摘要说明不适用', result.message.includes('广告不适用'), true)
  check('只调用一次广告接口', api.calls.ad, 1)
  check('无异常步骤', result.steps.filter((s) => !s.ok).length, 0)
}
{
  // 老账号：即使本次没领到，只要返回「次数已用尽」也判定为老账号
  const env = fakeEnv()
  const api = fakeApi({ ad: () => ({ status: 0, error_code: 30002 }) })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('判定为老账号', result.adTier, 'old')
}

// ============ 3. token 失效 ============

console.log('\n3. token 失效')
{
  const env = fakeEnv()
  const api = fakeApi({ detail: () => ({ status: 0, error_code: 20018 }) })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('标记 tokenInvalid', result.tokenInvalid, true)
  check('不继续听歌', api.calls.listen, 0)
  check('提示重新登录', result.message, 'token 已失效，请重新登录')
}

// ============ 4. 落库行为（执行不再卡住） ============

console.log('\n4. 落库与续跑状态')
{
  const env = fakeEnv()
  await store.saveSettings(env, { adRounds: 8, adIntervalSeconds: 30, catchUp: false })
  await store.updateAccounts(env, (list) => {
    list.push(store.newAccountRecord({ userid: '1000', token: 't', source: 'qr' }))
    return list
  })
  const id = (await store.getAccounts(env))[0].id
  const api = fakeApi({ ad: () => ({ status: 1 }) })

  const result = await runCheckinForAccount(env, id, { trigger: 'manual', budgetMs: 1000, api })
  check('返回待续跑', result.adPending, true)

  const account = (await store.getAccounts(env))[0]
  check('状态不是 running', account.lastStatus, 'success')
  check('已标记 pendingAds', account.pendingAds, true)
  check('未写 lastRunDate（等待续跑）', account.lastRunDate, '')
  check('失败次数未累加', account.attemptsToday || 0, 0)

  const view = store.publicAccount(account)
  check('对外暴露 pendingAds', view.pendingAds, true)
  check('对外状态正常', view.lastStatus, 'success')
}
{
  // 全部领完：写 lastRunDate，清除 pendingAds
  const env = fakeEnv()
  await store.saveSettings(env, { adRounds: 8, adIntervalSeconds: 0 })
  await store.updateAccounts(env, (list) => {
    list.push(store.newAccountRecord({ userid: '2000', token: 't', source: 'qr' }))
    return list
  })
  const id = (await store.getAccounts(env))[0].id
  const api = fakeApi({ ad: () => ({ status: 1 }) })

  await runCheckinForAccount(env, id, { trigger: 'manual', budgetMs: 60000, api })
  const account = (await store.getAccounts(env))[0]
  check('已写 lastRunDate', account.lastRunDate, shanghaiNow().date)
  check('已清除 pendingAds', account.pendingAds, false)
  check('状态为成功', account.lastStatus, 'success')
}
{
  // 失败应累计失败次数，用于限制补签重试
  const env = fakeEnv()
  await store.saveSettings(env, { adRounds: 8, adIntervalSeconds: 0 })
  await store.updateAccounts(env, (list) => {
    list.push(store.newAccountRecord({ userid: '4000', token: 't', source: 'qr' }))
    return list
  })
  const id = (await store.getAccounts(env))[0].id
  const api = fakeApi({ detail: () => { throw new Error('network down') } })

  await runCheckinForAccount(env, id, { trigger: 'cron', budgetMs: 5000, api })
  const account = (await store.getAccounts(env))[0]
  check('状态为失败', account.lastStatus, 'failed')
  check('累计失败次数', account.attemptsToday, 1)
  check('未写 lastRunDate（允许重试）', account.lastRunDate, '')
}

// ============ 5. 定时任务自动续跑 ============

console.log('\n5. 定时任务续跑')
{
  const env = fakeEnv()
  await store.saveSettings(env, { adRounds: 8, adIntervalSeconds: 0, catchUp: false })
  await store.updateAccounts(env, (list) => {
    // 签到时间设在凌晨，正常情况下不会被当前时间窗口匹配
    list.push(store.newAccountRecord({ userid: '3000', token: 't', source: 'qr', signTime: '00:01' }))
    return list
  })
  await store.updateAccounts(env, (list) => {
    list[0].pendingAds = true
    return list
  })

  const api = fakeApi({ ad: () => ({ status: 1 }) })
  const scheduled = await handleScheduled(env, { api })
  check('定时任务匹配到待续跑账号', scheduled.matched, 1)

  const account = (await store.getAccounts(env))[0]
  check('续跑完成并清除标记', account.pendingAds, false)
  check('续跑后写入 lastRunDate', account.lastRunDate, shanghaiNow().date)
  check('续跑领取 8 次', account.lastSteps.filter((s) => s.name.startsWith('广告领取') && s.ok).length >= 8, true)
}

// ============ 6. 卡住的 running 状态会被自动纠正 ============

console.log('\n6. 中断状态自愈')
{
  const stale = store.publicAccount({
    id: 'x', name: 'x', userid: '1', signTime: '01:15',
    lastStatus: 'running',
    lastRunAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
  })
  check('超时的 running 显示为失败', stale.lastStatus, 'failed')
  check('给出中断提示', stale.lastMessage.includes('被中断'), true)

  const fresh = store.publicAccount({
    id: 'x', name: 'x', userid: '1', signTime: '01:15',
    lastStatus: 'running',
    lastRunAt: new Date().toISOString(),
  })
  check('正常执行中保持 running', fresh.lastStatus, 'running')
}

// ============ 7. 并发锁竞争（30002 GET LOCK FAIL） ============

console.log('\n7. 并发锁竞争处理')
{
  // 听歌首次返回锁错误、重试后成功
  const env = fakeEnv()
  let listenCalls = 0
  const api = fakeApi()
  api.reportListenSong = async () => {
    listenCalls++
    if (listenCalls === 1) return { status: 0, error_code: 30002, error_msg: 'GET LOCK FIAL' }
    return { status: 1 }
  }
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('听歌重试后成功', result.listenState, 'claimed')
  check('听歌调用 2 次', listenCalls, 2)
  check('步骤记录重试', result.steps.find((s) => s.name === '听歌领取').message, '重试后领取成功')
  check('不算待重试', result.pendingClaim, false)
}
{
  // 听歌持续锁冲突：本次算未完成，交给定时任务重试
  const env = fakeEnv()
  let listenCalls = 0
  const api = fakeApi()
  api.reportListenSong = async () => {
    listenCalls++
    return { status: 0, error_code: 30002, error_msg: 'GET LOCK FIAL' }
  }
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('听歌最终失败', result.listenState, 'failed')
  check('听歌调用 2 次后放弃', listenCalls, 2)
  check('标记待重试', result.pendingClaim, true)
  check('原文错误码保留', result.steps.find((s) => s.name === '听歌领取').message.includes('GET LOCK FIAL'), true)
}
{
  // 广告接口的 30002：带 LOCK 文案是并发锁 → 续跑；不带 LOCK 才是次数用尽
  const envLock = fakeEnv()
  const lockApi = fakeApi({ ad: () => ({ status: 0, error_code: 30002, error_msg: 'GET LOCK FIAL' }) })
  const lockResult = await performCheckin(envLock, ACCOUNT, SETTINGS, { budgetMs: 60000, api: lockApi })
  check('广告锁冲突标记续跑', lockResult.adPending, true)
  check('广告锁冲突不判为用尽', lockResult.message.includes('今日已用尽'), false)

  const envUsed = fakeEnv()
  const usedApi = fakeApi({ ad: () => ({ status: 0, error_code: 30002, error_msg: '今日次数已用尽' }) })
  const usedResult = await performCheckin(envUsed, ACCOUNT, SETTINGS, { budgetMs: 60000, api: usedApi })
  check('无 LOCK 文案判为用尽', usedResult.message.includes('今日已用尽'), true)
  check('不标记续跑', usedResult.adPending, false)
}

// ============ 8. 同账号并发保护 ============

console.log('\n8. 同账号并发保护')
{
  // 落库状态为 running 且很新 → 直接跳过，避免触发酷狗锁竞争
  const env = fakeEnv()
  await store.saveSettings(env, { adRounds: 8, adIntervalSeconds: 0 })
  await store.updateAccounts(env, (list) => {
    list.push(store.newAccountRecord({ userid: '5000', token: 't', source: 'qr' }))
    return list
  })
  const id = (await store.getAccounts(env))[0].id
  await store.updateAccounts(env, (list) => {
    list[0].lastStatus = 'running'
    list[0].lastRunAt = new Date().toISOString()
    return list
  })

  const api = fakeApi()
  const result = await runCheckinForAccount(env, id, { trigger: 'manual', budgetMs: 5000, api })
  check('跳过重复执行', result.skipped, true)
  check('提示正在执行中', result.message.includes('正在执行中'), true)
  check('未调用任何接口', api.calls.detail, 0)
}

// ============ 9. KV 写操作次数受控（免费额度：每天 1000 次写） ============

console.log('\n9. KV 写操作次数受控')
{
  const env = fakeEnv()
  await store.saveSettings(env, { adRounds: 8, adIntervalSeconds: 0, catchUp: false })
  await store.updateAccounts(env, (list) => {
    list.push(store.newAccountRecord({ userid: '6000', token: 't', source: 'qr' }))
    return list
  })
  const id = (await store.getAccounts(env))[0].id

  // 先让设备指纹落库，这样统计到的写操作只来自签到流程本身
  await store.getDevice(env)

  // 统计后续所有 KV 写操作
  const puts = []
  const rawPut = env.KG_KV.put
  env.KG_KV.put = async (key, value) => { puts.push(key); return rawPut(key, value) }

  // 一次跑满 8 次广告（10+ 个步骤），旧实现会按步骤写十多次 KV
  const api = fakeApi({ ad: (n) => (n >= 8 ? { status: 0, error_code: 30002 } : { status: 1 }) })
  await runCheckinForAccount(env, id, { trigger: 'manual', budgetMs: 60000, api })

  const accountPuts = puts.filter((k) => k === 'kg:accounts').length
  const logPuts = puts.filter((k) => k === 'kg:logs').length
  const devicePuts = puts.filter((k) => k === 'kg:device').length

  const account = (await store.getAccounts(env))[0]
  check('步骤数 10+', account.lastSteps.filter((s) => s.name.startsWith('广告领取')).length >= 8, true)
  check('账号写入 ≤3 次（running + 进度 + 结果）', accountPuts <= 3, true)
  check('日志写入 1 次', logPuts, 1)
  check('设备指纹不再重复写', devicePuts, 0)
  check('单次执行总写入 ≤4 次', puts.length <= 4, true)
  check('最终步骤仍完整落库', account.lastSteps.length >= 10, true)
  check('进度已清空', account.progress, null)
}

// ============ 10. 周日 token 刷新只跑一次 ============

console.log('\n10. 周日 token 刷新去重')
{
  const env = fakeEnv()
  // 账号全部停用：refreshTokens 内部会跳过，不会真的调用酷狗接口
  await store.updateAccounts(env, (list) => {
    list.push(Object.assign(store.newAccountRecord({ userid: '7000', token: 't', source: 'qr' }), { enabled: false }))
    return list
  })
  await store.saveSettings(env, { autoRefreshToken: true, adRounds: 8, adIntervalSeconds: 0, catchUp: false })

  const puts = []
  const rawPut = env.KG_KV.put
  env.KG_KV.put = async (key, value) => { puts.push(key); return rawPut(key, value) }

  const sunday = { date: '2026-09-27', time: '03:00', minutes: 180, weekday: 0 }
  await handleScheduled(env, { now: sunday })
  check('周日写入刷新日期', (await store.getSettings(env)).lastRefreshDate, '2026-09-27')

  const afterFirst = puts.length
  await handleScheduled(env, { now: sunday })
  check('同一周日不重复刷新', (await store.getSettings(env)).lastRefreshDate, '2026-09-27')
  check('第二次没有新增写操作', puts.length, afterFirst)

  // 下个周日应重新刷新
  const nextSunday = { date: '2026-10-04', time: '03:00', minutes: 180, weekday: 0 }
  await handleScheduled(env, { now: nextSunday })
  check('下个周日重新刷新', (await store.getSettings(env)).lastRefreshDate, '2026-10-04')
}

// ============ 11. 概念版 VIP 判定以官方月记录为准 ============

console.log('\n11. 概念版 VIP 判定（以官方月记录 vip_type 为准）')
{
  // 场景 1：今天记录里已是 svip —— 不该再调升级接口，也不该报失败
  const env = fakeEnv()
  const api = fakeApi({
    record: () => ({ status: 1, data: { list: [{ day: TODAY, receive_vip: 1, recharge_num: 1, vip_type: 'svip' }] } }),
    upgrade: () => ({ status: 0, error_code: 297000, error_msg: '无法升级奖励' }),
  })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('今日 svip 判定为已获得概念版', result.conceptState, 'already')
  check('今日 svip 不调用升级接口', api.calls.upgrade, 0)
  check('今日 svip 文案说明已获得', result.conceptDetail, '今日已获得概念版 VIP')
  check('今日 svip 无异常步骤', result.steps.filter((s) => !s.ok).length, 0)
}
{
  // 场景 2：今天只有 tvip —— 应该尝试升级，成功则 upgraded
  const env = fakeEnv()
  const api = fakeApi({
    record: () => ({ status: 1, data: { list: [{ day: TODAY, receive_vip: 1, recharge_num: 1, vip_type: 'tvip' }] } }),
    upgrade: () => ({ status: 1 }),
  })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('今日 tvip 会调用升级接口', api.calls.upgrade, 1)
  check('升级成功标记 upgraded', result.conceptState, 'upgraded')
}
{
  // 场景 3：今天只有 tvip，升级回 297000 —— 幂等，不算失败
  const env = fakeEnv()
  const api = fakeApi({
    record: () => ({ status: 1, data: { list: [{ day: TODAY, receive_vip: 1, recharge_num: 1, vip_type: 'tvip' }] } }),
    upgrade: () => ({ status: 0, error_code: 297000, error_msg: '无法升级奖励' }),
  })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('297000 视为今日已升级', result.conceptState, 'already')
  check('297000 无异常步骤', result.steps.filter((s) => !s.ok).length, 0)
}
{
  // 场景 4：今天只有 tvip，升级回 297002 —— 同样幂等
  const env = fakeEnv()
  const api = fakeApi({
    record: () => ({ status: 1, data: { list: [{ day: TODAY, receive_vip: 1, recharge_num: 1, vip_type: 'tvip' }] } }),
    upgrade: () => ({ status: 0, error_code: 297002, error_msg: '已经领取过升级vip奖励' }),
  })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('297002 视为今日已升级', result.conceptState, 'already')
}
{
  // 场景 5：月记录接口挂了（模拟旧的 lite 签名 51002）—— 退回错误码判断
  const env = fakeEnv()
  const api = fakeApi({
    record: () => ({ status: 0, error_code: 51002 }),
    upgrade: () => ({ status: 0, error_code: 297000, error_msg: '无法升级奖励' }),
  })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('记录不可用时仍会尝试升级', api.calls.upgrade, 1)
  check('记录不可用时 297000 也算幂等', result.conceptState, 'already')
}
{
  // 场景 6：今天还没有任何领取记录 —— 不该调升级接口
  const env = fakeEnv()
  const api = fakeApi({
    record: () => ({ status: 1, data: { list: [] } }),
    listen: () => ({ status: 0, error_code: 130012 }),
  })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('记录为空时文案说明', result.conceptDetail, '跳过（今日领取记录为空）')
}
{
  // 场景 7：只有 listen 成功、记录为空 —— 说明领取没落账
  const env = fakeEnv()
  const api = fakeApi({ record: () => ({ status: 1, data: { list: [] } }) })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('领取有回执但记录为空时说明', result.conceptDetail, '跳过（今日领取记录为空）')
  check('概念版未达成标记失败态', result.conceptState, 'failed')
}
{
  // 场景 8：月记录查找要按「北京时间今天」而不是本地时区
  const env = fakeEnv()
  const api = fakeApi({
    record: () => ({ status: 1, data: { list: [
      { day: '2026-01-01', vip_type: 'tvip' },
      { day: TODAY, vip_type: 'svip' },
    ] } }),
  })
  const result = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('能在多条记录中定位到今天的行', result.conceptState, 'already')
  check('不误取其它日期的 tvip 行', api.calls.upgrade, 0)
}

// ============ 12. Token 失效单次自动续期自救 ============

console.log('\n12. Token 失效单次自动续期自救')
{
  const env = fakeEnv()
  await store.saveSettings(env, { adRounds: 0, adIntervalSeconds: 0, enableAlertEmail: false })
  await store.updateAccounts(env, (list) => {
    list.push(store.newAccountRecord({ userid: '8100', token: 'old-token', source: 'qr' }))
    return list
  })
  const id = (await store.getAccounts(env))[0].id
  let detailCount = 0
  const api = fakeApi({
    detail: () => {
      detailCount++
      if (detailCount === 1) return { status: 0, error_code: 20018 }
      return { status: 1, data: { nickname: '续期恢复用户' } }
    },
    refresh: () => ({
      ok: true,
      account: { token: 'fresh-token-xyz', t1: 'new-t1', vipType: 6, vipToken: 'vt' },
    }),
  })
  const res = await runCheckinForAccount(env, id, { trigger: 'cron', budgetMs: 60000, api })
  check('续期成功后签到完成', res.ok, true)
  check('不再标记 tokenInvalid', !res.tokenInvalid, true)
  check('仅调用一次 loginByToken', api.calls.refresh, 1)
  check('步骤记录自动续期', res.steps.some((s) => s.name === '自动续期' && s.ok), true)
  const saved = (await store.getAccounts(env))[0]
  check('新 token 已持久化落库', saved.token, 'fresh-token-xyz')
  check('状态更新为 success', saved.lastStatus, 'success')
}
{
  // 续期也失败时只试一次并如实标为 token_invalid
  const env = fakeEnv()
  const api = fakeApi({
    detail: () => ({ status: 0, error_code: 20018 }),
    refresh: () => ({ ok: false, error: { message: '已彻底失效' } }),
  })
  const res = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('续期失败后仍标记 tokenInvalid', res.tokenInvalid, true)
  check('续期仅尝试一次不循环', api.calls.refresh, 1)
  check('不继续调用听歌接口', api.calls.listen, 0)
}
{
  // 续期成功但二次 fetchUserDetail 超时：必须保存新 token 且不误判 tokenInvalid
  const env = fakeEnv()
  await store.saveSettings(env, { adRounds: 0, adIntervalSeconds: 0, enableAlertEmail: false })
  await store.updateAccounts(env, (list) => {
    list.push(store.newAccountRecord({ userid: '8101', token: 'old-token', source: 'qr' }))
    return list
  })
  const id = (await store.getAccounts(env))[0].id
  let detailCount = 0
  const api = fakeApi({
    detail: () => {
      detailCount++
      if (detailCount === 1) return { status: 0, error_code: 20018 }
      return { status: 0, msg: '请求超时（10s）', networkError: true }
    },
    refresh: () => ({
      ok: true,
      account: { token: 'fresh-saved-despite-timeout', t1: 't1-new', vipType: 6, vipToken: 'vt' },
    }),
  })
  const res = await runCheckinForAccount(env, id, { trigger: 'cron', budgetMs: 60000, api })
  const saved = (await store.getAccounts(env))[0]
  check('续期后二次校验超时不判 tokenInvalid', !res.tokenInvalid, true)
  check('续期后二次校验超时仍落库新 token', saved.token, 'fresh-saved-despite-timeout')
  check('续期后二次校验超时允许继续重试', saved.lastRunDate, '')
}
{
  // 登录失效后若自动续期本身网络超时，应按可重试处理而非立即判死
  const env = fakeEnv()
  const api = fakeApi({
    detail: () => ({ status: 0, error_code: 20018 }),
    refresh: () => ({ ok: false, error: { code: 0, message: '请求超时（10s）', raw: { status: 0, msg: '请求超时（10s）', networkError: true } } }),
  })
  const res = await performCheckin(env, ACCOUNT, SETTINGS, { budgetMs: 60000, api })
  check('续期网络超时不误判 tokenInvalid', !res.tokenInvalid, true)
  check('续期网络超时返回失败等待重试', res.ok, false)
}

// ============ 13. Cron 单轮账号数上限与无损延后 ============

console.log('\n13. Cron 单轮派发上限与延后队列')
{
  const env = fakeEnv()
  await store.saveSettings(env, {
    adRounds: 0,
    adIntervalSeconds: 0,
    timeDriftMinutes: 0,
    catchUp: false,
    autoRefreshToken: false,
    enableAlertEmail: false,
  })
  await store.updateAccounts(env, (list) => {
    for (let i = 1; i <= 5; i++) {
      list.push(store.newAccountRecord({ userid: String(9000 + i), token: 'tok-' + i, name: '号' + i, signTime: '01:15', source: 'qr' }))
    }
    return list
  })

  const api = fakeApi()
  // 第 1 轮（01:15）：5 个账号全部到点，但受单轮 3 账号上限约束，先跑 3 个、延后 2 个
  const tick1 = await handleScheduled(env, {
    now: { date: TODAY, time: '01:15', minutes: 75, weekday: 5 },
    api,
  })
  check('第 1 轮匹配 5 个账号', tick1.matched, 5)
  check('第 1 轮派发 3 个账号', tick1.dispatched, 3)
  check('第 1 轮延后 2 个账号', tick1.deferred, 2)

  // 第 2 轮（01:20）：已离开 01:15 的 ±5 窗口（diff=5）且 catchUp=false，延后的 2 个账号仍被无损接力
  const tick2 = await handleScheduled(env, {
    now: { date: TODAY, time: '01:20', minutes: 80, weekday: 5 },
    api,
  })
  check('第 2 轮无损接力延后的 2 个账号', tick2.matched, 2)
  check('第 2 轮派发 2 个账号', tick2.dispatched, 2)
  check('第 2 轮无剩余延后', tick2.deferred, 0)

  const after = await store.getAccounts(env)
  check('5 个账号全部在当天完成', after.every((a) => a.lastRunDate === TODAY), true)
  check('延后标记全部清空', after.every((a) => !a.deferredDate), true)
}
{
  // 周日有签到派发时不叠加周日刷新，推迟到空闲轮次再刷新（防撞 50 子请求上限）
  const env = fakeEnv()
  await store.saveSettings(env, {
    adRounds: 0,
    adIntervalSeconds: 0,
    timeDriftMinutes: 0,
    catchUp: false,
    autoRefreshToken: true,
    enableAlertEmail: false,
  })
  await store.updateAccounts(env, (list) => {
    list.push(store.newAccountRecord({ userid: '9101', token: 'tok-sun', name: '周日号', signTime: '00:00', source: 'qr' }))
    return list
  })
  const api = fakeApi()
  const sundayBusy = { date: TODAY, time: '00:00', minutes: 0, weekday: 0 }
  const r1 = await handleScheduled(env, { now: sundayBusy, api })
  check('周日有签到任务时正常派发签到', r1.dispatched, 1)
  check('周日忙碌轮次暂不执行 token 批量刷新', (await store.getSettings(env)).lastRefreshDate, '')

  // 停用账号后进入空闲轮次（避免真实外网 fetch）：应触发周日刷新并写 lastRefreshDate
  await store.updateAccounts(env, (list) => { list[0].enabled = false; return list })
  await handleScheduled(env, { now: { date: TODAY, time: '00:05', minutes: 5, weekday: 0 }, api })
  check('周日空闲轮次执行 token 刷新并记录日期', (await store.getSettings(env)).lastRefreshDate, TODAY)
}

console.log(`\n${'='.repeat(48)}`)
console.log(`通过 ${passed} 项，失败 ${failed} 项`)
if (failed) process.exitCode = 1
else console.log('签到流程与续跑逻辑正确 \u2705')
