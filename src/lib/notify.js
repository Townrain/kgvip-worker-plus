/**
 * 零噪音异常邮件告警
 *
 * 设计原则：
 * - 日常签到成功绝不发信，避免通知麻木；
 * - 仅在三类高优异常且尚未重复提醒时发送：
 *     1. token_invalid：登录失效且自动续期失败（状态转换触发一次，恢复后重置）
 *     2. failed：当天自动重试次数耗尽仍未完成（每天每账号最多一次）
 *     3. vip_expiring：概念版 VIP 剩余不足 48 小时且今日未成功续上（每天每账号最多一次）
 * - 通道优先级：
 *     1. Cloudflare Workers 原生 [[send_email]] 绑定（env.EMAIL，零外部 fetch 子请求消耗）
 *     2. Resend API（复用已有 RESEND_API_KEY + EMAIL_FROM + 面板收码邮箱）
 * - 未配置任何发信通道或未填收码邮箱时静默跳过，不报错、不增加 KV 写入。
 */

import { getEmailTo } from './panel-auth.js'

const ALERT_TIMEOUT_MS = 10000
const EXPIRING_WINDOW_MS = 48 * 3600 * 1000

/** 是否配置了任一可用邮件告警通道 */
export function hasAlertChannel(env) {
  if (!env) return false
  if (env.EMAIL && typeof env.EMAIL.send === 'function') return true
  return !!env.RESEND_API_KEY
}

/** 脱敏展示 UID（如 800000001 -> 800***001） */
export function maskUid(userid) {
  const s = String(userid || '').trim()
  if (!s) return '-'
  if (s.length <= 4) return '***'
  return `${s.slice(0, 3)}***${s.slice(-3)}`
}

/**
 * 解析酷狗 VIP 到期时间（北京时间 UTC+8）为毫秒时间戳。
 * 支持 'YYYY-MM-DD HH:MM:SS' 与 'YYYY-MM-DD'。
 */
export function parseVipExpiryMs(value) {
  const s = String(value || '').trim()
  if (!s) return NaN
  const full = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/)
  if (!full) return Date.parse(s)
  const [, y, mo, d, h = '23', mi = '59', sec = '59'] = full
  return Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${sec}+08:00`)
}

/**
 * 评估本次执行是否需要发送异常告警（纯函数，便于单测）。
 * 返回 null 表示无需发信（正常或已去重）。
 */
export function evaluateAlert({
  account,
  result,
  finished,
  conceptDone,
  attemptsToday,
  maxAttempts,
  today,
  beijingTime,
  nowMs = Date.now(),
}) {
  if (!account || !result) return null
  const name = String(result.nickname || account.name || '未命名账号')
  const uid = maskUid(account.userid)
  const failedSteps = (result.steps || [])
    .filter((s) => s && !s.ok)
    .map((s) => `- ${s.name}：${s.message}`)

  // 1. 登录失效（自动续期自救仍失败）：按状态转换仅发一次，账号恢复成功后再重置
  if (result.tokenInvalid) {
    if (account.lastAlertType === 'token_invalid') return null
    return {
      type: 'token_invalid',
      key: `${today}:token_invalid`,
      subject: `[KGVIP] 登录失效：${name}`,
      text: [
        `账号「${name}」（UID ${uid}）的登录凭据已失效，自动续期未成功。`,
        '',
        `时间（北京时间）：${beijingTime || today}`,
        `摘要：${result.message || 'token 已失效，请重新登录'}`,
        ...(failedSteps.length ? ['', '异常步骤：', ...failedSteps] : []),
        '',
        '请登录控制台重新扫码或验证码登录（覆盖同账号即可）。',
      ].join('\n'),
    }
  }

  // 2. 当日重试次数已耗尽仍失败：当天每账号最多一次
  if (!finished && Number(attemptsToday) >= Number(maxAttempts)) {
    const key = `${today}:failed`
    if (account.lastAlertKey === key) return null
    return {
      type: 'failed',
      key,
      subject: `[KGVIP] 今日签到多次失败：${name}`,
      text: [
        `账号「${name}」（UID ${uid}）今日自动重试已达上限（${attemptsToday}/${maxAttempts} 次），仍未完成领取。`,
        '',
        `时间（北京时间）：${beijingTime || today}`,
        `摘要：${result.message || '执行失败'}`,
        ...(failedSteps.length ? ['', '异常步骤：', ...failedSteps] : []),
        '',
        '可登录控制台查看运行日志或手动触发执行排查。',
      ].join('\n'),
    }
  }

  // 3. 概念版 VIP 即将到期（剩余不足 48 小时）且今天未成功获得概念版
  if (!conceptDone && result.svipEndTime) {
    const expiryMs = parseVipExpiryMs(result.svipEndTime)
    if (Number.isFinite(expiryMs) && expiryMs > nowMs && expiryMs - nowMs <= EXPIRING_WINDOW_MS) {
      const key = `${today}:vip_expiring`
      if (account.lastAlertKey === key) return null
      const hoursLeft = Math.max(1, Math.round((expiryMs - nowMs) / 3600000))
      return {
        type: 'vip_expiring',
        key,
        subject: `[KGVIP] 概念版 VIP 即将到期（约 ${hoursLeft} 小时）：${name}`,
        text: [
          `账号「${name}」（UID ${uid}）的概念版 VIP 将于 ${result.svipEndTime} 到期（剩余约 ${hoursLeft} 小时），且今日尚未成功领取概念版。`,
          '',
          `时间（北京时间）：${beijingTime || today}`,
          `摘要：${result.message || ''}`,
          ...(failedSteps.length ? ['', '异常步骤：', ...failedSteps] : []),
          '',
          '请检查控制台运行日志确认原因。',
        ].join('\n'),
      }
    }
  }

  return null
}

/**
 * 发送异常告警邮件（优先 Cloudflare [[send_email]]，其次 Resend API）。
 * 任何发信失败均被捕获，不影响主签到流程。
 */
export async function sendAlertEmail(env, alert, options = {}) {
  if (!alert || !hasAlertChannel(env)) {
    return { ok: false, skipped: true, reason: 'unconfigured' }
  }
  let to = String(options.to || '').trim()
  if (!to) {
    try {
      to = await getEmailTo(env)
    } catch {
      to = String((env && env.EMAIL_TO) || '').trim()
    }
  }
  if (!to) {
    return { ok: false, skipped: true, reason: 'no_recipient' }
  }

  // 通道 1：Cloudflare Workers 原生 Email Sending（零外部 fetch 子请求）
  if (env.EMAIL && typeof env.EMAIL.send === 'function') {
    const from = env.EMAIL_FROM || 'noreply@localhost'
    try {
      await env.EMAIL.send({
        from,
        to,
        subject: alert.subject,
        text: alert.text,
      })
      return { ok: true, channel: 'cloudflare' }
    } catch (error) {
      console.error(JSON.stringify({
        event: 'alert_email_failed',
        channel: 'cloudflare',
        code: error && error.code ? error.code : undefined,
        error: error && error.message ? error.message : String(error),
      }))
      // 若同时配置了 Resend 则继续降级尝试
      if (!env.RESEND_API_KEY) {
        return { ok: false, channel: 'cloudflare', message: String(error && error.message ? error.message : error) }
      }
    }
  }

  // 通道 2：Resend API（复用已有密钥）
  if (env.RESEND_API_KEY) {
    const from = env.EMAIL_FROM || 'onboarding@resend.dev'
    try {
      const init = {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [to],
          subject: alert.subject,
          text: alert.text,
        }),
      }
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        init.signal = AbortSignal.timeout(ALERT_TIMEOUT_MS)
      }
      const res = await fetch('https://api.resend.com/emails', init)
      if (!res.ok) {
        console.error(JSON.stringify({
          event: 'alert_email_failed',
          channel: 'resend',
          status: res.status,
        }))
        return { ok: false, channel: 'resend', message: `HTTP ${res.status}` }
      }
      return { ok: true, channel: 'resend' }
    } catch (error) {
      console.error(JSON.stringify({
        event: 'alert_email_failed',
        channel: 'resend',
        error: error && error.message ? error.message : String(error),
      }))
      return { ok: false, channel: 'resend', message: String(error && error.message ? error.message : error) }
    }
  }

  return { ok: false, skipped: true, reason: 'unconfigured' }
}
