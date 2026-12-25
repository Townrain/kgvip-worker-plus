/**
 * 敏感信息加密存储（AES-256-GCM / WebCrypto）
 *
 * 配置了 SECRET_KEY（或 ADMIN_TOKEN）时，KV 中的 token 与 TOTP 密钥会加密保存，
 * 避免误导出 KV 数据即泄露账号；未配置时退化为明文存储。
 *
 * 版本格式：
 *   - v2:<iv_b64>:<cipher_b64>  HKDF-SHA256 按上下文派生子密钥 + AES-256-GCM（绑定 AAD，防跨账号/跨字段密文替换）
 *   - v1:<iv_b64>:<cipher_b64>  历史兼容格式（SHA-256 派生 + AES-256-GCM，无 AAD）
 */

import { base64ToBytes, bytesToBase64, utf8Decode, utf8Encode } from './bytes.js'

const V1 = 'v1'
const V2 = 'v2'
const V2_SALT = utf8Encode('kg-qiandao:v2')

async function deriveKeyV1(secret) {
  const digest = await crypto.subtle.digest('SHA-256', utf8Encode(`kg-qiandao:${secret}`))
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

async function deriveKeyV2(secret, context) {
  const baseKey = await crypto.subtle.importKey('raw', utf8Encode(secret), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: V2_SALT,
      info: utf8Encode(context || 'default'),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** 是否已加密（兼容 v1 与 v2 信封） */
export function isEncrypted(value) {
  return typeof value === 'string' && (value.startsWith(`${V2}:`) || value.startsWith(`${V1}:`))
}

/**
 * 加密敏感字段（统一产出 v2 HKDF + AES-256-GCM + AAD 信封）
 * @param {string} plain
 * @param {string|undefined} secret
 * @param {string} [aad] 附加认证上下文（如 account:<id>:token），绑定后密文不可跨上下文替换
 * @returns {Promise<string>}
 */
export async function encryptSecret(plain, secret, aad = '') {
  if (!plain) return ''
  if (!secret) return plain
  const context = String(aad || 'default')
  const key = await deriveKeyV2(secret, context)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8Encode(context) },
    key,
    utf8Encode(plain),
  )
  return `${V2}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipher))}`
}

/**
 * 历史 v1 加密（仅用于兼容测试验证历史数据平滑读取）
 * @param {string} plain
 * @param {string|undefined} secret
 * @returns {Promise<string>}
 */
export async function encryptSecretV1(plain, secret) {
  if (!plain) return ''
  if (!secret) return plain
  const key = await deriveKeyV1(secret)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, utf8Encode(plain))
  return `${V1}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipher))}`
}

/**
 * 解密敏感字段（兼容明文、v1 与 v2 历史/当前数据）
 * @param {string} value
 * @param {string|undefined} secret
 * @param {string} [aad] v2 信封使用的附加认证上下文（须与加密时一致）
 * @returns {Promise<string>}
 */
export async function decryptSecret(value, secret, aad = '') {
  if (!value) return ''
  if (!isEncrypted(value)) return value
  if (!secret) return ''
  try {
    const parts = value.split(':')
    if (parts.length !== 3) return ''
    const [ver, ivPart, dataPart] = parts
    if (!ivPart || !dataPart) return ''
    if (ver === V2) {
      const context = String(aad || 'default')
      const key = await deriveKeyV2(secret, context)
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64ToBytes(ivPart), additionalData: utf8Encode(context) },
        key,
        base64ToBytes(dataPart),
      )
      return utf8Decode(new Uint8Array(plain))
    }
    if (ver === V1) {
      const key = await deriveKeyV1(secret)
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64ToBytes(ivPart) },
        key,
        base64ToBytes(dataPart),
      )
      return utf8Decode(new Uint8Array(plain))
    }
    return ''
  } catch {
    return ''
  }
}
