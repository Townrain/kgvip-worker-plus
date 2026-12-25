/**
 * 面板登录测试：口令（含 KV 哈希）/ TOTP 验证器 / 邮箱验证码 / 会话 / 限流
 *
 * 全程离线：KV 用内存假实现，发信与推送用假 fetch。
 */

import {
  base32Decode,
  base32Encode,
  bumpFailure,
  clearFailures,
  createSession,
  deleteSession,
  enableTotp,
  generateRecoveryCodes,
  getEmailTo,
  getFailureCount,
  getTotpRecord,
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
  totpCode,
  verifyEmailOtp,
  verifyPassword,
  verifyRecoveryCode,
  verifyTotp,
} from '../src/lib/panel-auth.js'

let passed = 0
let failed = 0

function check(name, actual, expected) {
  const ok = String(actual) === String(expected)
  if (ok) passed++
  else {
    failed++
    console.log(`  ✗ ${name}\n     期望: ${expected}\n     实际: ${actual}`)
  }
}

function checkTruthy(name, value) {
  check(name, !!value, true)
}

class FakeKV {
  constructor() {
    this.map = new Map()
  }
  async get(key) {
    const item = this.map.get(key)
    return item ? item.value : null
  }
  async put(key, value, options) {
    this.map.set(key, { value: String(value), options: options || {} })
  }
  async delete(key) {
    this.map.delete(key)
  }
}

function makeEnv(extra) {
  return Object.assign({ KG_KV: new FakeKV(), SECRET_KEY: 'test-secret-key' }, extra || {})
}

let lastEmail = null
let lastEmailInit = null
globalThis.fetch = async (url, init) => {
  if (String(url).includes('api.resend.com')) {
    lastEmailInit = init
    lastEmail = JSON.parse(String((init && init.body) || '{}'))
    return { ok: true, status: 200, json: async () => ({ id: 'mail_1' }) }
  }
  return { ok: false, status: 500, json: async () => ({}) }
}

console.log('面板登录 · 口令')
const env = makeEnv({ ADMIN_PASSWORD: 'my-pass-2026' })
checkTruthy('配置了口令后 hasCredential 为真', hasCredential(env))
check('环境口令可用', await verifyPassword(env, 'my-pass-2026'), true)
check('错误口令被拒', await verifyPassword(env, 'nope'), false)
check('空口令被拒', await verifyPassword(env, ''), false)
check('兼容旧 ADMIN_TOKEN', await verifyPassword(makeEnv({ ADMIN_TOKEN: 'old' }), 'old'), true)
check('常数时间比较（同值）', timingSafeEqual('abc', 'abc'), true)
check('常数时间比较（异值）', timingSafeEqual('abc', 'abd'), false)
check('常数时间比较（异长）', timingSafeEqual('abc', 'abcd'), false)
check('无凭据时 hasCredential 为假', hasCredential(makeEnv()), false)

// 自助改口令：写入 KV 哈希后，旧环境口令失效，且旧会话版本作废
const pwdEnv = makeEnv({ ADMIN_PASSWORD: 'env-pass' })
const oldSess = await createSession(pwdEnv, { ip: '1.1.1.1', ua: 'ua' })
check('改口令前会话有效', await isValidSession(pwdEnv, oldSess.token), true)
check('改口令：太短被拒', (await setPassword(pwdEnv, 'short')).ok, false)
check('改口令：成功', (await setPassword(pwdEnv, 'new-pass-2026')).ok, true)
check('改口令后新口令可用', await verifyPassword(pwdEnv, 'new-pass-2026'), true)
check('改口令后环境旧口令失效', await verifyPassword(pwdEnv, 'env-pass'), false)
check('改口令后旧会话立即作废', await isValidSession(pwdEnv, oldSess.token), false)
checkTruthy('KV 里存的是 PBKDF2 哈希而不是明文', (() => {
  const stored = JSON.parse(pwdEnv.KG_KV.map.get('kg:panel:password').value)
  return stored.algo === 'pbkdf2-sha256' && stored.iterations === 25000 && stored.peppered === true && !JSON.stringify(stored).includes('new-pass-2026')
})())

// 加椒 PBKDF2 在 SECRET_KEY 缺失时应直接拒绝（Fail-Closed）
{
  const missingPepperEnv = Object.assign({}, pwdEnv, { SECRET_KEY: '' })
  check('加椒口令缺少 SECRET_KEY 时直接拒绝', await verifyPassword(missingPepperEnv, 'new-pass-2026'), false)
}

// 兼容旧版 100k 无 pepper 的 PBKDF2 口令哈希
{
  const oldPbkdfEnv = makeEnv({ ADMIN_PASSWORD: 'env-pass', SECRET_KEY: 'sk-old' })
  const salt = '0011223344556677'
  const keyMat = await crypto.subtle.importKey('raw', new TextEncoder().encode('legacy-100k-pass'), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 100000, hash: 'SHA-256' },
    keyMat,
    256,
  )
  const hash = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('')
  await oldPbkdfEnv.KG_KV.put('kg:panel:password', JSON.stringify({ algo: 'pbkdf2-sha256', iterations: 100000, salt, hash, updatedAt: 1 }))
  check('兼容旧版 100k 无 pepper PBKDF2 哈希', await verifyPassword(oldPbkdfEnv, 'legacy-100k-pass'), true)
}

// 兼容旧版 SHA-256 口令哈希
{
  const legacyEnv = makeEnv({ ADMIN_PASSWORD: 'env-pass' })
  const salt = 'abcd1234'
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}:legacy-pass-2026`))
  const hash = Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
  await legacyEnv.KG_KV.put('kg:panel:password', JSON.stringify({ salt, hash, updatedAt: 1 }))
  check('兼容旧版 SHA-256 口令哈希', await verifyPassword(legacyEnv, 'legacy-pass-2026'), true)
}

console.log('\n面板登录 · 会话')
const s = await createSession(env, { ip: '1.2.3.4', ua: 'ua' })
check('会话令牌 48 位十六进制', /^[0-9a-f]{48}$/.test(s.token), true)
check('新会话有效', await isValidSession(env, s.token), true)
check('伪造令牌无效', await isValidSession(env, 'f'.repeat(48)), false)
await deleteSession(env, s.token)
check('退出后会话失效', await isValidSession(env, s.token), false)

console.log('\n面板登录 · TOTP 验证器')
check('Base32 编码往返', base32Decode(base32Encode(new TextEncoder().encode('hello'))).length, 5)
// RFC 6238 官方测试向量：密钥 "12345678901234567890" 在 T=59s（第 1 个 30 秒窗口）应为 287082（6 位）
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
check('RFC 6238 测试向量（T=59s）', await totpCode(RFC_SECRET, 1), '287082')
check('RFC 6238 测试向量（T=1111111109）', await totpCode(RFC_SECRET, 37037036), '081804')

const totpEnv = makeEnv({ ADMIN_PASSWORD: 'x' })
check('未绑定时 isTotpEnabled 为假', await isTotpEnabled(totpEnv), false)
check('未绑定时校验失败', (await verifyTotp(totpEnv, { code: '123456' })).ok, false)

const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'
const nowMs = 1_700_000_000_000
const step = Math.floor(nowMs / 1000 / 30)
const code = await totpCode(secret, step)
check('绑定：错误验证码被拒', (await enableTotp(totpEnv, secret, '000000', nowMs)).ok, false)
check('绑定：正确验证码通过', (await enableTotp(totpEnv, secret, code, nowMs)).ok, true)
checkTruthy('绑定后 isTotpEnabled 为真', await isTotpEnabled(totpEnv))

const nextCode = await totpCode(secret, step + 1)
const loginOk = await verifyTotp(totpEnv, { code: nextCode, ip: '1.1.1.1', nowMs: nowMs + 30000 })
check('登录：下一个窗口的验证码可用', loginOk.ok, true)
checkTruthy('登录成功签发会话', loginOk.token && loginOk.token.length === 48)
const replay = await verifyTotp(totpEnv, { code: nextCode, ip: '1.1.1.1', nowMs: nowMs + 30000 })
check('登录：同一验证码不能重放', replay.ok, false)
const wrong = await verifyTotp(totpEnv, { code: '123456', ip: '1.1.1.1', nowMs: nowMs + 60000 })
check('登录：错误验证码被拒', wrong.ok, false)
check('登录：格式不对直接拒绝', (await verifyTotp(totpEnv, { code: 'abcdef' })).ok, false)

// 解绑验证器后旧会话失效
const { disableTotp } = await import('../src/lib/panel-auth.js')
check('解绑前会话有效', await isValidSession(totpEnv, loginOk.token), true)
await disableTotp(totpEnv)
check('解绑后已禁用验证器', await isTotpEnabled(totpEnv), false)
check('解绑后旧会话立即失效', await isValidSession(totpEnv, loginOk.token), false)

console.log('\n面板登录 · 邮箱验证码')
const mailEnv = makeEnv({ RESEND_API_KEY: 're_test', ADMIN_PASSWORD: 'x' })
checkTruthy('配置发信服务后 hasEmailChannel 为真', hasEmailChannel(mailEnv))
check('未设置邮箱时不能发码', (await sendEmailOtp(mailEnv, { ip: '2.2.2.2' })).ok, false)
check('邮箱格式校验', (await setEmailTo(mailEnv, 'not-an-email')).ok, false)
check('保存邮箱', (await setEmailTo(mailEnv, 'me@example.com')).ok, true)
check('读回收码邮箱', await getEmailTo(mailEnv), 'me@example.com')

const sentMail = await sendEmailOtp(mailEnv, { ip: '2.2.2.2' })
check('发码成功', sentMail.ok, true)
check('发码响应不泄露完整邮箱', sentMail.message.includes('me@example.com'), false)
check('发码响应不泄露邮箱域名', sentMail.message.includes('example.com'), false)
checkTruthy('发码响应提示已发至预设邮箱', sentMail.message.includes('预设邮箱'))
checkTruthy('发信内容包含 6 位验证码', /登录验证码：\d{6}/.test(lastEmail.subject))
checkTruthy('发信请求挂载了超时信号', !!(lastEmailInit && lastEmailInit.signal))
check('收件人是配置的邮箱', String(lastEmail.to), 'me@example.com')
const mailCode = (lastEmail.subject.match(/(\d{6})/) || [])[1]

check('60 秒内重复发码被限流', (await sendEmailOtp(mailEnv, { ip: '2.2.2.2' })).ok, false)
// 攻击者 IP 猜错 5 次只锁定攻击者 IP，不能把合法验证码作废
for (let i = 0; i < 5; i++) {
  await verifyEmailOtp(mailEnv, { code: mailCode === '000000' ? '111111' : '000000', ip: '9.9.9.9' })
}
check('攻击者 IP 猜错 5 次后被拒', (await verifyEmailOtp(mailEnv, { code: mailCode, ip: '9.9.9.9' })).ok, false)
check('合法用户验证错误先被拒', (await verifyEmailOtp(mailEnv, { code: mailCode === '000000' ? '111111' : '000000', ip: '2.2.2.2' })).ok, false)
const mailLogin = await verifyEmailOtp(mailEnv, { code: mailCode, ip: '2.2.2.2', ua: 'ua' })
check('攻击者猜错不影响合法用户用正确验证码登录', mailLogin.ok, true)
check('验证码用过即作废', (await verifyEmailOtp(mailEnv, { code: mailCode, ip: '2.2.2.2' })).ok, false)

console.log('\n面板登录 · 一次性恢复码')
const recEnv = makeEnv({ ADMIN_PASSWORD: 'x' })
check('未生成时不能用恢复码登录', (await verifyRecoveryCode(recEnv, { code: 'ABCD-EFGH' })).ok, false)
check('未生成时剩余为 0', await getRecoveryRemaining(recEnv), 0)
const rec = await generateRecoveryCodes(recEnv)
check('生成 10 个', rec.codes.length, 10)
check('格式为 XXXX-XXXX', /^[A-Z2-7]{4}-[A-Z2-7]{4}$/.test(rec.codes[0]), true)
check('生成后剩余 10 个', await getRecoveryRemaining(recEnv), 10)
check('恢复码不重复存储明文', JSON.stringify([...recEnv.KG_KV.map.values()]).includes(rec.codes[0]), false)

const first = rec.codes[0]
const recLogin = await verifyRecoveryCode(recEnv, { code: first.toLowerCase(), ip: '3.3.3.3', ua: 'ua' })
check('小写也能登录', recLogin.ok, true)
checkTruthy('恢复码登录签发会话', recLogin.token && recLogin.token.length === 48)
check('用后剩余 9 个', await getRecoveryRemaining(recEnv), 9)
check('同一恢复码不能重用', (await verifyRecoveryCode(recEnv, { code: first })).ok, false)
check('去掉横线也能识别', (await verifyRecoveryCode(recEnv, { code: rec.codes[1].replace('-', '') })).ok, true)
check('错误的恢复码被拒', (await verifyRecoveryCode(recEnv, { code: 'AAAA-AAAA' })).ok, false)
check('格式不对直接拒绝', (await verifyRecoveryCode(recEnv, { code: 'abc' })).ok, false)

console.log('\n面板登录 · TOTP 密钥迁移（改口令不掉绑定）')
{
  const { encryptSecretV1 } = await import('../src/lib/secure.js')
  const migEnv = makeEnv({ ADMIN_PASSWORD: 'pass-one', SECRET_KEY: 'sk-1' })
  const secret2 = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'
  // 模拟旧版本数据：直接用主密钥以 v1 格式加密后落库
  const legacyCipher = await encryptSecretV1(secret2, 'sk-1')
  await migEnv.KG_KV.put('kg:panel:totp', JSON.stringify({ secret: legacyCipher, lastStep: 0, enabledAt: 1 }))
  const rec = await getTotpRecord(migEnv)
  check('旧密文仍能解开（向后兼容）', rec && rec.secret, secret2)
  const stored = JSON.parse(await migEnv.KG_KV.get('kg:panel:totp'))
  check('读取时已用新派生密钥重写', stored.secret !== legacyCipher, true)
  migEnv.ADMIN_PASSWORD = 'pass-two'
  const rec2 = await getTotpRecord(migEnv)
  check('改管理口令后验证器仍可用', rec2 && rec2.secret, secret2)
  check('新写入的记录用 v2 派生密钥加密（不是明文）', String(stored.secret).startsWith('v2:'), true)
}

console.log('\n面板登录 · 发码按 IP 限流')
{
  const ipEnv = makeEnv({ RESEND_API_KEY: 're_x' })
  await setEmailTo(ipEnv, 'me@example.com')
  check('IP A 首次发码成功', (await sendEmailOtp(ipEnv, { ip: '10.0.0.1' })).ok, true)
  check('IP A 60 秒内重复被限流', (await sendEmailOtp(ipEnv, { ip: '10.0.0.1' })).ok, false)
  check('IP B 不受同一 IP 的限流影响', (await sendEmailOtp(ipEnv, { ip: '10.0.0.2' })).ok, true)
}
console.log('\n面板登录 · 失败限流')
const lockEnv = makeEnv({ ADMIN_PASSWORD: 'p' })
await clearFailures(lockEnv, '5.5.5.5')
check('初始无失败计数', await getFailureCount(lockEnv, '5.5.5.5'), 0)
for (let i = 0; i < 4; i++) await bumpFailure(lockEnv, '5.5.5.5')
check('累计 4 次', await getFailureCount(lockEnv, '5.5.5.5'), 4)
check('4 次时尚未锁定', await isLockedOut(lockEnv, '5.5.5.5'), false)
for (let i = 0; i < 6; i++) await bumpFailure(lockEnv, '5.5.5.5')
check('达到 10 次锁定', await isLockedOut(lockEnv, '5.5.5.5'), true)
await clearFailures(lockEnv, '5.5.5.5')
check('成功后解锁', await isLockedOut(lockEnv, '5.5.5.5'), false)
check('不同 IP 互不影响', await getFailureCount(lockEnv, '6.6.6.6'), 0)

console.log('='.repeat(48))
console.log(`通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('❌ 面板登录测试未通过')
  process.exit(1)
}
console.log('面板登录（口令 / TOTP / 邮箱 / 会话 / 限流）行为正确 ✅')
