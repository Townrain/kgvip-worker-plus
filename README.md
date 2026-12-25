<div align="center">

# KGVIP Worker Plus

**酷狗概念版 VIP 自动签到增强版 · Cloudflare Workers 多账号托管面板**

[![CI](https://github.com/Townrain/kgvip-worker-plus/actions/workflows/ci.yml/badge.svg)](https://github.com/Townrain/kgvip-worker-plus/actions/workflows/ci.yml)
[![Deploy](https://github.com/Townrain/kgvip-worker-plus/actions/workflows/deploy.yml/badge.svg)](https://github.com/Townrain/kgvip-worker-plus/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflareworkers&logoColor=white)](https://workers.cloudflare.com/)
[![Node.js >= 22.12](https://img.shields.io/badge/Node.js-%3E%3D22.12-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Zero Runtime Deps](https://img.shields.io/badge/Runtime%20Deps-0-2563eb)](#-%E6%9C%AC%E5%9C%B0%E5%BC%80%E5%8F%91)

[项目血缘与增强](#-%E9%A1%B9%E7%9B%AE%E8%AF%B4%E6%98%8E%E4%B8%8E%E8%A1%80%E7%BC%98) ·
[功能特性](#-%E5%8A%9F%E8%83%BD%E7%89%B9%E6%80%A7) ·
[快速部署](#-%E5%BF%AB%E9%80%9F%E9%83%A8%E7%BD%B2) ·
[界面预览](#-%E7%95%8C%E9%9D%A2%E9%A2%84%E8%A7%88) ·
[控制台与调度](#-%E6%8E%A7%E5%88%B6%E5%8F%B0%E4%B8%8E%E8%B0%83%E5%BA%A6%E6%9C%BA%E5%88%B6) ·
[接口一览](#-%E6%8E%A5%E5%8F%A3%E4%B8%80%E8%A7%88) ·
[本地开发](#-%E6%9C%AC%E5%9C%B0%E5%BC%80%E5%8F%91) ·
[CI/CD](#-cicdgithub-actions) ·
[常见问题](#-%E5%B8%B8%E8%A7%81%E9%97%AE%E9%A2%98)

</div>

> 部署在 **Cloudflare Workers** 上的多账号自动签到服务：图形化控制台 · 扫码 / 手机验证码 / Cookie 登录 ·
> 酷狗接口的签名与加密（MD5、AES-CBC、RSA、设备指纹）全部用纯 JS + WebCrypto 在 Worker 内实现，
> **零第三方运行时依赖**。
>
> 相比上游，本分支补齐了**概念版 VIP（`svip`）完整领取与升级链路**、**双版本独立解析与展示**、
> **签到时间每日随机漂移**以及**可选隐蔽入口（`ACCESS_PREFIX`）**。

![控制台首页](screenshots/02-dashboard.png)

> [!WARNING]
> 本项目仅供学习与技术研究使用，请勿用于商业用途。音乐平台不易，请支持正版。

---

## 📌 项目说明与血缘

```text
luckyyy60/auto-kgvip         (MIT，原始项目)
        ↓
keyinyibeiwu/kgvip-worker    (重做后台登录与安全，v0.2.1)
        ↓
Townrain/kgvip-worker-plus   (概念版 VIP 完整链路 + 时间漂移 + 隐蔽入口 + 稳定性与告警加固，v0.4.1)
```

本仓库基于 [keyinyibeiwu/kgvip-worker](https://github.com/keyinyibeiwu/kgvip-worker)（MIT），后者是 [luckyyy60/auto-kgvip](https://github.com/luckyyy60/auto-kgvip)（MIT）的下游分支。
**上游的登录与安全机制（TOTP 验证器 / 邮箱验证码 / PBKDF2 口令 / 一次性恢复码 / 会话吊销 / IP 限流）全部原样保留。**

### 本分支核心增强

上游只把酷狗 VIP 当作单一权益，而酷狗实际将其拆分为两个独立产品：

| 产品 | `product_type` | 说明 |
| --- | --- | --- |
| **概念版 VIP** | `svip` | 概念版客户端会员，权益更高 |
| **畅听版 VIP** | `tvip` | 普通畅听会员 |

上游代码通过 `busi_vip[0]` 只取数组首项，但接口会同时返回两条记录——取到哪条完全取决于服务端顺序，导致界面无法确认概念版是否真正生效。本分支补齐并修复了整套链路：

- **概念版 VIP 完整链路**：新增 `upgrade_vip_reward` 升级调用与 `pendingConcept` 待升级重试机制
- **官方月记录权威判定**：以 `get_month_vip_record` 中**北京时间今日**记录的 `vip_type` 作为唯一依据（`svip` 直接认账、不重复调用升级；`tvip` 才发起升级；无记录不误判）
- **双版本独立解析与展示**：`busi_vip` 按 `product_type` 分别解析 `svip` / `tvip`，控制台以 `概念版 YYYY-MM-DD` 与 `畅听版 YYYY-MM-DD` 独立标签展示
- **签到时间每日随机漂移**：基于 `FNV-1a(账号 ID | 日期 | 基础时间)` 在设定时间上每天随机偏移 ±N 分钟（默认 30，可设 0 关闭）——**同一天内恒定**（不重复触发 Cron）、**跨天必变**、**多账号独立**、且**夹取不跨越午夜**
- **可选隐蔽入口（`ACCESS_PREFIX`）**：配置后仅 `/<前缀>` 可进入面板并签发 `HttpOnly; Secure; SameSite=Strict` Cookie，裸域名与其余路径一律返回无关键词 404；**不配置则默认关闭**，兼容直接部署
- **稳定性、安全与异常告警加固（v0.4.x）**：
  - 会话令牌优先走轻量 KV 鉴权（日常请求与轮询零 PBKDF2 开销），新口令改用 Workers Free 10 ms CPU 安全的 `PBKDF2 25k + SECRET_KEY pepper`；KV 凭据升级为 `v2:`（HKDF-SHA256 + AES-256-GCM + AAD 防跨账号密文替换，无缝兼容 `v1:`）
  - 全部出站 `fetch()` 挂载 `AbortSignal.timeout(10000)`；token 失效时自动尝试单次 `loginByToken` 续期自救；Cron 单轮最多派发 3 个账号并无损延后至下一轮，确保不撞 Free 计划 50 次外部子请求上限
  - **零噪音异常邮件告警**：日常成功不打扰，仅在登录失效自救失败、当日重试耗尽或概念版 VIP 剩余 < 48 小时未续上时去重发信，优先支持 Cloudflare Free 原生 `[[send_email]]`（零外链配额）并复用 Resend
- **完备的离线测试**：离线测试 **585 项**（上游 380 项 + 本分支新增 205 项），覆盖加密签名、面板鉴权、KV 加密与迁移、调度漂移、签到编排、异常告警、前端交互、隐蔽入口与 API 回归，全程不联网

> [!IMPORTANT]
> `/youth/*` 接口族必须使用**标准 Android 签名**（`encryptType: 'android'`），不能使用概念版客户端的 `lite` 签名。
> 实测用 `lite` 签名调用 `get_month_vip_record` 会稳定返回 `{"status":0,"error_code":51002}`。代码中的 `lite` 常量仅作接口变更参考，业务路径不启用。

---

## ✨ 功能特性

| 类别 | 功能 | 说明 |
| --- | --- | --- |
| **核心签到** | 🎁 概念版 + 畅听版双版本 VIP | 听歌领取 + 官方月记录校验 + 概念版 VIP 自动升级 + 广告领取（默认 8 次）+ 双版本到期时间分别回写 |
| **核心签到** | 🎲 每日时间随机漂移 | 设定时间 ±0~180 分钟每日确定性漂移，同日恒定、跨天必变、绝不跨午夜，面板直观显示「今日 HH:MM」 |
| **核心签到** | ⏰ 定时调度与断点续跑 | Cron 每 5 分钟检查一次，单轮最多派发 3 账号（无损延后防撞 50 子请求上限）；未领完自动续跑 |
| **核心签到** | 🔄 Token 自动续期与自救 | 每周日按日去重保活；签到检测 token 失效时自动尝试单次续期自救，亦支持手动续期 |
| **告警运维** | 🔔 零噪音异常邮件告警 | 日常成功不打扰，仅在登录失效 / 重试耗尽 / VIP 临期 <48h 时去重发信（优先 Cloudflare 原生 `[[send_email]]`，其次 Resend） |
| **账号管理** | 👥 多账号托管 | 账号存放在 Cloudflare KV，支持独立设置签到时间、启用/停用、自动识别 `老账号` / `新账号` |
| **账号管理** | 📷 多方式登录接入 | 内置酷狗官方**扫码登录（推荐）**、**手机验证码登录**与 **Cookie 导入**（导入时自动校验 token） |
| **控制台 UI** | 🖥 零依赖暗色单页控制台 | 单页扁平暗色 UI，零外部 CDN 依赖，桌面与手机浏览器均可用；带加载态、自定义 404 与 `robots.txt` |
| **控制台 UI** | 📜 分步运行日志 | 保留最近 100 条执行记录（定时 / 手动 / 续期）与每一步酷狗原始错误码，便于排错 |
| **安全防护** | 🔐 多通道登录与加密落盘 | TOTP 验证器 / 邮箱验证码 / 25k Peppered PBKDF2 口令 / 恢复码 + 会话优先零慢哈希鉴权 + HKDF/AES-256-GCM（AAD）加密落盘 |
| **安全防护** | 🕶 可选隐蔽入口 | 配置 `ACCESS_PREFIX` 隐藏登录页与全部 API，采用常数时间比较防时序侧信道 |
| **成本控制** | 💰 免费额度友好 | 针对 Cloudflare KV 写额度优化：5 个账号约 **55 次写/天**（免费上限 1,000 次/天） |

---

## 🚀 快速部署

### 0. 前置条件

- 一个 Cloudflare 账号（免费版即可，无需绑卡）
- 本机 **Node.js 22.12+**（Wrangler 4 硬性要求）

```bash
git clone https://github.com/Townrain/kgvip-worker-plus.git
cd kgvip-worker-plus
npm ci --ignore-scripts
```

### 1. 创建 KV 命名空间

```bash
npx wrangler kv namespace create KG_KV
```

将命令输出的 `id` 填入 `wrangler.toml`：

```toml
[[kv_namespaces]]
binding = "KG_KV"
id = "这里替换成上一步输出的 32 位 id"
```

> [!CAUTION]
> `wrangler.toml` 默认写入的是占位文本，**必须替换为你自己账号下的 KV ID**，绑定名保持 `KG_KV`（区分大小写）。
> 若打算把修改推送到公开仓库，**切勿提交真实 KV ID**（请使用 GitHub Actions Secret 注入或本地私有配置文件 `wrangler.prod.toml`）。

### 2. 配置 Secrets

控制台与全部管理接口都需要 `ADMIN_PASSWORD`（未配置时接口会直接返回 `403`）：

| Secret | 级别 | 说明 |
| --- | --- | --- |
| `ADMIN_PASSWORD` | **必填** | 初始管理口令（至少 8 位，首次登录使用） |
| `SECRET_KEY` | **强烈建议** | 用于 AES-GCM 加密 KV 中的账号 `token` 与 TOTP 密钥（未配置则 `token` 以明文保存） |
| `ACCESS_PREFIX` | 可选 | 隐蔽入口路径前缀（建议 ≥12 位随机字符）；配置后仅 `/<前缀>` 可进入面板，其余路径 404 |
| `RESEND_API_KEY` | 可选 | 配置后启用邮箱验证码登录与异常邮件告警（[Resend](https://resend.com/) 免费档 100 封/天） |
| `EMAIL_FROM` | 可选 | 发件人地址（Resend 默认 `onboarding@resend.dev` 仅可发往注册本人邮箱；启用 Cloudflare `[[send_email]]` 时须为已接入发信域名的地址） |
| `EMAIL_TO` | 可选 | 默认收码邮箱，兼作异常告警收件人（也可在登录后于面板「设置 → 登录与安全」中配置） |

```bash
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put SECRET_KEY
# 以下按需配置：
# npx wrangler secret put ACCESS_PREFIX
# npx wrangler secret put RESEND_API_KEY
# npx wrangler secret put EMAIL_FROM
# npx wrangler secret put EMAIL_TO
```

> [!TIP]
> - `SECRET_KEY` 一旦设置请勿随意更改，否则已加密的 `token` 无法解密（需重新登录账号）。
> - 建议仅用于**个人自建自用**（1~10 个账号最佳）：所有账号共享同一份设备指纹（`kg:device`），多人共用容易触发平台风控。
> - 如需进一步加固，可在 Cloudflare 控制台为 `/api/auth/login/*` 增加免费 WAF Rate Limiting 规则，配合内置 IP 失败锁定形成双层防护。更多建议见 [SECURITY.md](./SECURITY.md)。

### 3. 部署上线

```bash
npx wrangler deploy
```

部署完成后会输出形如 `https://kg-qiandao-worker.<你的子域>.workers.dev` 的地址；`wrangler.toml` 已声明定时触发器 `crons = ["*/5 * * * *"]`，部署后自动生效。

> `*.workers.dev` 在国内常被 DNS 污染，长期使用建议在 Cloudflare 后台绑定自定义域名（**Worker → 设置 → 域和路由 → 添加自定义域**）。

### 4. 初始化使用

1. 打开 Worker 地址（若配置了 `ACCESS_PREFIX`，访问 `https://<你的域名>/<ACCESS_PREFIX>`），用 `ADMIN_PASSWORD` 登录控制台。
2. 建议第一时间进入「**设置 → 登录与安全**」绑定 TOTP 验证器并离线保存 10 组恢复码；绑定后登录页默认展示 6 位验证码，口令入口自动折叠到「其他方式」。
3. 点击「**+ 添加账号**」，选择接入方式：
   - **扫码登录（推荐）**：点击「获取登录二维码」，使用手机**酷狗概念版 App** 扫码确认（不受单手机号多账号限制）。
   - **手机验证码**：输入手机号 → 获取验证码 → 填写验证码登录。
   - **Cookie 导入**：直接填写已有 `userid` 与 `token`。
4. 按需调整各账号的每日签到时间（北京时间）与全局漂移幅度（修改时间后点击变绿的「确认」生效）。
5. 点击账号行的「**执行**」即可立即验证；页面会实时显示「执行中」并每 2 秒轮询进度，完成后刷新结果与双版本 VIP 到期日。

---

## 📸 界面预览

> 控制台首页见文首大图；其余核心界面如下（全部使用演示数据生成，不含任何真实账号信息）：

| 登录页（支持 TOTP / 邮箱 / 恢复码 / 口令） | 全局设置与登录安全（含每日时间漂移） |
| :---: | :---: |
| ![登录页](screenshots/01-login.png) | ![全局设置与登录安全](screenshots/06-settings.png) |
| **扫码登录（推荐）** | **手机验证码登录** |
| ![扫码登录](screenshots/03-qr-login.png) | ![手机验证码登录](screenshots/04-sms-login.png) |
| **运行日志（含概念版 VIP 分步明细）** | **自定义 404（兼作隐蔽入口默认响应）** |
| ![运行日志](screenshots/05-logs.png) | ![自定义 404](screenshots/07-404.png) |

---

## 🧭 控制台与调度机制

### 控制台要点

- **首页三块提示面板**：固定说明「新账号 / 老账号」差异（`20028`）、「单手机号多账号无法验证码登录」（`34175`）以及「酷狗概念版客户端推荐」（桌面版推荐 [EchoMusic](https://github.com/hoowhoami/EchoMusic)，手机版推荐 2.4.5）。
- **账号列表**：展示账号名 + `老账号` / `新账号` / `类型未知` + 待办标记（`待重试` / `待升级` / `待续跑`）+ 登录来源 + **概念版 / 畅听版独立到期标签** + 设定时间与「今日 HH:MM」实际执行时间。
  - `执行`：乐观置为「执行中」并每 2 秒轮询状态；单次接口调用受时间预算约束（约 45 秒内返回），未领完的广告会自动标记 `待续跑` 由后续 Cron 接力完成。
  - `日志`：展开查看该账号最近一次的分步明细与原始错误码。
  - `续期` / `删除`：手动刷新单个账号 token 或移除托管。
- **显式时间提交**：列表与设置页中的时间输入框修改后不会自动保存，「确认」按钮变为**绿色**可点后点击（或按回车）才提交。

### 全局设置项

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| 新账号默认签到时间 | `01:15` | 北京时间，24 小时制；修改后点「确认」保存 |
| 签到时间每日随机漂移 | `30` | ±分钟（范围 `0–180`）。同日恒定、跨天必变、不跨午夜；填 `0` 关闭 |
| 每日广告领取次数 | `8` | 对应酷狗「看广告领 VIP」上限（范围 `0–20`）；`0` 表示仅听歌领取 |
| 广告领取间隔 | `30` 秒 | 每次广告领取之间的等待时间（范围 `0–120`） |
| 每周日自动刷新 token | 开启 | 北京时间周日自动续期一次（用 `lastRefreshDate` 去重） |
| 错过时间自动补签 | 关闭 | 开启后，当天已过漂移后签到时间的账号会在后续 Cron 自动补跑 |
| 执行前设备注册获取 dfid | 关闭 | 更贴近真实客户端，但默认与参考项目保持一致（`dfid = '-'`），减少额外风控失败点 |
| 异常邮件告警 | 开启 | 仅在登录失效自救失败、当日重试耗尽或概念版 VIP 临期 <48h 时去重发信（未配置发信通道时静默跳过） |

### 定时调度与 KV 额度优化

- **触发窗口**：Cron 每 5 分钟触发一次，命中「当前时间落在当日漂移后签到时间 ±5 分钟内且当天未完成」的账号，或带有 `pendingAds` / `pendingClaim` / `pendingConcept` 待办标记的账号。
- **预算切分与 50 子请求安全帽**：8 次广告 × 30 秒间隔约需 3.5 分钟，单次执行限定预算（Cron 2 分钟 / 手动 45 秒），未领完部分自动交由后续 Cron 续跑；同时单次 Cron 最多派发 **3 个账号**（超出部分记录 `deferredDate` 无损延后至 5 分钟后的下一轮），避免并发撞上 Workers Free 单次 50 次外部 `fetch()` 上限，且全部出站请求均受 `10s` 超时保护。
- **重试兜底**：同账号禁止并发（防 `30002 GET LOCK FIAL`），真实失败每天最多自动重试 3 次，总执行次数每天上限 20 次兜底。
- **KV 写额度优化**（Cloudflare 免费档：读 10 万/天，写/删/列各 1,000/天）：

| 场景 | 旧实现 | 当前实现 |
| --- | --- | --- |
| 单次完整签到（10+ 步骤） | ~14 次写 | **3~5 次写**（开始 + 节流中间进度 ≤2 次 + 终态 + 日志） |
| 周日自动刷新 token | 每 5 分钟刷一次（~288 次写） | **当天仅刷 1 次** |
| 设备指纹读取（含扫码轮询） | 可能每次读取均写回 | **仅缺必要字段时写 1 次** |

> 按 5 个账号估算：日常写操作约 **55 次/天**（占免费额度 5.5%）、读操作约 **650 次/天**（0.65%），代码中无任何 `list` 调用；Cron 空转每次仅消耗 2 次读、0 次写。

---

## 🔌 接口一览

除公开接口外，其余 `/api/*` 均须在请求头携带凭据：`Authorization: Bearer <token>` 或 `X-Admin-Token: <token>`（管理口令或登录后签发的 48 位会话令牌）。出于安全考虑，**不支持** `?token=` 查询串鉴权。

### 页面与公开接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/` | 控制台页面（配置 `ACCESS_PREFIX` 时需先访问 `/<前缀>`） |
| `GET` | `/robots.txt` | 禁止搜索引擎抓取 |
| `GET` | `/favicon.ico` | 空响应（204，图标已内联在页面中） |
| `ANY` | 其它路径 | 自定义 404 页面（HTTP 404） |
| `GET` | `/api/status` | 服务状态、版本、已启用登录方式与鉴权态（公开，未登录不泄露敏感信息） |

### 面板登录与安全接口

| 方法 | 路径 | 需鉴权 | 说明 |
| --- | --- | :---: | --- |
| `POST` | `/api/auth/login/password` | 否 | 管理口令登录，签发 30 天会话令牌 |
| `POST` | `/api/auth/login/totp/verify` | 否 | TOTP 验证器 6 位码登录（防重放） |
| `POST` | `/api/auth/login/email/send` | 否 | 发送 6 位邮箱登录验证码（含 IP + 全站限流） |
| `POST` | `/api/auth/login/email/verify` | 否 | 校验邮箱验证码并登录 |
| `POST` | `/api/auth/login/recovery/verify` | 否 | 一次性恢复码登录（用完即废） |
| `DELETE` | `/api/auth/login/session` | 是 | 退出登录并作废当前会话令牌 |
| `GET` | `/api/auth/totp/new` | 是 | 生成新的 TOTP 绑定密钥与 `otpauth://` URI |
| `POST` | `/api/auth/totp/enable` | 是 | 提交 1 次正确验证码确认启用 TOTP |
| `POST` | `/api/auth/totp/disable` | 是 | 解绑 TOTP（同时吊销其它旧会话并续签当前终端） |
| `POST` | `/api/auth/password` | 是 | 自助修改管理口令（PBKDF2-SHA256，同步吊销其它旧会话） |
| `GET` | `/api/auth/recovery` | 是 | 生成 10 组新的一次性恢复码（KV 仅存独立加盐哈希） |
| `POST` | `/api/auth/email` | 是 | 设置收码邮箱 |

### 托管账号、设置与任务接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/accounts` | 获取账号列表（脱敏，附带 `effectiveSignTime` 与双版本 VIP 信息） |
| `POST` | `/api/accounts` | Cookie 导入新增/更新账号（导入时校验 token） |
| `PATCH` | `/api/accounts/:id` | 修改签到时间 / 启用状态 / 备注名 |
| `DELETE` | `/api/accounts/:id` | 删除托管账号 |
| `POST` | `/api/accounts/:id/run` | 立即执行单个账号签到 |
| `POST` | `/api/accounts/:id/refresh-token` | 手动刷新单个账号 token |
| `POST` | `/api/accounts/run-all` | 批量执行全部启用账号 |
| `POST` | `/api/auth/sms/send` | 发送酷狗手机登录短信验证码 |
| `POST` | `/api/auth/sms/login` | 酷狗手机验证码登录并加入托管 |
| `GET` | `/api/auth/qr/create` | 获取酷狗官方登录二维码 |
| `GET` | `/api/auth/qr/check?key=` | 轮询扫码状态（`4` = 授权成功并自动入库） |
| `GET` / `POST` | `/api/settings` | 读取 / 更新全局设置（含 `timeDriftMinutes` 与 `enableAlertEmail`） |
| `GET` / `DELETE` | `/api/logs` | 读取 / 清空最近 100 条运行日志 |
| `POST` | `/api/refresh-tokens` | 批量刷新全部启用账号 token |
| `POST` | `/api/run-scheduled` | 手动触发一次定时任务检查（调试用） |

---

## 🛠 本地开发

```bash
cp .dev.vars.example .dev.vars   # 本地开发环境变量（已在 .gitignore 中忽略）
npm run dev                      # 启动本地 Worker（默认 http://127.0.0.1:8787）
```

本地运行使用 Miniflare 模拟 KV，数据存放在 `.wrangler/state`，删除该目录即可清空本地数据。

### 测试、预览与截图

```bash
npm test              # 全部离线测试（加密/登录安全/KV/调度漂移/签到/UI/隐蔽入口/API）
npm run test:live     # 联调酷狗线上接口（二维码获取、轮询与错误格式，需联网）
npm run preview       # 生成注入演示数据的静态预览页（输出至系统临时目录）
npm run screenshots   # 调用本机 Chrome / Edge 重新生成 screenshots/*.png（支持 Win/macOS/Linux）
```

| 测试脚本 | 覆盖范围 |
| --- | --- |
| `test/run.mjs` | 纯 JS MD5、AES-CBC、RSA（原始模幂 + 纯 BigInt PKCS#1 v1.5 填充校验）、Android/Web 签名与 MID 交叉比对 |
| `test/panel-auth.mjs` | PBKDF2 口令、会话吊销、TOTP（RFC 6238 测试向量 + 防重放 + 密钥迁移）、邮箱 OTP、恢复码、IP 限流 |
| `test/store.mjs` | KV AES-GCM 加密落盘、换 key 不丢密文、去重脱敏、设置边界、`kg_*` 历史键自动迁移、写次数控制 |
| `test/schedule.mjs` | 北京时间换算、±5 分钟窗口匹配、跨零点环绕、365 天漂移分布与夹取不跨午夜回归 |
| `test/checkin.mjs` | 概念版月记录判定（`svip`/`tvip`/`297000`/`297002`/`51002`）、预算切分续跑、新老账号、并发锁 `30002`、周日续期去重 |
| `test/ui.mjs` | jsdom 真实加载单页控制台：登录通道记忆、双版本 VIP 标签、今日漂移时间、待办标记、弹窗与设置交互、404 与 `robots.txt` |
| `test/access-prefix.mjs` | `ACCESS_PREFIX` 未配置降级、裸域名 404、正确前缀签发 Cookie、常数时间防近似前缀枚举 |
| `test/api.mjs` | `/api/status` 与 `package.json` 版本一致性、`POST /api/settings` 持久化、会话优先鉴权零 PBKDF2 开销 |
| `test/notify.mjs` | 异常告警三类触发条件与去重、UID 脱敏、Cloudflare `[[send_email]]` / Resend 通道切换、签到端到端告警与 `kugouRequest` 超时保护 |

静态预览支持 7 种模式（`console` | `login` | `404` | `qr` | `sms` | `settings` | `logs`）：

```bash
node test/preview.mjs ./preview-console.html console
node test/preview.mjs ./preview-login.html login
node test/preview.mjs ./preview-404.html 404
```

### 目录结构

```text
.
├── .github/
│   ├── ISSUE_TEMPLATE/         Bug 反馈 / 功能建议表单模板
│   ├── PULL_REQUEST_TEMPLATE.md
│   └── workflows/
│       ├── ci.yml              CI：双版本 Node 测试 + 构建体积校验 + 密钥扫描
│       └── deploy.yml          手动部署：CI 结论校验 + 隐蔽入口守卫 + 探活
├── src/
│   ├── index.js                Worker 入口：隐蔽前缀路由、安全响应头、API 与 Cron
│   ├── tasks.js                签到编排（含概念版判定）、每日漂移调度、续跑与续期
│   ├── store.js                KV 读写（账号/设备/设置/日志）、字段加解密与历史键迁移
│   ├── api/
│   │   ├── auth.js             短信验证码、扫码登录、token 续期、设备注册
│   │   └── checkin.js          用户信息、听歌领取、月度 VIP 记录、概念版升级、广告领取、双版本 VIP 查询
│   ├── lib/
│   │   ├── config.js           酷狗接口常量与签名盐值
│   │   ├── md5.js              纯 JS MD5
│   │   ├── aes-core.js         纯 JS AES + CBC + PKCS7
│   │   ├── aes.js              酷狗风格 AES 封装
│   │   ├── rsa.js              RSA 原始模幂 + PKCS#1 v1.5
│   │   ├── sign.js             全部酷狗接口签名算法
│   │   ├── device.js           设备指纹与 Cookie 组装
│   │   ├── random.js           CSPRNG 随机数与 GUID 工具
│   │   ├── bytes.js            UTF-8 / Hex / Base64 编码工具
│   │   ├── request.js          酷狗 HTTP 请求组装与响应解析
│   │   ├── secure.js           KV 敏感字段 HKDF + AES-256-GCM（AAD）加密（v2，兼容 v1）
│   │   ├── notify.js           零噪音异常邮件告警（Cloudflare send_email / Resend）
│   │   └── panel-auth.js       面板登录（TOTP / 邮箱 OTP / PBKDF2 / 恢复码 / 会话 / 限流）
│   └── web/ui.js               零依赖图形化控制台、登录页与自定义 404
├── test/                       离线单元测试、线上联调、静态预览与截图生成脚本
├── screenshots/                README 展示用界面截图（演示数据）
├── wrangler.toml               Worker 名称、KV 绑定占位与 Cron 触发器
├── .dev.vars.example           本地开发环境变量示例
├── CHANGELOG.md                语义化版本更新记录
├── CONTRIBUTING.md             开发与贡献指南
└── SECURITY.md                 安全披露策略与自托管加固建议
```

---

## 🔄 CI/CD（GitHub Actions）

本仓库内置两条工作流，Fork 或 Clone 后无需修改代码即可复用：

| 工作流 | 触发方式 | 职责 |
| --- | --- | --- |
| [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) | Push `main` / PR / 手动 | 并行执行 **Test（Node 22 & 24）**、**Build check（wrangler dry-run + 体积预算）**、**Security scan（密钥扫描 + 依赖审计）** |
| [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml) | **仅手动触发**（`workflow_dispatch`） | 校验目标 Commit 的 CI 已全绿 → 检查隐蔽入口守卫 → 注入 KV ID → `wrangler deploy` → 自动探活 |

### CI 四道硬性门槛

1. **双版本测试通过**：Node 22 与 Node 24 下全部离线测试 100% 通过
2. **文档测试数同步**：自动核对 `npm test` 实际通过项数与本 README 声明完全一致
3. **产物构建与体积预算**：`wrangler deploy --dry-run` 成功且未压缩 JS 产物 `< 500 KB`
4. **防密钥泄漏扫描**：拦截 Cloudflare Token、GitHub Token、Resend Key、真实 32 位 KV ID 与个人域名硬编码，并执行 `npm audit --audit-level=high`

### 启用手动部署（3 步）

1. **创建最小权限 Cloudflare API Token**（<https://dash.cloudflare.com/profile/api-tokens> → Create Custom Token）：
   - `Account → Workers Scripts → Edit`
   - `Account → Workers KV Storage → Edit`
2. **在仓库 `Settings → Secrets and variables → Actions` 配置 Secrets**：

| Secret 名 | 必填 | 说明 |
| --- | :---: | --- |
| `CLOUDFLARE_API_TOKEN` | ✅ | 第 1 步生成的最小权限 API Token |
| `CLOUDFLARE_ACCOUNT_ID` | ✅ | Cloudflare 控制台右侧栏显示的 Account ID |
| `KG_KV_NAMESPACE_ID` | ✅ | `KG_KV` 命名空间的 32 位小写十六进制 ID |
| `ACCESS_PREFIX` | 可选 | 若线上实例已开启隐蔽入口则必须配置，供部署前守卫校验 |

3. **手动发布**：进入 `Actions → Deploy → Run workflow` 选择 `main` 分支执行。

> [!NOTE]
> **为什么采用手动部署 + CI 门禁？**
> 改文档或修注释不应自动触发生产发布；但手动不等于跳过测试——`deploy.yml` 会先调用 GitHub API 查验当前 Commit 的 CI 结论，只有 `completed|success` 才允许上线。
> 同时部署前会查询线上是否已配置 `ACCESS_PREFIX`：若线上已启用隐蔽入口但本次缺少该 Secret，工作流会直接拒绝部署，防止误把面板静默暴露到公网。部署完成后自动探活 `/api/status`（`200` / `401` / 隐蔽模式 `404` 均视为健康），失败时输出 Cloudflare 控制台回滚路径。

### 分支保护与依赖策略

- **分支保护（`main`）**：已禁止强推与删除，PR 合并前要求 `Test (Node 22)`、`Test (Node 24)`、`Build check (wrangler dry-run)`、`Security scan` 四项全部通过；未强制必须走 PR，保留个人开发节奏。
- **依赖更新策略**：因 Worker 运行产物**零外部依赖**（`devDependencies` 仅用于开发与测试），已移除 `.github/dependabot.yml` 停用每周版本更新 PR 噪音；需要升级时手动运行 `npm outdated` 评估更新。建议在仓库 `Settings → Code security` 保持开启 **Dependabot security updates** 与 **Secret scanning**，仅在出现真正安全漏洞时接收修复。

---

## ❓ 常见问题

### 登录与账号

<details>
<summary><b>在面板里改过管理口令，忘记后重新 <code>wrangler secret put ADMIN_PASSWORD</code> 还是登不上？</b></summary>

面板内自助修改口令后，新口令的 PBKDF2 哈希会保存在 KV 的 `kg:panel:password` 键中，且优先级高于环境变量。若忘记了修改后的口令，需先删除该 KV 键，才会回退使用环境变量中的 `ADMIN_PASSWORD`：

```bash
npx wrangler kv key delete --namespace-id <你的 KV id> kg:panel:password --remote
```

</details>

<details>
<summary><b>手机验证码登录提示「该手机号绑定了多个账号」（错误码 <code>34175</code>）？</b></summary>

这是酷狗官方限制，单个手机号绑定多个账号时不允许短信验证码登录。请在「添加账号」弹窗中改用 **扫码登录**（手机酷狗概念版 App 扫码确认即可）。

</details>

<details>
<summary><b>扫码后一直显示「等待扫码」或账号显示「登录失效」？</b></summary>

- 二维码有效期仅数分钟，过期后点击「刷新二维码」重新获取；需使用手机**酷狗概念版 App** 扫码并在手机端点击确认。
- 账号显示「登录失效」表示 token 已过期或被顶号，重新扫码 / 验证码登录即可覆盖更新，不会产生重复账号。

</details>

<details>
<summary><b>广告领取显示「该账号无广告领取活动（新账号）」（<code>20028</code>），是出错了吗？能升级成老账号吗？</b></summary>

不是错误。酷狗的「看广告领 VIP」活动仅对部分老账号开放，新账号调用该接口会返回 `20028`，每天仅能通过听歌 + 概念版升级领取。系统会将其识别为账号属性而非失败，并自动标注 `新账号`（老账号会标注 `老账号`）。该资格由酷狗平台决定，本项目无法也不应绕过。

</details>

### 定时执行与续跑

<details>
<summary><b>定时任务没有执行怎么办？</b></summary>

1. 确认账号已勾选「启用」；
2. 签到时间为**北京时间**，Cron 每 5 分钟检查一次，匹配「当日漂移后签到时间 ±5 分钟」窗口；
3. 当天已完成（含手动执行）的账号不会重复执行；
4. 查看「运行日志」或调用 `POST /api/run-scheduled` 排查；
5. 若希望更宽松，可在「设置」中开启「错过签到时间后自动补签」。

</details>

<details>
<summary><b>点了「执行」后出现「待续跑 / 待升级 / 待重试」，或者状态一直停在「执行中」？</b></summary>

- **待续跑 / 待升级 / 待重试**：受单次执行时间预算限制（手动 45 秒 / Cron 2 分钟），8 次广告不会强行在一次请求内跑完；剩余次数或未完成的升级会在后续每 5 分钟的定时任务中自动续跑，无需手动干预。
- **长时间停在「执行中」**：若超过 3 分钟仍为 `running`，说明上次执行被平台中断，界面会自动纠正为失败态并由定时任务重试。

</details>

<details>
<summary><b>听歌领取失败并提示 <code>error_code=30002 GET LOCK FIAL</code> 是什么意思？</b></summary>

这是酷狗服务端的**并发锁竞争**（`FIAL` 为酷狗原文拼写错误，即 `FAIL`），通常发生在手动点击「执行」与定时任务撞车，或手机 App 同时领取时。

本项目已做三层防护：① 同一账号禁止并发执行；② 听歌遇锁竞争自动等待 3 秒重试一次；③ 仍失败则标记 `待重试`，由定时任务当天自动重试（最多 3 次）。通常等待几分钟即可自动恢复。

> 注：`30002` 在广告接口且无 `LOCK` 文案时表示「今日次数已用尽」（正常终态），代码已按错误文案区分处理。

</details>

<details>
<summary><b>为什么默认关闭「执行前设备注册获取 dfid」？</b></summary>

参考项目在签到链路中使用 `dfid = '-'` 即可稳定工作，默认关闭可减少一个可能受风控影响的失败点；如需更贴近真实客户端可在设置页自行开启。

</details>

### 部署与 KV 额度

<details>
<summary><b>免费版 Cloudflare Workers 与 KV 额度够用吗？</b></summary>

完全够用。Cron 触发器在免费版可用；KV 免费额度为读 10 万/天、写/删/列各 1,000/天，按 5 个账号估算每天仅消耗约 55 次写（5.5%）和 650 次读（0.65%）。注意 Cloudflare 控制台网页操作与 `wrangler kv` 命令同样计入额度。

</details>

<details>
<summary><b>迁移原有 KV 数据后账号列表为空？</b></summary>

正式键名为带冒号的 `kg:accounts` / `kg:device` / `kg:settings` / `kg:logs`。若旧数据使用了下划线键名（如 `kg_accounts`），新版代码首次读取时会自动回退并迁移到正式键名，重新部署一次即可生效。可用以下命令核查现有键名：

```bash
npx wrangler kv key list --namespace-id <你的 KV id> --remote
```

</details>

<details>
<summary><b>常见部署报错：403 凭据未配置 / 未绑定 KV / wrangler token 过期 / workers.dev 打不开 / KV 延迟</b></summary>

- **403「服务端未配置登录凭据」**：`.dev.vars` 仅限本地开发生效，线上必须执行 `npx wrangler secret put ADMIN_PASSWORD` 后再部署。
- **提示未绑定 KV**：检查 `wrangler.toml` 中 `binding` 是否严格等于 `KG_KV`（区分大小写）且 `id` 已替换为真实 32 位 ID。
- **`wrangler` 提示 `auth token has expired`**：在交互式终端重新执行 `npx wrangler login`。
- **`*.workers.dev` 打不开**：国内常见 DNS 污染，建议代理访问或绑定自定义域名。
- **改了 KV 但页面还是旧数据**：Cloudflare KV 为最终一致，边缘缓存最长约 60 秒，稍等刷新即可。

</details>

---

## ⚠️ 免责声明

1. 本项目仅供学习与技术研究使用，请勿用于商业用途或任何非法用途。
2. 使用过程中可能产生版权数据，本项目不拥有其所有权，请于 24 小时内清除。
3. 使用本项目所产生的任何直接或间接损失由使用者自行承担。
4. 请遵守当地法律法规以及酷狗音乐的用户协议；音乐平台不易，请支持正版。
5. 若官方认为本项目不妥，可联系删除。

## 🙏 致谢

本分支的上游链条（按时间顺序）及参考项目：

- [luckyyy60/auto-kgvip](https://github.com/luckyyy60/auto-kgvip)：原始项目（MIT）
- [keyinyibeiwu/kgvip-worker](https://github.com/keyinyibeiwu/kgvip-worker)：本仓库直接上游，重做了后台登录与安全（TOTP / 邮箱验证码 / 恢复码 / PBKDF2 / 会话吊销），本分支完整保留
- [fangjingjun/kg-qiandao](https://github.com/fangjingjun/kg-qiandao)：领取流程与部署思路来源
- [MakcRe/KuGouMusicApi](https://github.com/MakcRe/KuGouMusicApi)：酷狗接口与加密算法参考
- [Ebony-Vinyl/EACbot](https://github.com/Ebony-Vinyl/EACbot)：概念版 VIP 领取/升级链路参考实现
- [hoowhoami/EchoMusic](https://github.com/hoowhoami/EchoMusic)：桌面版酷狗概念版客户端推荐

## 📄 License

[MIT](./LICENSE) · 更新记录见 [CHANGELOG.md](./CHANGELOG.md) · 参与贡献见 [CONTRIBUTING.md](./CONTRIBUTING.md) · 安全策略见 [SECURITY.md](./SECURITY.md)

本分支同样以 MIT 协议发布并保留上游版权声明。基于本分支进行二次开发时，请一并保留上述血缘说明。
