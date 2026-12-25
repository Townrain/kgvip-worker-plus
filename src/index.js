/**
 * Cloudflare Worker 入口
 *
 * - fetch    : 图形化控制台页面 + REST 接口
 * - scheduled: 每 5 分钟轮询，到点自动签到
 */

import { checkQrCode, createQrCode, loginByVerifyCode, loginByToken, sendSmsCode } from './api/auth.js'
import { fetchUserDetail } from './api/checkin.js'
import { hasAlertChannel } from './lib/notify.js'
import {
  bumpFailure,
  clearFailures,
  createSession,
  createTotpSecret,
  deleteSession,
  disableTotp,
  enableTotp,
  generateRecoveryCodes,
  getEmailTo,
  getRecoveryRemaining,
  hasCredential,
  hasEmailChannel,
  isLockedOut,
  isTotpEnabled,
  isValidSession,
  sendEmailOtp,
  setEmailTo,
  setPassword,
  timingSafeEqual,
  verifyEmailOtp,
  verifyPassword,
  verifyRecoveryCode,
  verifyTotp,
} from './lib/panel-auth.js'
import * as store from './store.js'
import { effectiveSignMinutes, formatMinutes, handleScheduled, refreshTokens, runAllAccounts, runCheckinForAccount, shanghaiNow } from './tasks.js'
import { renderNotFound, renderPage, ROBOTS_TXT } from './web/ui.js'

const VERSION = '0.4.1'


// ============ 可选的隐蔽入口（防公网爆破）============
// 只有携带正确前缀路径的请求才被处理，其余一律 404。
// 这样即使域名被扫到，攻击者也看不到登录页与任何 API。
//
// 用法：给 Worker 配置一个 secret 变量 ACCESS_PREFIX（随便一串足够随机的字符），
// 之后只能通过 https://<你的域名>/<ACCESS_PREFIX> 访问面板。
// 不配置时该防护自动关闭，行为与上游一致（根路径直接进入登录页）。
const ACCESS_COOKIE = 'kg_access'

function getAccessPrefix(env) {
  const v = env && env.ACCESS_PREFIX
  return typeof v === 'string' && v ? v : ''
}

function hasAccessCookie(request, prefix) {
  const raw = request.headers.get('Cookie') || ''
  const expected = encodeURIComponent(prefix)
  return raw.split(';').some((part) => {
    const i = part.indexOf('=')
    if (i <= 0) return false
    return part.slice(0, i).trim() === ACCESS_COOKIE && timingSafeEqual(part.slice(i + 1).trim(), expected)
  })
}

function rewritePathname(request, newPath) {
  const u = new URL(request.url)
  u.pathname = newPath
  return new Request(u.toString(), request)
}

async function handleFetchCore(request, env, ctx, url) {
  try {
    if (url.pathname.startsWith('/api/')) return withSecurityHeaders(await handleApi(request, env, ctx, url))
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return withSecurityHeaders(new Response(renderPage(), {
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      }))
    }
    if (url.pathname === '/favicon.ico') {
      return withSecurityHeaders(new Response(null, { status: 204, headers: { 'Cache-Control': 'public, max-age=86400' } }))
    }
    if (url.pathname === '/robots.txt') {
      return withSecurityHeaders(new Response(ROBOTS_TXT, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400' },
      }))
    }
    // 其余路径统一返回自定义 404 页面
    return withSecurityHeaders(new Response(renderNotFound(), {
      status: 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    }))
  } catch (error) {
    console.error('worker error:', error && error.stack ? error.stack : error)
    return withSecurityHeaders(json({ ok: false, message: String((error && error.message) || error) }, 500))
  }
}

export default {
  async fetch(request, env, ctx) {
    const prefix = getAccessPrefix(env)

    // 没配置 ACCESS_PREFIX → 不启用隐蔽入口，行为与上游一致。
    // 这样别人 clone 下来直接 deploy 就能用，不会被一个空前缀锁在门外。
    if (!prefix) {
      return handleFetchCore(request, env, ctx, new URL(request.url))
    }

    const prefixPath = '/' + prefix
    const rawPath = new URL(request.url).pathname

    // 判断是否带前缀（常数时间比较，避免长度/逐字符时序侧信道）
    let innerPath = null
    const candidate = rawPath.slice(0, prefixPath.length)
    const nextChar = rawPath.charAt(prefixPath.length)
    if (timingSafeEqual(candidate, prefixPath) && (nextChar === '' || nextChar === '/')) {
      innerPath = nextChar === '/' ? rawPath.slice(prefixPath.length) : '/'
    }

    const cookieOk = hasAccessCookie(request, prefix)

    // 未带前缀、也没有 cookie → 直接 404，不暴露任何信息
    if (innerPath === null && !cookieOk) {
      return withSecurityHeaders(new Response(renderNotFound(), {
        status: 404,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      }))
    }

    // 带前缀访问页面：处理并种下 cookie，让页面里的相对 /api 请求继续可用
    if (innerPath !== null) {
      const innerReq = rewritePathname(request, innerPath)
      const res = await handleFetchCore(innerReq, env, ctx, new URL(innerReq.url))
      if (innerPath === '/' || innerPath === '/index.html') {
        const headers = new Headers(res.headers)
        headers.append('Set-Cookie', ACCESS_COOKIE + '=' + encodeURIComponent(prefix) + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000')
        return new Response(res.body, { status: res.status, headers })
      }
      return res
    }

    // 已有 cookie：按原路径处理
    return handleFetchCore(request, env, ctx, new URL(request.url))
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      handleScheduled(env).catch((error) => {
        console.error('scheduled task failed:', error && error.stack ? error.stack : error)
      }),
    )
  },
}

// ============ 工具 ============

/**
 * 统一安全响应头
 * - X-Frame-Options / frame-ancestors：防点击劫持（别人的页面无法内嵌你的后台）
 * - CSP：只允许同源请求与内联样式脚本，禁止外链脚本、表单提交、base 改写
 * - Referrer-Policy：跳转时不外泄地址与令牌
 */
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
}

/** 给任意响应套上安全头 */
function withSecurityHeaders(response) {
  const headers = new Headers(response.headers)
  for (const key of Object.keys(SECURITY_HEADERS)) headers.set(key, SECURITY_HEADERS[key])
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

/**
 * 从请求头里取出调用方提供的凭据。
 * 只接受 Authorization 与 X-Admin-Token：不再支持 ?token= ，
 * 因为查询串会进入 Cloudflare 访问日志与浏览器 Referer，属于凭据泄露面。
 */
function providedToken(request) {
  const header = request.headers.get('Authorization') || ''
  const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
  return bearer || request.headers.get('X-Admin-Token') || ''
}

/** 客户端 IP（Cloudflare 注入，取不到时退回 unknown） */
function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || 'unknown'
}

/**
 * 鉴权：优先校验 48 位会话令牌（轻量 KV 查询，避免日常请求触发 PBKDF2 击穿 Free 10ms CPU 限制），
 * 未命中时再回退校验管理口令（ADMIN_PASSWORD / 兼容旧 ADMIN_TOKEN）。
 */
async function isAuthenticated(request, env) {
  if (!hasCredential(env)) return false
  const provided = providedToken(request)
  if (!provided) return false
  if (/^[0-9a-f]{48}$/.test(provided) && (await isValidSession(env, provided))) return true
  return verifyPassword(env, provided)
}

async function readBody(request) {
  try {
    const data = await request.json()
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

// ============ 路由 ============

async function handleApi(request, env, ctx, url) {
  const path = url.pathname.length > 4 ? url.pathname.replace(/\/+$/, '') : url.pathname
  const method = request.method.toUpperCase()

  // ---- 公开接口 ----
  if (path === '/api/status' && method === 'GET') {
    const kvConfigured = !!(env.KG_KV || env.KG_ACCOUNTS_KV)
    let authenticated = false
    let accountCount = 0
    let totpConfigured = false
    let mailbox = env.EMAIL_TO || ''
    let recoveryRemaining = 0

    if (kvConfigured) {
      const token = providedToken(request)
      const statusIp = clientIp(request)
      if (token && !(await isLockedOut(env, statusIp))) {
        authenticated = await isAuthenticated(request, env)
        if (!authenticated) await bumpFailure(env, statusIp)
      }
      if (authenticated) {
        try {
          accountCount = (await store.getAccounts(env)).length
        } catch {
          accountCount = 0
        }
      }
      totpConfigured = await isTotpEnabled(env)
      mailbox = await getEmailTo(env)
      recoveryRemaining = await getRecoveryRemaining(env)
    }
    const now = shanghaiNow()
    return json({
      ok: true,
      version: VERSION,
      kvConfigured,
      adminConfigured: hasCredential(env),
      passwordConfigured: !!(env.ADMIN_PASSWORD || env.ADMIN_TOKEN),
      totpConfigured,
      emailConfigured: hasEmailChannel(env),
      alertEmailConfigured: hasAlertChannel(env),
      emailToConfigured: !!mailbox,
      emailTo: authenticated ? mailbox : '',
      recoveryConfigured: recoveryRemaining > 0,
      recoveryRemaining: authenticated ? recoveryRemaining : 0,
      secretConfigured: !!(env.SECRET_KEY || env.ADMIN_TOKEN),
      authenticated,
      accountCount,
      beijingTime: `${now.date} ${now.time}`,
    })
  }

  // ---- 登录：口令（ADMIN_PASSWORD；未配置时兼容旧 ADMIN_TOKEN）----
  if (path === '/api/auth/login/password' && method === 'POST') {
    const ip = clientIp(request)
    if (await isLockedOut(env, ip)) {
      return json({ ok: false, message: '登录失败次数过多，请 15 分钟后再试' }, 429)
    }
    const body = await readBody(request)
    const password = String(body.password || '')
    if (!(await verifyPassword(env, password))) {
      await bumpFailure(env, ip)
      return json({ ok: false, message: '口令不正确' }, 401)
    }
    await clearFailures(env, ip)
    const session = await createSession(env, { ip, ua: request.headers.get('User-Agent') || '' })
    return json({ ok: true, message: '登录成功', token: session.token, expiresAt: session.expiresAt })
  }

  // ---- 登录：验证器（TOTP）----
  if (path === '/api/auth/login/totp/verify' && method === 'POST') {
    const ip = clientIp(request)
    if (await isLockedOut(env, ip)) {
      return json({ ok: false, message: '登录失败次数过多，请 15 分钟后再试' }, 429)
    }
    const body = await readBody(request)
    const result = await verifyTotp(env, { code: body.code, ip, ua: request.headers.get('User-Agent') || '' })
    if (!result.ok) {
      await bumpFailure(env, ip)
      return json({ ok: false, message: result.message }, 401)
    }
    await clearFailures(env, ip)
    return json({ ok: true, message: '登录成功', token: result.token, expiresAt: result.expiresAt })
  }

  // ---- 登录：邮箱验证码 · 发码 ----
  if (path === '/api/auth/login/email/send' && method === 'POST') {
    const ip = clientIp(request)
    if (await isLockedOut(env, ip)) {
      return json({ ok: false, message: '登录失败次数过多，请 15 分钟后再试' }, 429)
    }
    const result = await sendEmailOtp(env, { ip })
    if (!result.ok) {
      const status = /频繁|上限/.test(result.message || '') ? 429 : 400
      return json({ ok: false, message: result.message }, status)
    }
    return json({ ok: true, message: result.message, ttlSeconds: result.ttlSeconds })
  }

  // ---- 登录：邮箱验证码 · 校验 ----
  if (path === '/api/auth/login/email/verify' && method === 'POST') {
    const ip = clientIp(request)
    if (await isLockedOut(env, ip)) {
      return json({ ok: false, message: '登录失败次数过多，请 15 分钟后再试' }, 429)
    }
    const body = await readBody(request)
    const result = await verifyEmailOtp(env, { code: body.code, ip, ua: request.headers.get('User-Agent') || '' })
    if (!result.ok) {
      await bumpFailure(env, ip)
      return json({ ok: false, message: result.message }, 401)
    }
    await clearFailures(env, ip)
    return json({ ok: true, message: '登录成功', token: result.token, expiresAt: result.expiresAt })
  }

  // ---- 登录：一次性恢复码 ----
  if (path === '/api/auth/login/recovery/verify' && method === 'POST') {
    const ip = clientIp(request)
    if (await isLockedOut(env, ip)) {
      return json({ ok: false, message: '登录失败次数过多，请 15 分钟后再试' }, 429)
    }
    const body = await readBody(request)
    const result = await verifyRecoveryCode(env, { code: body.code, ip, ua: request.headers.get('User-Agent') || '' })
    if (!result.ok) {
      await bumpFailure(env, ip)
      return json({ ok: false, message: result.message }, 401)
    }
    await clearFailures(env, ip)
    return json({ ok: true, message: `登录成功，剩余 ${result.remaining} 个恢复码`, token: result.token, expiresAt: result.expiresAt })
  }

  // ---- 以下接口均需鉴权 ----
  if (!hasCredential(env)) {
    return json(
      { ok: false, message: '服务端未配置登录凭据，接口已禁用（npx wrangler secret put ADMIN_PASSWORD）' },
      403,
    )
  }
  const apiIp = clientIp(request)
  if (await isLockedOut(env, apiIp)) {
    return json({ ok: false, message: '登录失败次数过多，请 15 分钟后再试' }, 429)
  }
  if (!(await isAuthenticated(request, env))) {
    if (providedToken(request)) await bumpFailure(env, apiIp)
    return json({ ok: false, message: '口令无效或登录已过期，请重新登录' }, 401)
  }

  // ---- 退出登录：作废当前会话令牌 ----
  if (path === '/api/auth/login/session' && method === 'DELETE') {
    const provided = providedToken(request)
    if (/^[0-9a-f]{48}$/.test(provided)) await deleteSession(env, provided)
    return json({ ok: true, message: '已退出登录' })
  }

  // ---- 验证器（TOTP）：生成新密钥（尚未启用）----
  if (path === '/api/auth/totp/new' && method === 'GET') {
    const data = await createTotpSecret(env)
    return json({ ok: true, secret: data.secret, uri: data.uri })
  }

  // ---- 验证器（TOTP）：用一次正确验证码确认启用 ----
  if (path === '/api/auth/totp/enable' && method === 'POST') {
    const body = await readBody(request)
    const result = await enableTotp(env, String(body.secret || ''), body.code)
    if (!result.ok) return json({ ok: false, message: result.message }, 400)
    return json({ ok: true, message: result.message })
  }

  // ---- 验证器（TOTP）：解绑（同时作废其它旧会话并续签当前会话）----
  if (path === '/api/auth/totp/disable' && method === 'POST') {
    await disableTotp(env)
    const session = await createSession(env, { ip: clientIp(request), ua: request.headers.get('User-Agent') || '' })
    return json({ ok: true, message: '已解绑验证器', token: session.token, expiresAt: session.expiresAt })
  }

  // ---- 自助修改管理口令（同时作废其它旧会话并续签当前会话）----
  if (path === '/api/auth/password' && method === 'POST') {
    const body = await readBody(request)
    const result = await setPassword(env, body.password)
    if (!result.ok) return json({ ok: false, message: result.message }, 400)
    const session = await createSession(env, { ip: clientIp(request), ua: request.headers.get('User-Agent') || '' })
    return json({ ok: true, message: result.message, token: session.token, expiresAt: session.expiresAt })
  }

  // ---- 生成一次性恢复码（需登录）----
  if (path === '/api/auth/recovery' && method === 'GET') {
    const result = await generateRecoveryCodes(env)
    return json({ ok: true, codes: result.codes, count: result.count })
  }

  // ---- 设置收码邮箱 ----
  if (path === '/api/auth/email' && method === 'POST') {
    const body = await readBody(request)
    const result = await setEmailTo(env, body.to)
    if (!result.ok) return json({ ok: false, message: result.message }, 400)
    return json({ ok: true, message: result.message, to: result.to })
  }

  // ---- 账号列表 ----
  if (path === '/api/accounts' && method === 'GET') {
    const accounts = await store.getAccounts(env)
    const settings = await store.getSettings(env)
    const now = shanghaiNow()
    const driftMinutes = Number(settings.timeDriftMinutes) || 0
    // 带上「今天实际执行时间」：每天按账号独立随机漂移，界面可直观看到
    const list = accounts.map((account) => {
      const view = store.publicAccount(account)
      view.effectiveSignTime = formatMinutes(effectiveSignMinutes(account, now, driftMinutes))
      view.timeDriftMinutes = driftMinutes
      return view
    })
    return json({ ok: true, accounts: list })
  }

  // ---- 手动新增 / 更新账号（Cookie 导入）----
  if (path === '/api/accounts' && method === 'POST') {
    const body = await readBody(request)
    const token = String(body.token || '').trim()
    const userid = String(body.userid || '').trim()
    if (!token) return json({ ok: false, message: '请填写 token' }, 400)
    if (!userid) return json({ ok: false, message: '请填写 userid' }, 400)

    const settings = await store.getSettings(env)
    const device = await store.getDevice(env)
    const providedName = String(body.name || '').trim()
    const account = store.newAccountRecord({
      userid,
      token,
      name: providedName || undefined,
      signTime: body.signTime || settings.defaultSignTime,
      source: 'cookie',
    })

    // 尝试验证 token 有效性与昵称
    let warning = ''
    try {
      const detail = await fetchUserDetail(device, account)
      if (detail && detail.status === 1 && detail.data && detail.data.nickname) {
        if (!providedName) account.name = detail.data.nickname
        account.lastMessage = `已导入，账号：${detail.data.nickname}`
      } else {
        account.lastStatus = 'token_invalid'
        account.lastMessage = 'token 校验未通过，请确认 token 与 userid 是否正确'
        warning = account.lastMessage
      }
    } catch (error) {
      warning = `token 校验请求失败：${error.message || error}`
    }

    let created = false
    await store.updateAccounts(env, (accounts) => {
      const result = store.upsertAccount(accounts, account)
      created = result.created
      return result.accounts
    })
    await store.appendLog(env, {
      accountId: account.id,
      name: account.name,
      trigger: 'manual',
      status: warning ? 'token_invalid' : 'info',
      message: warning || '账号导入成功',
    })
    return json({
      ok: true,
      created,
      account: store.publicAccount(account),
      message: warning || (created ? '账号已添加' : '账号已更新'),
    })
  }

  // ---- 账号更新 / 删除 / 执行 ----
  const accountMatch = path.match(/^\/api\/accounts\/([^/]+)(?:\/(run|refresh-token))?$/)
  if (accountMatch) {
    const id = decodeURIComponent(accountMatch[1])
    const action = accountMatch[2]

    if (method === 'PATCH' && !action) {
      const body = await readBody(request)
      const patch = {}
      if (body.signTime !== undefined) {
        if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(String(body.signTime))) {
          return json({ ok: false, message: '签到时间格式应为 HH:MM' }, 400)
        }
        patch.signTime = body.signTime
      }
      if (body.enabled !== undefined) patch.enabled = !!body.enabled
      if (body.name !== undefined) patch.name = String(body.name).slice(0, 60)

      let found = false
      await store.updateAccounts(env, (accounts) => {
        const account = accounts.find((a) => a.id === id)
        if (account) {
          Object.assign(account, patch)
          found = true
        }
        return accounts
      })
      if (!found) return json({ ok: false, message: '账号不存在' }, 404)
      return json({ ok: true, message: '已更新' })
    }

    if (method === 'DELETE' && !action) {
      let found = false
      await store.updateAccounts(env, (accounts) => {
        const next = accounts.filter((a) => a.id !== id)
        found = next.length !== accounts.length
        return next
      })
      if (!found) return json({ ok: false, message: '账号不存在' }, 404)
      return json({ ok: true, message: '账号已删除' })
    }

    if (method === 'POST' && action === 'run') {
      const accounts = await store.getAccounts(env)
      const account = accounts.find((a) => a.id === id)
      if (!account) return json({ ok: false, message: '账号不存在' }, 404)
      // 直接等待执行结果：一次执行受时间预算约束（约 45 秒内返回），
      // 既不会让前端一直转圈，也避免 ctx.waitUntil 被平台中断后状态卡死。
      const result = await runCheckinForAccount(env, id, { trigger: 'manual' })
      return json({
        ok: true,
        result: {
          status: result.tokenInvalid ? 'token_invalid' : result.ok ? 'success' : 'failed',
          message: result.message || '',
          adSuccess: result.adSuccess || 0,
          adPending: !!result.adPending,
          vipEndTime: result.vipEndTime || '',
          steps: result.steps || [],
        },
        message: result.message || '执行完成',
      })
    }

    if (method === 'POST' && action === 'refresh-token') {
      const accounts = await store.getAccounts(env)
      const account = accounts.find((a) => a.id === id)
      if (!account) return json({ ok: false, message: '账号不存在' }, 404)
      const device = await store.getDevice(env)
      const result = await loginByToken(device, { token: account.token, userid: account.userid, t1: account.t1 })
      if (!result.ok) return json({ ok: false, message: (result.error && result.error.message) || 'token 续期失败' }, 400)

      const patch = {
        t1: result.account.t1 || account.t1,
        vipType: result.account.vipType || account.vipType,
        vipToken: result.account.vipToken || account.vipToken,
        lastAlertType: '',
      }
      if (result.account.token && result.account.token !== account.token) patch.token = result.account.token
      await store.updateAccounts(env, (list) => {
        const target = list.find((a) => a.id === id)
        if (target) {
          Object.assign(target, patch)
          if (target.lastStatus === 'token_invalid') {
            target.lastStatus = 'idle'
            target.lastRunDate = ''
            target.lastMessage = patch.token ? 'token 已刷新，等待执行' : 'token 校验有效，等待执行'
          }
        }
        return list
      })
      return json({ ok: true, message: patch.token ? 'token 已刷新' : 'token 仍然有效，无需刷新' })
    }
  }

  // ---- 批量执行 ----
  if (path === '/api/accounts/run-all' && method === 'POST') {
    // 同样直接返回结果，总时长受 BATCH_TOTAL_BUDGET_MS 约束
    const result = await runAllAccounts(env, 'manual')
    return json({ ok: true, message: result.message || '执行完成', total: result.total || 0, done: result.done || 0, skipped: result.skipped || 0 })
  }

  // ---- 短信验证码登录 ----
  if (path === '/api/auth/sms/send' && method === 'POST') {
    const body = await readBody(request)
    const phone = String(body.phone || '').trim()
    if (!/^\d{6,15}$/.test(phone)) return json({ ok: false, message: '请输入正确的手机号' }, 400)
    const device = await store.getDevice(env)
    const result = await sendSmsCode(device, phone)
    if (!result.ok) return json({ ok: false, message: (result.error && result.error.message) || '验证码发送失败' }, 400)
    return json({ ok: true, message: '验证码已发送' })
  }

  if (path === '/api/auth/sms/login' && method === 'POST') {
    const body = await readBody(request)
    const phone = String(body.phone || '').trim()
    const code = String(body.code || '').trim()
    if (!phone || !code) return json({ ok: false, message: '请填写手机号和验证码' }, 400)

    const device = await store.getDevice(env)
    const result = await loginByVerifyCode(device, { mobile: phone, code })
    if (!result.ok) return json({ ok: false, message: (result.error && result.error.message) || '登录失败' }, 400)

    const settings = await store.getSettings(env)
    const account = store.newAccountRecord({
      userid: result.account.userid,
      token: result.account.token,
      t1: result.account.t1,
      nickname: result.account.nickname,
      vipType: result.account.vipType,
      vipToken: result.account.vipToken,
      dfid: result.account.dfid,
      name: String(body.name || '').trim() || undefined,
      signTime: body.signTime || settings.defaultSignTime,
      source: 'sms',
    })

    const upserted = await store.updateAccounts(env, (accounts) => store.upsertAccount(accounts, account).accounts)
    await store.appendLog(env, {
      accountId: account.id,
      name: account.name,
      trigger: 'manual',
      status: 'info',
      message: `手机验证码登录成功（共 ${upserted.length} 个账号）`,
    })
    return json({ ok: true, account: store.publicAccount(account), message: '登录成功，已加入托管' })
  }

  // ---- 扫码登录 ----
  if (path === '/api/auth/qr/create' && method === 'GET') {
    const device = await store.getDevice(env)
    const result = await createQrCode(device)
    if (!result.ok) return json({ ok: false, message: (result.error && result.error.message) || '二维码获取失败' }, 400)
    return json({ ok: true, key: result.key, img: result.img, url: result.url })
  }

  if (path === '/api/auth/qr/check' && method === 'GET') {
    const key = url.searchParams.get('key') || ''
    if (!key) return json({ ok: false, message: '缺少 key' }, 400)
    const device = await store.getDevice(env)
    const result = await checkQrCode(device, key)
    if (!result.ok) return json({ ok: false, message: result.message, status: result.status }, 400)

    if (result.status === 4 && result.account) {
      const settings = await store.getSettings(env)
      const account = store.newAccountRecord({
        userid: result.account.userid,
        token: result.account.token,
        nickname: result.account.nickname,
        vipType: result.account.vipType,
        vipToken: result.account.vipToken,
        source: 'qr',
        signTime: settings.defaultSignTime,
      })
      await store.updateAccounts(env, (accounts) => store.upsertAccount(accounts, account).accounts)
      await store.appendLog(env, {
        accountId: account.id,
        name: account.name,
        trigger: 'manual',
        status: 'info',
        message: '扫码登录成功，已加入托管',
      })
      return json({ ok: true, status: 4, message: '登录成功', account: store.publicAccount(account) })
    }

    return json({ ok: true, status: result.status, message: result.message })
  }

  // ---- 设置 ----
  if (path === '/api/settings' && method === 'GET') {
    return json({ ok: true, settings: await store.getSettings(env) })
  }

  if (path === '/api/settings' && method === 'POST') {
    const body = await readBody(request)
    const allowed = {}
    for (const key of ['defaultSignTime', 'adRounds', 'adIntervalSeconds', 'timeDriftMinutes', 'autoRefreshToken', 'catchUp', 'enableDeviceRegister', 'enableAlertEmail']) {
      if (body[key] !== undefined) allowed[key] = body[key]
    }
    return json({ ok: true, settings: await store.saveSettings(env, allowed) })
  }

  // ---- 日志 ----
  if (path === '/api/logs' && method === 'GET') {
    return json({ ok: true, logs: await store.getLogs(env) })
  }

  if (path === '/api/logs' && method === 'DELETE') {
    await store.clearLogs(env)
    return json({ ok: true, message: '日志已清空' })
  }

  // ---- 立即执行定时逻辑（调试用）----
  if (path === '/api/run-scheduled' && method === 'POST') {
    ctx.waitUntil(handleScheduled(env).catch((error) => console.error('scheduled failed:', error)))
    return json({ ok: true, message: '已触发定时任务检查' })
  }

  // ---- 刷新全部 token ----
  if (path === '/api/refresh-tokens' && method === 'POST') {
    const result = await refreshTokens(env)
    return json({ ok: true, message: `已处理 ${result.refreshed.length} 个账号`, details: result.refreshed })
  }

  return json({ ok: false, message: '接口不存在' }, 404)
}
