# KGVIP Worker Plus

[![CI](https://github.com/Townrain/kgvip-worker-plus/actions/workflows/ci.yml/badge.svg)](https://github.com/Townrain/kgvip-worker-plus/actions/workflows/ci.yml)
[![Deploy](https://github.com/Townrain/kgvip-worker-plus/actions/workflows/deploy.yml/badge.svg)](https://github.com/Townrain/kgvip-worker-plus/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

> 部署在 **Cloudflare Workers** 上的多账号自动签到服务：图形化控制台 · 扫码 / 手机验证码登录 ·
> 酷狗接口的签名与加密（MD5、AES-CBC、RSA、设备指纹）全部用纯 JS 在 Worker 内实现，
> 不依赖任何 Node 运行时与第三方 npm 运行时依赖。
>
> 相比上游，本分支**补齐了「概念版 VIP」这条完整链路**，并加入了签到时间每日随机漂移。

![控制台首页](screenshots/02-dashboard.png)

> ⚠️ 本项目仅供学习与技术研究使用，请勿用于商业用途。音乐平台不易，请支持正版。

---

## 📌 项目说明与血缘

```
luckyyy60/auto-kgvip  (MIT，原始项目)
        ↓
keyinyibeiwu/kgvip-worker  (重做登录与安全，v0.2.1)
        ↓
本仓库 kgvip-worker-plus  (补齐概念版 VIP 链路 + 时间漂移，v0.3.0)
```

本仓库基于 [keyinyibeiwu/kgvip-worker](https://github.com/keyinyibeiwu/kgvip-worker)（MIT），
后者是 [luckyyy60/auto-kgvip](https://github.com/luckyyy60/auto-kgvip)（MIT）的下游分支。
**上游的登录与安全机制（TOTP / 邮箱验证码 / 管理口令 / 恢复码 / 会话 / 限流）全部原样保留。**

### 本分支新增的主要内容

上游只知道「有一个 VIP」，**不知道酷狗把它分成两个独立产品**：

| 产品 | product_type | 说明 |
|---|---|---|
| 概念版 VIP | `svip` | 概念版客户端的会员，权益更高 |
| 畅听版 VIP | `tvip` | 普通畅听会员 |

上游代码用 `busi_vip[0]` 只取数组第一个，而接口实际同时返回两条 —— 取到哪个全凭顺序，
于是**界面上永远看不出概念版有没有领到**。

本分支补齐的能力：

- **概念版领取链路**：`upgrade_vip_reward` 升级接口 + 判定逻辑
- **月度记录查询**：用 `get_month_vip_record` 里今天那一行的 `vip_type` 作为**唯一权威判断依据**
  （`svip` = 今天已是概念版；`tvip` = 只有畅听版，才需要升级）
- **双版本解析修复**：`busi_vip` 按 `product_type` 分别取 svip / tvip，不再取 [0]
- **双版本分别展示**：面板上 `概念版 2026-12-25` / `畅听版 2026-12-26` 两行独立显示
- **签到时间每日随机漂移**：在设定时间基础上每天随机 ±N 分钟（默认 30），
  同一天内恒定（不会让定时任务重复触发）、跨天必变、账号间互相独立、且**绝不跨越午夜**
- **可选隐蔽入口**：配置 `ACCESS_PREFIX` 后只有访问 `/<前缀>` 才能进面板，其余路径一律 404
- **测试**：离线测试 **466 项**（上游 380 项 + 本次新增 80 项），全部不联网

> ⚠️ **重要提醒**：`/youth/*` 接口族必须用**标准 android 签名**（`encryptType: 'android'`），
> 不是概念版客户端的 lite 签名。实测用 lite 签名打 `get_month_vip_record` 会稳定返回
> `{"status":0,"error_code":51002}`。代码里保留了 lite 常量仅供将来接口变更时参考，业务路径不使用。

---

## ✨ 功能特性

| 功能 | 说明 |
| --- | --- |
| 🖥 图形化控制台 | 暗色调扁平化单页 Web UI，零 CDN 依赖，手机浏览器同样可用 |
| 🚫 自定义 404 | 未知路径返回同风格的 404 卡片页（不再暴露默认错误文本），并附 robots.txt |
| 👥 多账号托管 | 账号保存在 Cloudflare KV，可分别设置签到时间、启用/停用 |
| 📱 手机验证码登录 | 页面内直接发送验证码并登录，自动加入托管 |
| 📷 扫码登录 | 页面内展示酷狗官方二维码，手机 App 扫码即完成登录（推荐） |
| 🍪 Cookie 导入 | 支持已有 `token` + `userid` 直接导入，导入时自动校验 |
| 🏷 新老账号识别 | 按接口返回自动判定并标记「老账号（有广告领取活动）/ 新账号」，首页附说明 |
| ⏳ 加载状态反馈 | 登录、发验证码、执行、续期、扫码等待等操作均有转圈动画 |
| ⏰ 定时自动签到 | Cron 每 5 分钟检查一次，按账号设定时间自动领取 |
| 🎁 完整领取流程 | 听歌领取 + 广告领取（默认 8 次）+ VIP 到期时间回写 |
| 🔄 token 自动续期 | 每周日自动刷新一次 token，也支持手动续期 |
| 🔐 登录与安全 | TOTP 验证器 / 邮箱验证码 / 管理口令 三种登录 + 一次性恢复码 + `SECRET_KEY` 加密 KV 中的 token |
| 📜 运行日志 | 保留最近 100 条执行记录与分步明细，便于排查 |
| 💰 额度友好 | 针对 KV 免费额度优化写操作：5 个账号约 55 次写/天（上限 1000） |

---

## 🚀 部署步骤

### 0. 前置条件

- 一个 Cloudflare 账号（免费版即可，无需绑卡）
- 本机 Node.js **22+**（Wrangler 4 要求 `node >= 22`）

```bash
git clone https://github.com/keyinyibeiwu/kgvip-worker.git kg-qiandao-worker
cd kg-qiandao-worker
npm install
```

### 1. 创建 KV 命名空间

```bash
npx wrangler kv namespace create KG_KV
```

命令会输出一段配置，把其中的 `id` 复制到 `wrangler.toml`：

```toml
[[kv_namespaces]]
binding = "KG_KV"
id = "这里替换成上一步输出的 id"
```

> `wrangler.toml` 中预置的是占位 id，**必须替换成你自己账号下的 id**，否则部署会报找不到命名空间。
> 绑定名要保持 `KG_KV`（区分大小写），写错会提示未绑定。

### 2. 配置管理口令与加密密钥

控制台和全部接口都需要 `ADMIN_PASSWORD`，未配置时接口会直接返回 403：

```bash
npx wrangler secret put ADMIN_PASSWORD  # 必须：管理口令（至少 8 位，首次登录用它）
npx wrangler secret put SECRET_KEY      # 强烈建议：用于加密 KV 里的 token 与 TOTP 密钥（未配置时 token 以明文保存）
npx wrangler secret put RESEND_API_KEY  # 可选：配置后才能用邮箱验证码登录（Resend，免费 100 封/天）
# npx wrangler secret put EMAIL_FROM    # 可选：Resend 发件人（默认 onboarding@resend.dev 仅限发往注册 Resend 的本人邮箱）
# npx wrangler secret put EMAIL_TO      # 可选：默认收码邮箱（也可在登录后于面板「设置」里填写）
# npx wrangler secret put ACCESS_PREFIX # 可选：隐藏入口前缀，配置后只能通过 /<前缀> 访问面板
```

> **关于 `ACCESS_PREFIX`（可选）**：配置一串足够随机的字符（例如 12 位）后，
> 裸域名及任何不带该前缀的路径都会返回一个不含任何关键词的 404 页，
> 只有访问 `https://<你的域名>/<那串字符>` 才能进入面板。**不配置则此功能关闭**，
> 根路径直接进入登录页，行为与上游一致。

> `SECRET_KEY` 一旦设置就不要再修改，否则已保存的 token 无法解密（此时页面会提示 token 失效，需要重新登录）。
> 建议仅用于**个人自建自用**（1~10 个账号最佳），不要把同一个部署实例公开给陌生人共用——所有账号共享同一份设备指纹（`kg:device`），多人共用容易触发平台风控。
> 如需进一步加固，可在 Cloudflare 控制台为 `/api/auth/login/*` 配置免费 WAF 限流规则（Rate Limiting），配合代码内建的 IP 失败锁定防止分布式爆破或刷发邮件。

### 3. 部署

```bash
npx wrangler deploy
```

部署成功后会输出形如 `https://kg-qiandao-worker.<你的子域>.workers.dev` 的地址，浏览器打开即可。

定时触发器已经在 `wrangler.toml` 中声明，部署后自动生效：

```toml
[triggers]
crons = ["*/5 * * * *"]
```

> `workers.dev` 域名在国内常被 DNS 污染，打不开的话可以用代理访问，或在 Cloudflare 给 Worker 绑定
> 自定义域名（**Worker → 设置 → 域和路由 → 添加自定义域**）。

### 4. 开始使用

1. 打开 Worker 地址，用上一步设置的 `ADMIN_PASSWORD` 进入控制台。
2. 建议立刻进「设置 → 登录与安全」：绑定 TOTP 验证器、生成 10 组恢复码、按需填写收码邮箱。
   之后登录页默认就是验证器验证码，口令入口折叠在「其他方式」里。
3. 点击「添加账号」，任选一种方式：
   - **扫码登录（推荐）**：点击「获取登录二维码」，用手机酷狗概念版 App 扫码并在手机上确认。
   - **手机验证码**：输入手机号 → 获取验证码 → 填验证码 → 登录。
   - **Cookie 导入**：填入已有的 `userid` 与 `token`。
3. 在账号列表里调整每日签到时间（北京时间），到点后 Worker 会自动执行。
4. 想立刻验证效果，点该账号的「执行」按钮，约 1~4 分钟后刷新查看结果。

---

## 📸 界面预览

**登录页**

![登录页](screenshots/01-login.png)

**账号列表（控制台首页）**

![控制台首页](screenshots/02-dashboard.png)

**扫码登录（推荐）** —— 用手机酷狗概念版 App 扫码确认，不受手机号绑定数量限制。

![扫码登录](screenshots/03-qr-login.png)

**手机验证码登录**

![手机验证码登录](screenshots/04-sms-login.png)

**运行日志** —— 每一步的成功与失败原因都记录下来，失败会带酷狗返回的原始错误信息。

![运行日志](screenshots/05-logs.png)

**全局设置**

![全局设置](screenshots/06-settings.png)

**自定义 404**

![自定义 404](screenshots/07-404.png)

---

## 🧭 控制台说明

- **首页说明**：账号列表上方固定展示两块说明，避免反复踩坑：
  - **新账号 / 老账号**：老账号拥有「看广告领 VIP」活动，除听歌外每天还能靠广告额外领取；新账号没有该活动（广告接口返回 `20028`），每天只能靠听歌领取。系统按接口实际返回自动判定，并在账号名旁标记 `老账号` / `新账号` / `类型未知`，无需手动设置。
  - **一个手机号绑定多个账号无法登录**：酷狗官方限制（错误码 `34175`），这种情况请改用扫码登录。
  - **酷狗概念版客户端**：桌面版推荐 [EchoMusic](https://github.com/hoowhoami/EchoMusic)，手机版推荐 2.4.5 版本。
- **账号列表**：账号名 + 类型标记 + 登录来源、UID、**概念版 / 畅听版到期时间分别展示**、签到时间（含「今日实际执行时间」）、状态、最近执行结果、启用开关。
  - `执行`：立即执行一次领取流程，**页面会等待并直接显示本次结果**（受时间预算约束，约 45 秒内返回）。
    广告若未领完，账号会标记 `待续跑`，剩余次数由后续定时任务自动继续，无需人工干预。
  - `日志`：展开该账号最近一次的分步执行明细。
  - `续期`：手动刷新 token。
  - `删除`：移除账号。
- **运行日志**：最近 100 条执行记录（定时 / 手动 / 续期），含每一步的成功与失败原因。
- **加载反馈**：登录校验、发送验证码、登录、执行、续期、清空日志、二维码获取与等待扫码等操作都会显示转圈动画。
- **时间修改**：账号列表和全局设置里的签到时间都不会自动保存 —— 改动后「确认」按钮才会变成**绿色**可点，点击才提交（输入框内按回车等效）。
- **登录页**：白色 K logo + 「酷狗概念版自动签到」，与 404 页同一套卡片视觉；点「退出」会清除本机口令并回到登录页。
- **设置**：

  | 设置项 | 默认 | 说明 |
  | --- | --- | --- |
  | 新账号默认签到时间 | `01:15` | 北京时间，24 小时制；修改后点「确认」保存 |
| 签到时间每日随机漂移 | `30` | ±分钟。每天随机偏移、同一天内恒定、绝不跨午夜；填 `0` 关闭 |
  | 每日广告领取次数 | `8` | 对应酷狗「看广告领 VIP」上限，`0` 表示只做听歌领取 |
  | 广告领取间隔 | `30` 秒 | 每次广告领取之间的等待时间，调小可加快执行 |
  | 每周日自动刷新 token | 开 | 与参考项目行为一致 |
  | 错过时间自动补签 | 关 | 开启后，当天错过签到时间的账号会在下次 Cron 时补跑（每天最多 3 次） |
  | 执行前设备注册获取 dfid | 关 | 更接近真实客户端，但与参考项目默认行为不同，可能引入额外失败点 |

> 为什么一次执行不把 8 次广告全领完？因为 8 次 × 30 秒间隔 ≈ 3.5 分钟，远超 HTTP 请求与
> `ctx.waitUntil` 的后台存活时限；强行一次跑完会被平台中断，账号就会永远停在「执行中」。
> 现在单次执行有时限，领不完的部分由每 5 分钟一次的定时任务自动续跑，直到领满或返回「次数已用尽」。

### 定时任务怎么工作

- Cron 每 5 分钟触发一次，判断「谁到了签到时间且当天还没执行过」，签到时间允许 ±5 分钟误差。
- 单次执行有时间上限（定时 2 分钟 / 手动 45 秒），8 次广告会被拆成多次执行自动续跑。
- 同一天最多自动重试 3 次，另有每天执行总次数上限兜底防止无休止重试。
- 开启「错过签到时间后自动补签」后，过了签到时间的账号会在后续 Cron 补跑。
- 每周日刷新 token 只执行一次（用 `lastRefreshDate` 去重），不会每个 Cron 周期重复刷新。

---

## 🔌 接口一览

除 `GET /api/status` 外，所有接口都需要携带登录凭据，支持两种方式：
`Authorization: Bearer <token>` 或 `X-Admin-Token: <token>`。

> 出于安全考虑**不再支持** `?token=` 查询串——它会进入访问日志与浏览器 Referer。
> 凭据可以是管理口令，也可以是验证码登录后签发的 48 位会话令牌。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/` | 控制台页面 |
| GET | `/robots.txt` | 禁止搜索引擎抓取 |
| GET | `/favicon.ico` | 空响应（图标已内联在页面中） |
| ANY | 其它路径 | 自定义 404 页面（HTTP 404） |
| GET | `/api/status` | 服务状态 / 是否已鉴权（公开） |
| GET | `/api/accounts` | 账号列表 |
| POST | `/api/accounts` | 新增/更新账号（Cookie 导入，导入时校验 token） |
| PATCH | `/api/accounts/:id` | 修改签到时间 / 启用状态 / 备注 |
| DELETE | `/api/accounts/:id` | 删除账号 |
| POST | `/api/accounts/:id/run` | 立即执行该账号 |
| POST | `/api/accounts/:id/refresh-token` | 手动刷新 token |
| POST | `/api/accounts/run-all` | 执行全部启用账号 |
| POST | `/api/auth/sms/send` | 发送手机验证码 |
| POST | `/api/auth/sms/login` | 手机验证码登录并加入托管 |
| GET | `/api/auth/qr/create` | 获取登录二维码 |
| GET | `/api/auth/qr/check?key=` | 轮询二维码状态（`4` = 登录成功） |
| GET/POST | `/api/settings` | 读取 / 更新全局设置 |
| GET/DELETE | `/api/logs` | 读取 / 清空日志 |
| POST | `/api/refresh-tokens` | 刷新全部账号 token |
| POST | `/api/run-scheduled` | 手动触发一次定时检查（调试用） |

---

## 🛠 本地开发

```bash
cp .dev.vars.example .dev.vars   # 本地变量（已被 .gitignore 忽略）
npm run dev                      # 默认 http://127.0.0.1:8787
```

本地开发使用 miniflare 的本地 KV，数据位于 `.wrangler/state`，删除该目录即可清空全部账号。

### 测试与预览

```bash
npm test          # 加密/KV/调度/签到流程/前端渲染/面板登录（离线）
npm run test:live # 联调酷狗线上接口（二维码获取、状态轮询等，需要联网）

node test/preview.mjs          # 生成注入了演示数据的静态页面，浏览器直接打开看 UI
open /tmp/kg-preview.html

node test/screenshots.mjs      # 重新生成 screenshots/ 下的展示截图（需要本机 Chrome）
```

- `test/run.mjs`：把本项目的纯 JS 加密实现与参考项目所用的 `crypto-js` / `node-forge` / `big-integer`
  逐项比对，覆盖 MD5、AES-CBC（默认/显式 key、歌单模式）、RSA（原始模幂 + PKCS#1 v1.5）、
  各类接口签名与设备 MID。
- `test/store.mjs`：KV 数据层——token 加密落盘、更换 `SECRET_KEY` 不清空数据、账号去重、对外脱敏、设置边界、
  历史下划线键名自动迁移、设备指纹不重复写回。
- `test/schedule.mjs`：北京时间换算、±5 分钟窗口匹配、跨零点环绕、补签判定。
- `test/checkin.mjs`：注入假接口跑完整签到流程——时间预算切分、`pendingAds` 续跑标记、
  新老账号判定、token 失效、落库状态、定时任务自动续跑、中断状态自愈、
  **并发锁竞争（30002 GET LOCK FAIL）的重试与同账号并发保护**，以及 **KV 写操作次数受控**。
- `test/ui.mjs`：用 jsdom 真实加载控制台页面，验证暗色扁平化样式、加载动画、登录鉴权、
  新老账号标记、说明面板、添加账号弹窗、日志/设置页签，以及**自定义 404 页面与 robots.txt**。
- `test/preview.mjs`：生成带演示数据的静态预览页（无需启动 Worker、无需登录）。
  支持三种模式：`console`（默认，控制台）、`login`（登录页）、`404`（错误页）：

  ```bash
  node test/preview.mjs /tmp/kg-login.html login
  node test/preview.mjs /tmp/kg-404.html 404
  ```

### 目录结构

```
src/
├── index.js            Worker 入口：路由 + 鉴权 + 定时任务
├── tasks.js            签到编排、批量执行、定时匹配、token 续期
├── store.js            KV 读写（账号/设备/设置/日志）与字段加解密
├── api/
│   ├── auth.js         验证码、手机登录、扫码登录、token 续期、设备注册
│   └── checkin.js      用户信息、听歌领取、广告领取、VIP 详情
├── lib/
│   ├── md5.js          纯 JS MD5
│   ├── aes-core.js     纯 JS AES + CBC + PKCS7
│   ├── aes.js          酷狗风格的 AES 封装
│   ├── rsa.js          RSA 原始模幂 + PKCS#1 v1.5
│   ├── sign.js         全部接口签名算法
│   ├── device.js       设备指纹
│   ├── request.js      请求组装（默认参数、签名、响应解析）
│   ├── secure.js       KV 敏感字段 AES-GCM 加密
│   └── bytes.js        编码工具
└── web/ui.js           图形化控制台页面

wrangler.toml           Worker 名称、KV 绑定、Cron 触发器
test/                   测试、预览页与截图工具
```

---

## 🔄 CI/CD（GitHub Actions）

本仓库自带两条 workflow，**fork 或 clone 后无需改代码即可用**。

### 工作流一览

| 文件 | 触发时机 | 做什么 |
|---|---|---|
| `.github/workflows/ci.yml` | push 到 main / PR / 手动 | 三个并行任务：**测试**（Node 22+24 双版本矩阵）、**构建校验**（wrangler dry-run + 体积预算）、**安全扫描**（密钥泄漏 + 依赖审计） |
| `.github/workflows/deploy.yml` | **仅手动**（Actions 页面点 Run workflow） | 校验该 commit 的 CI 已通过 → 注入 KV id → `wrangler deploy` → 探活 → 失败时输出回滚提示 |

### CI 的四个硬性门槛

1. **全部 466 项离线测试通过**（Node 22 与 24 各跑一遍）
2. **测试数量与 README 一致** —— 防止有人删测试却不更新文档
3. **wrangler 能成功打包**，且产物 **< 500 KB**（防止误引入大依赖）
4. **无密钥泄漏** —— 扫描 CF Token / GitHub Token / Resend Key / 真实 KV id / 个人域名

### 启用手动部署（3 步）

**第 1 步：创建 Cloudflare API Token**

打开 <https://dash.cloudflare.com/profile/api-tokens> → Create Token → 自定义模板，权限设为：

| 范围 | 权限 |
|---|---|
| Account → Workers Scripts | Edit |
| Account → Workers KV Storage | Edit |

> 不要用 "Edit Cloudflare Workers" 模板的完整权限，上面两项就够。

**第 2 步：在仓库里配置 4 个 Secrets**

`Settings → Secrets and variables → Actions → New repository secret`：

| Secret 名 | 必填 | 值 |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | ✅ | 第 1 步生成的 token |
| `CLOUDFLARE_ACCOUNT_ID` | ✅ | Cloudflare 控制台右侧栏的 Account ID |
| `KG_KV_NAMESPACE_ID` | ✅ | 你的 KV 命名空间 id（`npx wrangler kv namespace create KG_KV` 的输出） |
| `ACCESS_PREFIX` | 可选 | 用了隐蔽入口才需要填；见下面的「部署前的安全检查」 |

**第 3 步：手动触发部署**

`Actions` → 左侧选 `Deploy` → 右侧 `Run workflow` → 选择分支 `main` → 运行。

> **为什么不做成 push 自动部署？**
> 改个 README、修个 typo 也会触发一次生产发布，没有必要。手动触发把「什么时候上线」的决定权留给你。
> 但**手动 ≠ 跳过测试**：workflow 会先查这个 commit 的 CI 结论，必须是 `completed|success` 才继续，
> 否则直接拒绝（CI 还在跑 / 失败 / 根本没跑过，都会被拦下）。

### 部署后的行为

- 自动做一次**探活**：请求 `/api/status`，接受 `200`（正常）、`404`（配了 `ACCESS_PREFIX` 时裸域名就该 404）、`401`（鉴权生效）三种健康状态
- 部署摘要里会写出**部署地址与对应 commit**
- 失败时输出 Cloudflare 控制台的回滚路径

### 部署前的安全检查

deploy workflow 里有一道守卫，专门防「隐蔽入口被静默关闭」：

代码逻辑是「没配置 `ACCESS_PREFIX` 就关闭隐蔽入口」——这对别人 clone 下来直接用是合理的，
但对**已经启用了防护**的实例，如果这个 secret 意外丢失，下一次部署就会让面板重新暴露到公网，
而且是静默发生的，你不会察觉。

所以部署前会先查一次线上是否已有该 secret：

| 线上已有 | 本次配置 | 结果 |
|---|---|---|
| ✅ | ✅ | 正常部署 |
| ✅ | ❌ | **拒绝部署**，提示先补 secret |
| ❌ | — | 允许（本来就没开这层防护） |

### 手动部署也有测试门槛

虽然是手动触发，但部署前会调用 GitHub API 查该 commit 的 CI 结论：

| CI 状态 | 结果 |
|---|---|
| `completed` + `success` | ✅ 继续部署 |
| `completed` + `failure` / `cancelled` | ❌ 拒绝，提示 CI 未通过 |
| `in_progress` / `queued` | ❌ 拒绝，提示等 CI 跑完 |
| 查不到该 commit 的 CI 记录 | ❌ 拒绝，提示先等 CI |

这样即使你刚 push 完就手快点了部署，也不会把未测试的代码推上去。

### 分支保护

`main` 已开启分支保护，防止误操作毁掉主干：

| 规则 | 状态 | 作用 |
|---|---|---|
| 禁止强推 | ✅ | 防止 `git push --force` 覆盖历史 |
| 禁止删除 | ✅ | 防止误删 `main` |
| 必需状态检查 | ✅ | PR 合并前 4 项 CI 必须全绿 |
| 不强制走 PR | — | 仍可直接 push 到 `main`（不打断个人开发节奏） |
| 不锁定管理员 | — | owner 遇到特殊情况仍可干预，不会把自己永久锁死 |

必需检查精确匹配这 4 个 job 名称：

```
Test (Node 22)
Test (Node 24)
Build check (wrangler dry-run)
Security scan
```

实测验证：

```
强推改写历史  → remote: error: GH006: Cannot force-push to this branch   ✓ 拒绝
删除 main     → remote: refusing to delete the current branch            ✓ 拒绝
PR 合并（CI 未跑完）→ mergeStateStatus: BLOCKED                          ✓ 阻塞
PR 合并（CI 全绿）  → mergeStateStatus: CLEAN                            ✓ 放行
```

> 想改成「必须走 PR」的严格模式，在 `Settings → Branches` 里勾上
> `Require a pull request before merging` 即可。

### 本地复现 CI

```bash
npm ci --ignore-scripts          # CI 用的是 ci 而不是 install（严格按 lockfile）
npm test                         # 466 项
npx wrangler deploy --dry-run    # 构建校验
```

### 依赖更新

`.github/dependabot.yml` 已配置：npm 依赖每周一检查、GitHub Actions 每月检查。
开发依赖的 minor/patch 会合并成一个 PR，减少噪音。

---

## ❓ 常见问题

**Q：在面板里修改过管理口令，忘记后重新 `wrangler secret put ADMIN_PASSWORD` 为什么还是登不上？**
在面板里自助改口令后，新口令的哈希会保存在 KV 的 `kg:panel:password` 键中且优先级高于环境变量。
若忘记了改后的口令，需要先在 Cloudflare KV 控制台（或执行 `npx wrangler kv key delete --namespace-id <你的 KV id> kg:panel:password --remote`）删除该键，才会回退使用环境变量里的 `ADMIN_PASSWORD`。

**Q：手机验证码登录提示「该手机号绑定了多个账号」？**
酷狗官方限制（错误码 `34175`），一个手机号绑定多个账号时无法用验证码登录，请改用**扫码登录**。

**Q：扫码后一直显示「等待扫码」？**
二维码有效期只有几分钟，超时后页面会提示「二维码已过期」，点「刷新二维码」重新获取即可；
另外必须用手机酷狗概念版 App 扫码，并在手机上点击确认。

**Q：账号显示「登录失效」？**
token 过期或被顶号。重新扫码/验证码登录即可（同一账号会自动覆盖更新，不会重复添加）。

**Q：`wrangler` 报 `auth token has expired and could not be refreshed`？**
OAuth 凭证过期，非交互环境无法自行刷新。在**交互式终端**重新执行 `npx wrangler login` 即可。

**Q：定时任务没有执行？**
1. 确认账号处于「启用」状态；
2. 签到时间使用**北京时间**，Cron 每 5 分钟匹配一次，允许 ±5 分钟误差；
3. 当天已执行过（包含手动执行）的账号不会重复执行；
4. 可在「运行日志」查看是否有对应记录，或调用 `POST /api/run-scheduled` 手动触发排查；
5. 想更宽松可在设置里开启「错过签到时间后自动补签」。

**Q：广告领取显示「今日次数已用尽」？**
属于正常情况，说明当天 VIP 已领满。

**Q：广告领取显示「该账号无广告领取活动（新账号）」，是出错了吗？**
不是。这是**账号本身的差异**：酷狗的这个「看广告领 VIP」活动只对老账号开放，新账号调用广告接口会返回
`20028`。系统把它识别为账号属性而非执行失败，并自动把该账号标记为 `新账号`（账号名旁可见）。这类账号
每天只能靠听歌领取，属于平台规则，无法绕过。
对照：老账号调用同一接口会返回 `30002`（今日次数已用尽）或直接领取成功，两种都会被标记为 `老账号`。

**Q：能不能把新账号「升级」成老账号？**
这由酷狗的活动资格决定，本项目无法也不应绕过。可以在酷狗 App 的「活动中心 → 天天签到领 VIP」确认该账号
是否有此活动入口。

**Q：点了「执行」，状态显示「待续跑」是什么意思？**
说明本次时间预算内没能把广告次数全部领完，剩余次数会在下一次定时任务（每 5 分钟）自动继续，
不需要你再点一次。这是为了避免长时间执行被平台中断导致状态卡死，属于正常行为。

**Q：听歌领取失败，提示 `error_code=30002 GET LOCK FIAL` 是什么意思？**
这是酷狗的**并发锁竞争**错误（`FIAL` 是酷狗原文拼写错误，实为 `FAIL`）：服务端没能拿到该账号的操作锁，
说明**同一个账号在同一时刻被发起了多次领取请求**。常见原因：

- 手动点了「执行」，同时定时任务也在跑这个账号；
- 在手机 App 上和其他设备同时领取；
- 上一次执行还没结束就又点了一次。

本项目已做三层处理：① 同一账号禁止并发执行（正在执行时会直接跳过并提示）；② 听歌遇到锁竞争会
等待 3 秒自动重试一次；③ 仍然失败则标记 `待重试`，由定时任务在当天继续重试（最多 3 次）。
**遇到这个提示不需要手动做什么**，稍等几分钟会自动恢复。

> 注意：`30002` 是通用错误码，含义随接口不同——在**广告**接口上表示「今日次数已用尽」（正常终态），
> 在**听歌**接口上表示「获取锁失败」（临时错误）。本项目按错误文案区分处理，不会把锁冲突误判成领满。

**Q：账号一直显示「执行中」不动？**
正常执行最多持续约 2 分钟（定时任务）或 45 秒（手动执行）。若超过 3 分钟仍显示「执行中」，
说明上一次执行被平台中断，界面会自动把它纠正为「失败」并提示，随后定时任务会重新执行，无需手动处理。

**Q：为什么默认关闭「设备注册获取 dfid」？**
参考项目签到流程中 dfid 取值为 `-` 且工作正常，因此默认保持一致，减少一个可能失败的风控环节。

**Q：免费版 Worker 够用吗？**
够用。Cron 触发器免费版可用，KV 免费额度对个人多账号场景绰绰有余。

KV 免费额度是**读 10 万/天、写/删/列出各 1000/天**。本项目对「写」做了专门优化：

| 场景 | 旧实现 | 现在 |
| --- | --- | --- |
| 一次完整签到（11 个步骤） | 约 14 次写 | **3~5 次写**（running + 结果 + 日志，中间进度最多 2 次） |
| 周日自动刷新 token | 一整天每 5 分钟刷一次（约 288 次写） | **当天只刷 1 次** |
| 设备指纹读取（含二维码轮询） | 可能每次读都写回 | 只在缺字段时写一次 |

按 5 个账号估算：日常写操作约 **55 次/天**（占 5.5%）、读操作约 **650 次/天**（占 0.65%），
远低于上限；代码里也没有任何 `list` 调用。

> 注意：**Cloudflare 控制台和 wrangler 的操作同样计入额度**，KV 页面每次刷新/搜索都会产生 list 请求。
> 另外 Cron 每次空转只消耗 2 次读，不会产生写。

**Q：迁移/导入原有 KV 数据后，账号列表却是空的？**
先确认键名。正式键名是 `kg:accounts`（**冒号**），早期版本和「按导出文件名导入」的场景会写成
`kg_accounts`（下划线），两者不通用。检查命令：

```bash
npx wrangler kv key list --namespace-id <你的 KV id> --remote
```

若列出的是下划线键名，当前版本的代码会自动回退读取并迁移到正式键名，重新部署一次即可；
也可以手动把值复制到 `kg:accounts` / `kg:device` / `kg:settings` / `kg:logs`。

**Q：接口返回 403「服务端未配置登录凭据」？**
说明没有执行 `npx wrangler secret put ADMIN_PASSWORD`（`.dev.vars` 只在本地开发时生效，不会部署到线上）。
设置后需要 `npm run deploy` 重新部署一次。

**Q：部署后仍提示未绑定 KV？**
检查 `wrangler.toml` 里的绑定名是否**严格等于** `KG_KV`（区分大小写），改好后重新 `npm run deploy`。

**Q：`workers.dev` 地址打不开？**
`*.workers.dev` 在国内常被 DNS 污染。用代理访问，或在 Cloudflare 给 Worker 绑定自定义域名
（**Worker → 设置 → 域和路由 → 添加自定义域**）。

**Q：改了 KV 数据但页面还是旧的？**
KV 是**最终一致**的，边缘缓存最长约 60 秒。等一分钟再刷新，或重新部署一次。

---

## ⚠️ 免责声明

1. 本项目仅供学习与技术研究使用，请勿用于商业用途或任何非法用途。
2. 使用过程中可能产生版权数据，本项目不拥有其所有权，请于 24 小时内清除。
3. 使用本项目所产生的任何直接或间接损失由使用者自行承担。
4. 请遵守当地法律法规以及酷狗音乐的用户协议；音乐平台不易，请支持正版。
5. 若官方认为本项目不妥，可联系删除。

## 🙏 致谢

本分支的上游链条（按时间顺序）：

- [luckyyy60/auto-kgvip](https://github.com/luckyyy60/auto-kgvip)：原始项目（MIT）
- [keyinyibeiwu/kgvip-worker](https://github.com/keyinyibeiwu/kgvip-worker)：本仓库的直接上游，
  重做了后台登录与安全（TOTP / 邮箱验证码 / 恢复码 / PBKDF2 / 会话吊销），本分支完整保留了这些工作
- [fangjingjun/kg-qiandao](https://github.com/fangjingjun/kg-qiandao)：领取流程与部署思路来源
- [MakcRe/KuGouMusicApi](https://github.com/MakcRe/KuGouMusicApi)：酷狗接口与加密算法参考
- [Ebony-Vinyl/EACbot](https://github.com/Ebony-Vinyl/EACbot)：概念版 VIP 领取/升级链路的参考实现
- [hoowhoami/EchoMusic](https://github.com/hoowhoami/EchoMusic)：桌面版客户端推荐

## 📄 License

[MIT](./LICENSE)

本分支同样以 MIT 发布，保留上游的版权声明。若你要基于本分支二次开发，请一并保留上述血缘说明。