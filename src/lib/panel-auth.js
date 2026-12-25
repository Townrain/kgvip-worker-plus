/**
 * 面板登录：口令 / TOTP 验证器 / 邮箱验证码（三种通道）+ 会话 + 限流
 *
 * 设计原则
 * - TOTP 是主通道：密钥只在你的手机与 KV（加密）里，校验在 Worker 本地完成，不经过任何第三方；
 * - 邮箱验证码是备用通道：需要一个发信服务（默认 Resend），码只落到你自己的邮箱；
 * - 口令是最后兜底，改存 KV 里的加盐哈希，可在后台自助修改，不再需要重新部署；
 * - 三种通道共用失败计数与会话机制。
 *
 * KV 键
 *   kg:panel:password    口令哈希 { salt, hash, updatedAt }
 *   kg:panel:totp        TOTP 密钥 { secret(加密), lastStep, enabledAt }
 *   kg:panel:email       收码邮箱 { to }
 *   kg:panel:otp:<ch>    当前有效验证码 { code, expiresAt, tries }
 *   kg:panel:otp:sent:<ch>  发码节流 { lastAt, hourStart, hourCount }
 *   kg:panel:fail:<ip>   登录失败计数
 *   kg:panel:sess:<id>   会话
 */

import { decryptSecret, encryptSecret, isEncrypted } from './secure.js'

const PASSWORD_KEY = 'kg:panel:password'
const TOTP_KEY = 'kg:panel:totp'
const EMAIL_KEY = 'kg:panel:email'
const OTP_PREFIX = 'kg:panel:otp:'
const OTP_SENT_PREFIX = 'kg:panel:otp:sent:'
const OTP_FAIL_PREFIX = 'kg:panel:otp:fail:'
const SESSION_PREFIX = 'kg:panel:sess:'
const SESSION_VERSION_KEY = 'kg:panel:sessver'
const FAIL_PREFIX = 'kg:panel:fail:'

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60
const OTP_TTL_SECONDS = 5 * 60
const OTP_MIN_INTERVAL_SECONDS = 60
/** 全站每小时最多发码次数 */
const OTP_MAX_PER_HOUR = 20
/** 单个来源 IP 每小时最多发码次数（防止他人刷爆你的邮箱、把你自己锁在门外） */
const OTP_MAX_PER_HOUR_PER_IP = 5
const OTP_MAX_TRIES = 5
const OTP_MAX_GLOBAL_TRIES = 30
const FAIL_MAX = 10
const FAIL_WINDOW_SECONDS = 15 * 60
const TOTP_STEP_SECONDS = 30
const TOTP_DIGITS = 6
// Workers Free 单次调用 CPU 硬限额为 10ms；100k 轮 PBKDF2 实测约 12ms 易触发 Error 1102。
// 新口令改用 25,000 轮 + SECRET_KEY 服务端 pepper（兼容读取历史 100k 轮与更早 SHA-256 哈希）。
const PBKDF2_ITERATIONS = 25000
const EMAIL_TIMEOUT_MS = 10000
const TOTP_AAD = 'panel:totp'

function kv(env) {
  return env.KG_KV || env.KG_ACCOUNTS_KV
}

function requireKv(env) {
  const store = kv(env)
  if (!store) throw new Error('未绑定 KV 命名空间（KG_KV），面板登录不可用')
  return store
}

/** 主密钥：用于加密 KV 内敏感字段 */
function authSecret(env) {
  return env.SECRET_KEY || env.ADMIN_PASSWORD || env.ADMIN_TOKEN || ''
}

/**
 * TOTP 密钥的加密密钥：从主密钥独立派生。
 * 这样「修改管理口令」不会让已绑定的验证器失效。
 * 返回 [新派生密钥, 旧密钥]；旧密钥仅用于平滑迁移历史数据。
 */
async function totpEncryptionKeys(env) {
  const base = authSecret(env)
  if (!base) return []
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('kg-panel-totp:' + base))
  const derived = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  return [derived, base]
}

export function timingSafeEqual(a, b) {
  const left = String(a == null ? '' : a)
  const right = String(b == null ? '' : b)
  const maxLen = Math.max(left.length, right.length)
  let diff = left.length ^ right.length
  for (let i = 0; i < maxLen; i++) {
    const l = i < left.length ? left.charCodeAt(i) : 0
    const r = i < right.length ? right.charCodeAt(i) : 0
    diff |= l ^ r
  }
  return diff === 0
}

function randomHex(bytes) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes))
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('')
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function pbkdf2Hex(password, salt, iterations = PBKDF2_ITERATIONS) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: new TextEncoder().encode(salt),
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  )
  return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function readJson(env, key) {
  try {
    const raw = await requireKv(env).get(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

async function writeJson(env, key, value, options) {
  await requireKv(env).put(key, JSON.stringify(value), options || {})
}

// ============ 口令 ============

/** 环境中是否配置了任意登录凭据（口令 / TOTP / 邮箱任一即可用面板） */
export function hasCredential(env) {
  return !!(env.ADMIN_PASSWORD || env.ADMIN_TOKEN)
}

/** KV 里是否存了自助修改后的口令 */
export async function hasStoredPassword(env) {
  const rec = await readJson(env, PASSWORD_KEY)
  return !!(rec && rec.hash)
}

/** 校验口令：优先用 KV 里的哈希，其次退回环境变量（兼容旧部署） */
export async function verifyPassword(env, password) {
  if (!password) return false
  const rec = await readJson(env, PASSWORD_KEY)
  if (rec && rec.hash) {
    if (rec.algo === 'pbkdf2-sha256') {
      if (rec.peppered && !env.SECRET_KEY) return false
      const input = rec.peppered ? `${env.SECRET_KEY}:${password}` : password
      const hash = await pbkdf2Hex(input, rec.salt, Number(rec.iterations) || 100000)
      return timingSafeEqual(hash, rec.hash)
    }
    const hash = await sha256Hex(`${rec.salt}:${password}`)
    return timingSafeEqual(hash, rec.hash)
  }
  const inputDigest = await sha256Hex(String(password))
  if (env.ADMIN_PASSWORD) {
    const targetDigest = await sha256Hex(String(env.ADMIN_PASSWORD))
    if (timingSafeEqual(inputDigest, targetDigest)) return true
  }
  if (env.ADMIN_TOKEN) {
    const targetDigest = await sha256Hex(String(env.ADMIN_TOKEN))
    if (timingSafeEqual(inputDigest, targetDigest)) return true
  }
  return false
}

/** 设置/修改口令（长度至少 8 位），同时递增会话版本使旧会话失效 */
export async function setPassword(env, password) {
  const value = String(password || '')
  if (value.length < 8) return { ok: false, message: '口令至少 8 位' }
  if (value.length > 72) return { ok: false, message: '口令最多 72 位' }
  const salt = randomHex(16)
  const pepper = env.SECRET_KEY || ''
  const hash = await pbkdf2Hex(pepper ? `${pepper}:${value}` : value, salt, PBKDF2_ITERATIONS)
  await writeJson(env, PASSWORD_KEY, {
    algo: 'pbkdf2-sha256',
    peppered: !!pepper,
    iterations: PBKDF2_ITERATIONS,
    salt,
    hash,
    updatedAt: Date.now(),
  })
  await bumpSessionVersion(env)
  return { ok: true, message: '管理口令已更新' }
}

// ============ Base32 / TOTP ============

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function base32Encode(bytes) {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}

export function base32Decode(text) {
  const clean = String(text || '').toUpperCase().replace(/[^A-Z2-7]/g, '')
  let bits = 0
  let value = 0
  const out = []
  for (const ch of clean) {
    const idx = B32.indexOf(ch)
    if (idx < 0) continue
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  return new Uint8Array(out)
}

/** 生成 20 字节随机密钥（Base32，Aegis / 微软验证器均可手动录入） */
export function generateTotpSecret() {
  return base32Encode(crypto.getRandomValues(new Uint8Array(20)))
}

async function hmacSha1(keyBytes, msgBytes) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const mac = await crypto.subtle.sign('HMAC', key, msgBytes)
  return new Uint8Array(mac)
}

/** 计算某个时间步的 6 位验证码（RFC 6238） */
export async function totpCode(secretBase32, step) {
  const keyBytes = base32Decode(secretBase32)
  const buf = new ArrayBuffer(8)
  const view = new DataView(buf)
  view.setUint32(0, Math.floor(step / 4294967296))
  view.setUint32(4, step % 4294967296)
  const mac = await hmacSha1(keyBytes, new Uint8Array(buf))
  const offset = mac[mac.length - 1] & 0x0f
  const bin =
    ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3]
  return String(bin % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0')
}

export async function getTotpRecord(env) {
  const rec = await readJson(env, TOTP_KEY)
  if (!rec || !rec.secret) return null
  const keys = await totpEncryptionKeys(env)
  for (let i = 0; i < keys.length; i++) {
    const plain = await decryptSecret(rec.secret, keys[i], TOTP_AAD)
    if (!plain) continue
    // 用旧密钥或 v1 信封解开时，顺手改用新派生密钥 + v2 AAD 重写，完成无感迁移
    if ((i > 0 || !String(rec.secret).startsWith('v2:')) && keys[0]) {
      const upgraded = await encryptSecret(plain, keys[0], TOTP_AAD)
      if (upgraded) {
        await writeJson(env, TOTP_KEY, {
          secret: upgraded,
          lastStep: Number(rec.lastStep || 0),
          enabledAt: Number(rec.enabledAt || 0),
        })
      }
    }
    return { secret: plain, lastStep: Number(rec.lastStep || 0), enabledAt: Number(rec.enabledAt || 0) }
  }
  return null
}

export async function isTotpEnabled(env) {
  return !!(await getTotpRecord(env))
}

/** 生成新的 TOTP 密钥并返回给前端展示（此时尚未启用，需用户输入一次验证码确认） */
export async function createTotpSecret(env) {
  const secret = generateTotpSecret()
  return { secret, uri: totpUri(secret, 'kg-panel') }
}

export function totpUri(secret, issuer) {
  const label = encodeURIComponent(`${issuer}:admin`)
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  })
  return `otpauth://totp/${label}?${params.toString()}`
}

/**
 * 启用 TOTP：必须提供一次正确的验证码，防止绑定到错误密钥后再也登不上
 */
export async function enableTotp(env, secret, code, nowMs) {
  const value = String(code || '').trim()
  if (!/^\d{6}$/.test(value)) return { ok: false, message: '请输入 6 位数字验证码' }
  if (!secret) return { ok: false, message: '缺少密钥，请重新生成' }
  const step = Math.floor((nowMs || Date.now()) / 1000 / TOTP_STEP_SECONDS)
  let matched = -1
  for (const s of [step, step - 1, step + 1]) {
    if (timingSafeEqual(value, await totpCode(secret, s))) {
      matched = s
      break
    }
  }
  if (matched < 0) return { ok: false, message: '验证码不正确，请确认手机时间准确后重试' }
  const keys = await totpEncryptionKeys(env)
  if (!keys[0]) return { ok: false, message: '服务端未配置加密密钥，无法保存验证器' }
  const encrypted = await encryptSecret(secret, keys[0], TOTP_AAD)
  if (!encrypted || !isEncrypted(encrypted)) {
    return { ok: false, message: '验证器密钥加密失败，请检查密钥配置' }
  }
  await writeJson(env, TOTP_KEY, { secret: encrypted, lastStep: matched, enabledAt: Date.now() })
  return { ok: true, message: '验证器已启用' }
}

export async function disableTotp(env) {
  await requireKv(env).delete(TOTP_KEY)
  await bumpSessionVersion(env)
}

/** 校验 TOTP 验证码，成功则签发会话（含防重放） */
export async function verifyTotp(env, { code, ip, ua, nowMs } = {}) {
  const value = String(code || '').trim()
  if (!/^\d{6}$/.test(value)) return { ok: false, message: '请输入 6 位数字验证码' }
  const record = await getTotpRecord(env)
  if (!record) return { ok: false, message: '尚未绑定验证器，请先用管理口令登录并在设置里绑定' }
  const step = Math.floor((nowMs || Date.now()) / 1000 / TOTP_STEP_SECONDS)
  for (const s of [step, step - 1, step + 1]) {
    if (timingSafeEqual(value, await totpCode(record.secret, s))) {
      if (s <= Number(record.lastStep || 0)) {
        return { ok: false, message: '该验证码已使用过，请等下一个' }
      }
      const keys = await totpEncryptionKeys(env)
      const encrypted = (keys[0] ? await encryptSecret(record.secret, keys[0], TOTP_AAD) : '') || record.secret
      await writeJson(env, TOTP_KEY, { secret: encrypted, lastStep: s, enabledAt: record.enabledAt || Date.now() })
      const session = await createSession(env, { ip, ua })
      return { ok: true, token: session.token, expiresAt: session.expiresAt }
    }
  }
  return { ok: false, message: '验证码不正确' }
}

// ============ 邮箱验证码 ============

export function hasEmailChannel(env) {
  return !!env.RESEND_API_KEY
}

/** 邮箱脱敏：alice@example.com → al***@example.com（用于公开接口回显） */
export function maskEmail(email) {
  const value = String(email || '')
  if (!value) return ''
  const at = value.indexOf('@')
  if (at <= 0) return '***'
  return value.slice(0, Math.min(2, at)) + '***' + value.slice(at)
}

export async function getEmailTo(env) {
  const rec = await readJson(env, EMAIL_KEY)
  return (rec && rec.to) || env.EMAIL_TO || ''
}

export async function setEmailTo(env, to) {
  const value = String(to || '').trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { ok: false, message: '邮箱格式不正确' }
  await writeJson(env, EMAIL_KEY, { to: value })
  return { ok: true, message: '收码邮箱已保存', to: value }
}

// ============ 失败计数 / 限流 ============

export async function getFailureCount(env, ip) {
  const data = await readJson(env, FAIL_PREFIX + (ip || 'unknown'))
  if (!data) return 0
  if (Date.now() - Number(data.firstAt || 0) > FAIL_WINDOW_SECONDS * 1000) return 0
  return Number(data.count || 0)
}

export async function bumpFailure(env, ip) {
  const key = FAIL_PREFIX + (ip || 'unknown')
  const now = Date.now()
  let data = { count: 1, firstAt: now }
  const prev = await readJson(env, key)
  if (prev && now - Number(prev.firstAt || 0) <= FAIL_WINDOW_SECONDS * 1000) {
    data = { count: Number(prev.count || 0) + 1, firstAt: Number(prev.firstAt || now) }
  }
  await writeJson(env, key, data, { expirationTtl: FAIL_WINDOW_SECONDS })
  return data.count
}

export async function isLockedOut(env, ip) {
  return (await getFailureCount(env, ip)) >= FAIL_MAX
}

export async function clearFailures(env, ip) {
  try {
    await requireKv(env).delete(FAIL_PREFIX + (ip || 'unknown'))
  } catch {
    /* 忽略 */
  }
}

// ============ 会话 ============

async function getSessionVersion(env) {
  const rec = await readJson(env, SESSION_VERSION_KEY)
  return Number((rec && rec.v) || 1)
}

export async function bumpSessionVersion(env) {
  const current = await getSessionVersion(env)
  const next = current + 1
  await writeJson(env, SESSION_VERSION_KEY, { v: next, updatedAt: Date.now() })
  return next
}

export async function createSession(env, meta = {}) {
  const id = randomHex(24)
  const v = await getSessionVersion(env)
  const record = { v, createdAt: Date.now(), ip: String(meta.ip || ''), ua: String(meta.ua || '').slice(0, 120) }
  await writeJson(env, SESSION_PREFIX + id, record, { expirationTtl: SESSION_TTL_SECONDS })
  return { token: id, expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000 }
}

export async function isValidSession(env, token) {
  if (!token || String(token).length !== 48) return false
  try {
    const raw = await requireKv(env).get(SESSION_PREFIX + token)
    if (!raw) return false
    const record = JSON.parse(raw)
    const currentVersion = await getSessionVersion(env)
    return Number((record && record.v) || 1) === currentVersion
  } catch {
    return false
  }
}

export async function deleteSession(env, token) {
  if (!token) return
  try {
    await requireKv(env).delete(SESSION_PREFIX + String(token))
  } catch {
    /* 忽略 */
  }
}

// ============ 一次性验证码（邮箱通道）============

function sixDigit() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000
  return String(n).padStart(6, '0')
}

async function issueOtp(env, channel, ip) {
  const store = requireKv(env)
  const now = Date.now()
  const scope = ip || 'unknown'
  const sentKey = OTP_SENT_PREFIX + channel + ':' + scope
  const globalKey = OTP_SENT_PREFIX + channel + ':global'
  const sent = await readJson(env, sentKey)
  const globalSent = await readJson(env, globalKey)

  if (sent) {
    const sinceLast = now - Number(sent.lastAt || 0)
    if (sinceLast < OTP_MIN_INTERVAL_SECONDS * 1000) {
      return {
        ok: false,
        message: `发送过于频繁，请 ${Math.ceil((OTP_MIN_INTERVAL_SECONDS * 1000 - sinceLast) / 1000)} 秒后再试`,
      }
    }
    const sameHour = now - Number(sent.hourStart || 0) < 3600 * 1000
    if (sameHour && Number(sent.hourCount || 0) >= OTP_MAX_PER_HOUR_PER_IP) {
      return { ok: false, message: '该网络本小时验证码次数已达上限，请改用验证器登录' }
    }
  }
  if (globalSent) {
    const sameHour = now - Number(globalSent.hourStart || 0) < 3600 * 1000
    if (sameHour && Number(globalSent.hourCount || 0) >= OTP_MAX_PER_HOUR) {
      return { ok: false, message: '验证码发送过于频繁，请改用验证器登录' }
    }
  }

  const code = sixDigit()
  await store.put(OTP_PREFIX + channel, JSON.stringify({ code, expiresAt: now + OTP_TTL_SECONDS * 1000, tries: 0 }), {
    expirationTtl: OTP_TTL_SECONDS + 60,
  })

  const bump = (prev) => {
    const sameHour = prev && now - Number(prev.hourStart || 0) < 3600 * 1000
    return {
      lastAt: now,
      hourStart: sameHour ? Number(prev.hourStart) : now,
      hourCount: sameHour ? Number(prev.hourCount || 0) + 1 : 1,
    }
  }
  await writeJson(env, sentKey, bump(sent), { expirationTtl: 3600 })
  await writeJson(env, globalKey, bump(globalSent), { expirationTtl: 3600 })

  return { ok: true, code, ttlSeconds: OTP_TTL_SECONDS }
}
async function sendEmail(env, to, code) {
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
        subject: `登录验证码：${code}`,
        text: `你的登录验证码是 ${code}，5 分钟内有效。\n\n如果不是你本人在登录，请忽略这封邮件。`,
      }),
    }
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      init.signal = AbortSignal.timeout(EMAIL_TIMEOUT_MS)
    }
    const res = await fetch('https://api.resend.com/emails', init)
    if (!res.ok) {
      let detail = ''
      try {
        detail = JSON.stringify(await res.json())
      } catch {
        detail = ''
      }
      console.error('Resend sendEmail failed:', res.status, detail.slice(0, 200))
      return { ok: false, message: `邮件发送失败（HTTP ${res.status}），请检查发信配置` }
    }
    return { ok: true }
  } catch (error) {
    console.error('Resend sendEmail error:', error && error.message ? error.message : error)
    return { ok: false, message: '邮件请求异常，请稍后重试' }
  }
}

/** 发送邮箱验证码 */
export async function sendEmailOtp(env, { ip } = {}) {
  if (!hasEmailChannel(env)) {
    return { ok: false, message: '服务端未配置发信服务（RESEND_API_KEY），请用验证器或管理口令登录' }
  }
  const to = await getEmailTo(env)
  if (!to) return { ok: false, message: '尚未设置收码邮箱，请先用管理口令登录后在设置里填写' }
  const issued = await issueOtp(env, 'email', ip)
  if (!issued.ok) return issued
  const delivered = await sendEmail(env, to, issued.code)
  if (!delivered.ok) return delivered
  return { ok: true, message: '验证码已发送至预设邮箱', ttlSeconds: issued.ttlSeconds }
}

/** 校验邮箱验证码（按 IP 限制错误尝试，防止他人恶意猜错导致你的有效验证码被提前作废） */
export async function verifyEmailOtp(env, { code, ip, ua } = {}) {
  const value = String(code || '').trim()
  if (!/^\d{6}$/.test(value)) return { ok: false, message: '请输入 6 位数字验证码' }
  const scope = ip || 'unknown'
  const ipFailKey = `${OTP_FAIL_PREFIX}email:${scope}`
  const ipFail = await readJson(env, ipFailKey)
  if (ipFail && Number(ipFail.count || 0) >= OTP_MAX_TRIES) {
    return { ok: false, message: '尝试次数过多，请稍后再试' }
  }

  const key = OTP_PREFIX + 'email'
  const record = await readJson(env, key)
  if (!record) return { ok: false, message: '验证码已过期，请重新获取' }
  if (Number(record.expiresAt || 0) < Date.now()) {
    await requireKv(env).delete(key)
    return { ok: false, message: '验证码已过期，请重新获取' }
  }
  if (Number(record.tries || 0) >= OTP_MAX_GLOBAL_TRIES) {
    await requireKv(env).delete(key)
    return { ok: false, message: '尝试次数过多，请重新获取' }
  }
  if (!timingSafeEqual(value, String(record.code))) {
    const ipCount = Number((ipFail && ipFail.count) || 0) + 1
    await writeJson(env, ipFailKey, { count: ipCount }, { expirationTtl: OTP_TTL_SECONDS })
    const tries = Number(record.tries || 0) + 1
    const ttl = Math.max(60, Math.ceil((Number(record.expiresAt) - Date.now()) / 1000))
    await writeJson(env, key, Object.assign({}, record, { tries }), { expirationTtl: ttl })
    return { ok: false, message: `验证码不正确，还可尝试 ${Math.max(0, OTP_MAX_TRIES - ipCount)} 次` }
  }
  await requireKv(env).delete(key)
  try {
    await requireKv(env).delete(ipFailKey)
  } catch {
    /* 忽略 */
  }
  const session = await createSession(env, { ip, ua })
  return { ok: true, token: session.token, expiresAt: session.expiresAt }
}

// ============ 一次性恢复码（离线，不经任何第三方）============

const RECOVERY_KEY = 'kg:panel:recovery'
const RECOVERY_COUNT = 10

function randomRecoveryCode() {
  // 5 字节 = 40 位熵，显示为 XXXX-XXXX
  const text = base32Encode(crypto.getRandomValues(new Uint8Array(5))).slice(0, 8)
  return `${text.slice(0, 4)}-${text.slice(4)}`
}

function normalizeRecoveryCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z2-7]/g, '')
}

async function recoveryHash(code, salt = '') {
  const norm = normalizeRecoveryCode(code)
  return sha256Hex(salt ? `recovery:${salt}:${norm}` : `recovery:${norm}`)
}

/** 生成 10 组一次性恢复码（仅本次返回明文，KV 里只存加盐哈希） */
export async function generateRecoveryCodes(env) {
  const codes = []
  const records = []
  for (let i = 0; i < RECOVERY_COUNT; i++) {
    const code = randomRecoveryCode()
    const salt = randomHex(8)
    codes.push(code)
    records.push({ salt, hash: await recoveryHash(code, salt), usedAt: 0 })
  }
  await writeJson(env, RECOVERY_KEY, records)
  return { ok: true, codes, count: codes.length }
}

/** 还剩多少个未使用的恢复码 */
export async function getRecoveryRemaining(env) {
  const list = await readJson(env, RECOVERY_KEY)
  if (!Array.isArray(list)) return 0
  return list.filter((item) => item && !item.usedAt).length
}

/** 用恢复码登录：用掉一个即作废 */
export async function verifyRecoveryCode(env, { code, ip, ua } = {}) {
  const normalized = normalizeRecoveryCode(code)
  if (normalized.length !== 8) return { ok: false, message: '恢复码格式不正确（XXXX-XXXX 或 8 位字符）' }
  const list = await readJson(env, RECOVERY_KEY)
  if (!Array.isArray(list) || !list.length) return { ok: false, message: '尚未生成恢复码' }
  let index = -1
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    if (!item || item.usedAt) continue
    const hash = await recoveryHash(normalized, item.salt || '')
    if (timingSafeEqual(hash, item.hash)) {
      index = i
      break
    }
  }
  if (index < 0) return { ok: false, message: '恢复码无效或已使用' }
  list[index].usedAt = Date.now()
  await writeJson(env, RECOVERY_KEY, list)
  const session = await createSession(env, { ip, ua })
  return { ok: true, token: session.token, expiresAt: session.expiresAt, remaining: list.filter((i) => !i.usedAt).length }
}
