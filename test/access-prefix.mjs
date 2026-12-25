/**
 * 隐蔽入口（ACCESS_PREFIX）路由测试
 *
 * 覆盖三种场景：
 *   1. 未配置 ACCESS_PREFIX → 防护自动关闭，根路径可直接访问（与上游一致）
 *   2. 配置了前缀 → 裸域名 404，带前缀 200 并种 cookie
 *   3. 带 cookie 后 → 后续 /api 请求可用
 *
 * 运行：node test/access-prefix.mjs
 */

import worker from '../src/index.js'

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
    SECRET_KEY: 'test-secret-key-for-access-prefix-test',
    ADMIN_PASSWORD: 'test-admin-password',
    KG_KV: {
      get: async (k) => (map.has(k) ? map.get(k) : null),
      put: async (k, v) => { map.set(k, v) },
      delete: async (k) => { map.delete(k) },
    },
  }, extra)
}

const ctx = { waitUntil: () => {} }

function req(path, headers = {}) {
  return new Request('https://example.com' + path, { headers })
}

console.log('1. 未配置 ACCESS_PREFIX —— 防护关闭，行为同上游')
{
  const env = fakeEnv()
  const res = await worker.fetch(req('/'), env, ctx)
  check('根路径可访问', res.status, 200)
  check('返回 HTML', res.headers.get('Content-Type').includes('text/html'), true)
  check('不种 cookie', res.headers.get('Set-Cookie'), null)

  const apiRes = await worker.fetch(req('/api/status'), env, ctx)
  check('/api/status 可达', apiRes.status, 200)
  const body = await apiRes.json()
  check('返回 status JSON', body.ok, true)
}

console.log('\n2. 配置了 ACCESS_PREFIX —— 裸域名 404')
{
  const env = fakeEnv({ ACCESS_PREFIX: 'testprefix123' })

  const bare = await worker.fetch(req('/'), env, ctx)
  check('根路径 404', bare.status, 404)
  const html = await bare.text()
  check('404 页不含登录入口', html.includes('管理口令') || html.includes('验证码'), false)

  const bareApi = await worker.fetch(req('/api/status'), env, ctx)
  check('/api/status 也 404', bareApi.status, 404)

  const wrongPrefix = await worker.fetch(req('/wrongprefix'), env, ctx)
  check('错误前缀 404', wrongPrefix.status, 404)

  const wrongPrefixApi = await worker.fetch(req('/wrongprefix/api/status'), env, ctx)
  check('错误前缀下的 API 404', wrongPrefixApi.status, 404)
}

console.log('\n3. 正确前缀 —— 200 并种 cookie')
{
  const env = fakeEnv({ ACCESS_PREFIX: 'testprefix123' })

  const ok = await worker.fetch(req('/testprefix123'), env, ctx)
  check('带前缀访问 200', ok.status, 200)
  const cookie = ok.headers.get('Set-Cookie') || ''
  check('种下 cookie', cookie.includes('kg_access=testprefix123'), true)
  check('cookie 是 HttpOnly', cookie.includes('HttpOnly'), true)
  check('cookie 是 Secure', cookie.includes('Secure'), true)
  check('cookie 是 SameSite=Strict', cookie.includes('SameSite=Strict'), true)

  // 带前缀访问 API 也应可用
  const prefixedApi = await worker.fetch(req('/testprefix123/api/status'), env, ctx)
  check('带前缀的 API 可用', prefixedApi.status, 200)
}

console.log('\n4. 带 cookie 后 —— 后续请求可用')
{
  const env = fakeEnv({ ACCESS_PREFIX: 'testprefix123' })
  const cookieHeader = { Cookie: 'kg_access=testprefix123' }

  const apiRes = await worker.fetch(req('/api/status', cookieHeader), env, ctx)
  check('带 cookie 直接访问 API', apiRes.status, 200)

  const pageRes = await worker.fetch(req('/', cookieHeader), env, ctx)
  check('带 cookie 访问根路径', pageRes.status, 200)

  // 错误的 cookie 值不应通过
  const badCookie = await worker.fetch(req('/api/status', { Cookie: 'kg_access=wrong' }), env, ctx)
  check('错误 cookie 被拒绝', badCookie.status, 404)
}

console.log('\n5. 前缀比较使用常数时间算法（防时序侧信道）')
{
  const env = fakeEnv({ ACCESS_PREFIX: 'abcdefghijkl' })
  // 逐字符接近的正确前缀都应被拒（不因长度或前缀匹配而提前返回）
  for (const guess of ['a', 'ab', 'abcdefghijk', 'abcdefghijklX', 'Xbcdefghijkl']) {
    const res = await worker.fetch(req('/' + guess), env, ctx)
    check('近似前缀被拒: ' + guess, res.status, 404)
  }
  const exact = await worker.fetch(req('/abcdefghijkl'), env, ctx)
  check('完整正确前缀通过', exact.status, 200)
}

console.log('\n6. 含 URL 编码字符的前缀与 Cookie 一致')
{
  const env = fakeEnv({ ACCESS_PREFIX: 'sec+ret' })
  const res = await worker.fetch(req('/sec+ret'), env, ctx)
  check('含 + 号前缀访问 200', res.status, 200)
  const setCookie = res.headers.get('Set-Cookie') || ''
  const cookiePair = setCookie.split(';')[0]
  const follow = await worker.fetch(req('/api/status', { Cookie: cookiePair }), env, ctx)
  check('携带回种 Cookie 访问 API 200', follow.status, 200)
}

console.log(`\n${'='.repeat(48)}`)
console.log(`通过 ${passed} 项，失败 ${failed} 项`)
if (failed) process.exitCode = 1
else console.log('隐蔽入口路由正确 \u2705')
