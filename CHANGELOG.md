# 更新记录

遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## v0.4.1

v0.4.0 代码审查后的稳定性、安全与边界修复（零破坏性变更，完全兼容现有 KV 数据与部署流程）

### 修复

- **区分网络超时与 `token_invalid`（防止误锁定与误告警）**：`kugouRequest()` 捕获超时/网络异常或上游 HTTP 5xx 非业务报错（含 HTML 与无 `error_code`/`errcode` 的 JSON 网关错误）时标记 `networkError: true` 并校验 `response.ok`；`performCheckin()` 遇到传输层故障时按可重试失败处理，不再误判 `token_invalid`、不再跳过当天重试、不再误发失效邮件；自动续期成功但二次校验超时时仍持久化新 token
- **保留既有双版本 VIP 有效期**：早期网络失败、超时或 `fetchVipDetail` 异常时不再将已有 `svipActive` / `tvipActive` / `svipEndTime` / `tvipEndTime` 清空
- **修复 `/api/status` 鉴权无 IP 锁定与前端陈旧令牌循环**：携带 `Authorization` / `X-Admin-Token` 请求 `/api/status` 接入 `isLockedOut` 与 `bumpFailure`，消除绕过登录接口无限爆破口令及 PBKDF2 CPU 放大的风险；前端 `loadStatus()` 收到 `authenticated: false` 时自动清理 `localStorage` 中残留的过期令牌，避免反复刷新触发限流
- **隐蔽入口 `ACCESS_PREFIX` 真正采用常数时间比较**：路径前缀与 Cookie 均改为 `timingSafeEqual`，并统一使用 `encodeURIComponent` 编码匹配（修复含 `+` 等字符时回种 Cookie 失效的问题）
- **密码学与校验边界收口**：加椒 PBKDF2 在 `SECRET_KEY` 缺失时 Fail-Closed；`decryptSecret` 拒绝多余分段的畸形 `v2:` 密文；修复恢复码格式报错提示拼写（`XXXX-XXXX`）
- **账号状态与调度细节修复**：重新登录覆盖账号（`upsertAccount`）与手动续期（`POST /api/accounts/:id/refresh-token`）自动重置旧的 `lastAlertType` / 失败计数 / 失效态；仅在登录真正成功（`result.ok && !result.tokenInvalid`）时才清除 `token_invalid` 告警态，防止失效账号遇瞬时超时后触发重复发信；`handleScheduled` 跳过对已标记 `deferredDate` 账号的重复 KV 写入，并将周日 token 批量刷新安排在空闲 Cron 轮次执行以避免叠加撞上 50 子请求上限
- **面板与可观测性优化**：`/api/status` 暴露 `alertEmailConfigured`，仅配置 Cloudflare 原生 `[[send_email]]` 时设置页不再误报「服务端未配置发信服务」；`wrangler.toml` 开启 `[observability]` 统一配置、`redact_query_string = true`（防出站 URL 查询串凭据落入日志/追踪）与 5% 低采样 `[observability.traces]`；更新 `SECURITY.md`、Issue 模板、`.dev.vars.example` 与 `README.md`
- **回归测试**：离线测试 543 → **585** 项（补齐超时/5xx 网关故障、失效账号遇超时防重复告警、`/api/status` 限流与前端过期令牌清理、手动续期恢复、加椒 Fail-Closed、畸形密文、`ACCESS_PREFIX` 编码与周日空闲刷新等 42 项回归用例）

## v0.4.0

稳定性、安全与运维告警全面加固（零破坏性变更，完全兼容现有 KV 数据与部署方式）

### 性能与密码学加固（适配 Workers Free 10 ms CPU 红线）

- **消除会话鉴权的 PBKDF2 CPU 炸弹**：`isAuthenticated()` 改为优先走轻量 KV 校验 48 位十六进制会话令牌，未命中才回退口令校验；退出登录接口直接按会话格式删除，不再二次执行 `verifyPassword()`，把 PBKDF2 从 99.9% 的日常请求与 2 秒/30 秒轮询中彻底移出
- **PBKDF2 迭代与 Pepper 优化**：新设置的面板口令改为 `25,000` 轮 PBKDF2-SHA256 + `SECRET_KEY` 服务端 pepper（稳守 Workers Free 10 ms CPU 预算），完全向后兼容读取历史 `100,000` 轮及更早 SHA-256 口令哈希
- **KV 凭据升级 `v2:` HKDF + AES-256-GCM + AAD 信封**：账号 `token` / `vipToken` 与 TOTP 密钥按各自上下文派生独立子密钥并绑定 AAD，从密码学层面阻断跨账号/跨字段密文替换；完全向后兼容读取历史 `v1:` 密文并在写入时无感升级

### 协议稳定性与配额保护

- **全链路出站 `fetch()` 超时保护**：`kugouRequest`、Resend 验证码发信与告警发信统一挂载 `AbortSignal.timeout(10000)`，超时返回清晰提示，防止单条挂起连接拖死单次执行
- **Token 失效单次自动续期自救**：`fetchUserDetail` 判失效时自动尝试单次受控 `loginByToken` 刷新，成功则回写新 token 并继续签到，仍失败才标为 `token_invalid`
- **Cron 单轮 3 账号限流与无损延后**：`handleScheduled` 优先调度续跑/延后账号且单轮最多派发 3 个账号（超出部分写入 `deferredDate` 由 5 分钟后的下一轮 Cron 接力，即使未开补签也不漏签），避免撞上 Free 计划 50 次外部 `fetch()` 上限

### 零噪音异常邮件告警与工程微调

- **新增 `src/lib/notify.js` 异常告警模块**：日常成功零打扰，仅在 `token_invalid`（状态转换去重）、当日失败重试耗尽（同日去重）或概念版 VIP 剩余不足 48 小时且当日未领到（同日去重）时发信；优先支持 Cloudflare Workers Free 原生 `[[send_email]]`（零外部子请求消耗），自动回退复用 `RESEND_API_KEY` + 面板收码邮箱
- **设置页与配置更新**：全局设置新增「异常邮件告警」开关（默认开启，未配发信通道时静默跳过）；`wrangler.toml` 升级 `compatibility_date` 至 `2026-12-01`，开启轻量 `[observability.logs]`（关闭 `invocation_logs` 降噪）并补充 `[[send_email]]` 示例注释
- **测试**：离线测试 481 → **543** 项（新增 `test/notify.mjs` 29 项，并在 `store` / `panel-auth` / `api` / `checkin` / `ui` 补齐 33 项回归测试）

## v0.3.1

Bug 修复 + 仓库工程化与文档修缮

### 修复

- **设置接口保存 `timeDriftMinutes`**：`POST /api/settings` 白名单漏掉了 `timeDriftMinutes`，导致面板里修改「签到时间每日随机漂移」后点保存不会生效。现已补入白名单，并补充 API 回归测试（`test/api.mjs`）
- **同步运行时版本号**：`src/index.js` 中 `/api/status` 返回的 `version` 从 `0.2.1` 同步更新为与 `package.json` 一致，并纳入离线测试校验
- **概念版待升级状态标记**：账号存在 `pendingConcept` 时在账号列表中展示 `待升级` 标签，与 `待重试` / `待续跑` 保持一致
- **清理失效的 Dependabot 配置**：此前 `dependabot.yml` 写入 `updates: []` 属于无效配置，GitHub 仍会回退继续每周开版本更新 PR；现按官方推荐移除该文件以彻底停用版本更新 PR（漏洞告警由仓库安全设置单独控制）
- **开发依赖安全更新**：升级 `wrangler`、`jsdom`、`node-forge`（合并 PR #8），消除 `npm audit` 中的高危告警（`ws`）

### 文档与仓库修缮

- **全面重构 `README.md`**：修正克隆地址仍指向上游仓库的问题，补齐 v0.3.x 核心特性（概念版/畅听版双版本、每日时间漂移、可选隐蔽入口）、完整面板登录/安全接口表、目录结构与测试清单，精简重复段落并采用折叠图集与分组 FAQ
- **更新全部界面截图**：同步 `test/preview.mjs` 演示数据至双版本 VIP 与每日漂移形态，增强 `test/screenshots.mjs` 跨平台（Windows/macOS/Linux）自动查找 Chrome/Edge 能力，重新生成 `screenshots/` 全部 7 张展示图
- **完善 GitHub 社区规范文件**：新增 Issue 模板（Bug 反馈 / 功能建议，含脱敏提醒）、PR 模板、`SECURITY.md`、`CONTRIBUTING.md`，补全 `package.json` 仓库元数据与 `.dev.vars.example` 的 `ACCESS_PREFIX` 说明

## v0.3.0

概念版 VIP 完整链路 + 签到时间漂移（本分支的核心改动）

### 新增：概念版 VIP（svip）领取能力

上游只知道「有一个 VIP」，不知道酷狗把它拆成两个独立产品：`svip`（概念版）与 `tvip`（畅听版）。
本版补齐整条链路：

- **升级接口**：新增 `upgradeConceptVip` → `POST /youth/v1/listen_song/upgrade_vip_reward`（`ad_type: 1`）
- **月度记录查询**：新增 `fetchVipMonthRecord` → `GET /youth/v1/activity/get_month_vip_record`，
  返回结构为 `data.list[]`，每项含 `day` / `vip_type`（`svip`|`tvip`）/ `receive_vip`
- **以官方记录为唯一判断依据**：先查今天那一行的 `vip_type`，再决定要不要升级
  - `svip` → 今天已经是概念版，直接认账，**不**调升级接口（否则必然收到 `297000`）
  - `tvip` → 只有畅听版，才调升级接口
  - 今天没有行 → 说明还没领取
- **错误码语义修正**：`297002` 才是「今天已升级」（真幂等）；`297000`「无法升级奖励」
  是「没有可升级的畅听额度」，不能当成成功。两者都归为幂等结果，但只在 tvip 分支才会遇到
- **`pendingConcept` 续跑标记**：升级未成功时当天允许 Cron 重试，不会被 `lastRunDate` 卡死

### 修复：双版本解析

- 上游用 `vip.data.busi_vip[0]` 只取数组第一个元素，而接口实际同时返回 `svip` 与 `tvip` 两条，
  取到哪个取决于服务端顺序 —— 导致界面上**永远看不出概念版是否生效**
- 改为按 `product_type` 分别匹配：`list.find(v => v.product_type === 'svip')` / `'tvip'`
- 账号记录新增 `svipActive` / `tvipActive` / `svipEndTime` / `tvipEndTime` 四个字段

### 修复：月度记录的签名

- 上游没有这个接口；本版实现时最初误用了概念版客户端的 lite 签名（`encryptType: 'lite'`），
  实测该签名打 `get_month_vip_record` 会稳定返回 `{"status":0,"error_code":51002}`
- **必须用标准 android 签名**（`encryptType: 'android'`）。lite 常量与函数保留作参考，
  并在注释中写明「当前业务不使用」，避免后来者照着改错

### 新增：签到时间每日随机漂移

固定时间签到是明显的机器特征。本版在设定时间基础上加入**确定性**每日随机偏移：

- **同一天内恒定**：偏移由 `FNV-1a(账号ID | 日期 | 基础时间)` 计算，同一天多次调用结果一致
  （Cron 每 5 分钟触发，若每次结果不同会导致账号一天内被反复执行，触发风控并浪费 KV 写额度）
- **跨天必变**：日期参与哈希，明天必然换一个时间点；365 天实测无任何周期（7/14/28/30/31/60/90 天均未发现）
- **账号间独立**：账号 ID 参与哈希，多账号不会挤在同一分钟
- **绝不跨越午夜**：偏移采用**夹取**而非环绕。设定 `00:25` 漂移 -30 得到 `00:00`
  而不是 `23:55`（后者会把「凌晨签到」推到前一天深夜，导致相邻两次执行只隔几分钟）
- 幅度可配置（`timeDriftMinutes`，0-180，默认 30，填 0 关闭），面板显示「今日实际执行时间」

### 新增：可选的隐蔽入口

- 配置 secret `ACCESS_PREFIX` 后，只有访问 `/<前缀>` 才能进入面板，其余路径一律返回不含任何关键词的 404
- 前缀比较使用常数时间算法，防时序侧信道；首次访问后种 `HttpOnly; Secure; SameSite=Strict` cookie
- **未配置时自动关闭**，行为与上游完全一致，不影响他人直接 clone 部署

### 界面

- 账号列表的 VIP 展示从单行 `VIP 至 xxx` 改为两行标签：`概念版 2026-12-25` / `畅听版 2026-12-26`，
  未开通显示 `概念版 无` / `畅听版 无`
- 签到时间列下方显示「今日 HH:MM」，直接反映当天漂移后的实际执行时间
- 设置页新增「签到时间每日随机漂移（±分钟）」输入项

### 工程化：CI/CD

- **`.github/workflows/ci.yml`**：三个并行任务
  - `test`：Node 22 + 24 双版本矩阵跑全部 466 项测试，并校验**测试数量与 README 一致**
  - `build`：`wrangler deploy --dry-run` 验证能真实打包，产物超 500 KB 则失败
  - `security`：扫描 CF/GitHub/Resend 密钥、真实 KV id、个人域名；`npm audit` 报高危
- **`.github/workflows/deploy.yml`**：**仅手动触发**（`workflow_dispatch`），
  不会因为 push 而自动上线；但**手动 ≠ 跳过测试**——部署前会查该 commit 的 CI 结论，
  必须是 `completed|success` 才继续。自动注入 KV id、部署后探活、失败时输出回滚路径
- **`.github/dependabot.yml`**：npm 依赖每周、Actions 每月自动检查更新
- 新增 GitHub Actions 徽章与 README「CI/CD」章节（含 4 个 Secrets 的配置说明）
- **分支保护**：`main` 开启「禁止强推 + 禁止删除 + 必需状态检查」，
  PR 合并前 4 项 CI 必须全绿；不强制走 PR，保留直接 push 的开发节奏

CI/CD 上线过程中，第一轮实跑就暴露了 5 个本地无法发现的问题，全部已修复：

| # | 问题 | 现象 |
|---|---|---|
| 1 | Node 版本矩阵写错 | wrangler 4.17x 要求 Node ≥ 22.12.0，用 Node 20 直接报错。矩阵改为 22 + 24 |
| 2 | RSA 测试跨版本不兼容 | Node 20/22 禁用 `RSA_PKCS1_PADDING` 私钥解密（CVE-2023-46809），Node 24 允许。改为纯 BigInt 实现 |
| 3 | 一处测试断言写错 | 按签名块类型 0x01 断言，但加密块类型应为 0x02。实现是对的，测试写错了 |
| 4 | KV id 注入丢失引号 | 写成 `id = xxxx` 而非 `id = "xxxx"`，TOML 解析失败导致部署报错 |
| 5 | `quiet: true` 吞掉报错 | 部署失败时日志只有 "Action failed"，看不到任何原因 |

另外补了一道**部署前安全守卫**：代码里「未配置 `ACCESS_PREFIX` 则关闭隐蔽入口」的默认值
对公开仓库合理，但对已启用防护的实例，secret 丢失后下次部署会让面板静默重新暴露。
守卫会在部署前查线上状态，若线上有而本次没有则**拒绝部署**。

### 修复：跨 Node 版本兼容

- **RSA 测试改用纯 BigInt 实现**：原测试用 `nodeCrypto.privateDecrypt({ padding: RSA_PKCS1_PADDING })` 验证往返，
  但 Node.js 20.11+ / 22+ 出于 CVE-2023-46809（Marvin 攻击）的考虑**默认禁用**了该 API，
  调用会抛 `TypeError: RSA_PKCS1_PADDING is no longer supported for private decryption`；
  而 Node 24 又允许（需要 `--security-revert` 才能关掉）。同一份测试在不同 Node 上行为不一致。
  改为自己实现 `modPow(c, d, n)` + 手工剥 PKCS#1 v1.5 填充，跨版本行为完全一致，
  并顺带把填充结构也纳入了断言（首字节 0x00、块类型 0x02、PS 全非零、长度正确）
- **修正一处断言错误**：原断言按签名块类型（0x01）校验，但 `rsaPkcs1Encrypt` 是**加密**用途，
  块类型应为 0x02。测试写错了断言，实现本身一直是对的

### 测试

- 380 → **466** 项，全部离线运行
- RSA 部分从 4 项增加到 10 项（补了 PKCS#8 解析、填充结构、PS 非零校验）
- 其余新增：概念版判定 16 项、时间漂移与跨午夜 35 项、隐蔽入口路由 25 项、双版本展示 4 项

## v0.2.1

安全与体验加固（开源准备）

- **隐私与密钥修复**：未登录态的 `/api/status` 与 `POST /api/auth/login/email/send` 不再回显任何收码邮箱（含脱敏前缀/域名）及恢复码精确剩余数量，仅在登录后展示；修复 `/api/status` 中 `secretConfigured` 误判导致「未配置 SECRET_KEY」警告不显示的问题；清理代码注释与日志中的个人邮箱示例
- **登录密码学与会话吊销**：面板自助修改口令升级为 `PBKDF2-SHA256`（100,000 次迭代，向后兼容旧 SHA-256 哈希）；修改口令或解绑 TOTP 时自动递增会话版本，使旧的 30 天会话令牌立即失效并无缝续签当前终端；`timingSafeEqual` 消除长度侧信道；恢复码改为每组独立加盐哈希；所有受保护的 `/api/*` 接口对无效凭据同步接入 IP 失败计数与锁定，防止绕过登录接口爆破口令
- **邮箱验证码抗干扰**：校验失败改为按来源 IP 独立计数（单 IP 5 次锁定），防止恶意访客通过猜错 5 次把管理员的有效验证码提前作废；Resend 异常不再向未登录请求暴露原始 JSON
- **传输与稳定性**：酷狗短信发码与 token 续期接口由明文 HTTP 切换至 `https://loginserviceretry.kugou.com`；KV 日志写入增加串行队列防止并发写丢日志
- **前端细节**：修复 30 秒静默刷新打断输入与未提交改动的问题；切换扫码弹窗页签时及时停止后台二维码轮询；补充 Cookie 导入的 `userid` 前端校验、KV 未绑定友好提示与手机端设置表单自适应换行

## v0.2.0

体验优化（登录与执行流程）

- **记住上次的登录方式**：切换过验证器 / 邮箱 / 口令后写入 `localStorage`，下次打开直接落到该方式；该方式不可用时自动回退
- **单账号「执行」不再干等**：点击后立即把该行置为「执行中」，之后每 2 秒轮询状态，完成后自动刷新并提示（原来最多要等 45 秒才有反馈）
- **「全部执行」显示进度**：执行期间顶栏按钮变为转圈 +「执行中…」并禁用，避免重复点击
- **轮询不打断输入**：正在改签到时间等输入框时，轮询只更新数据、不重绘页面
- **重新生成 7 张界面截图**：登录页现在展示三通道入口（邮箱验证码 / 恢复码 / 管理口令）
- 测试 356 → **365** 项（新增登录方式记忆、执行进度、全量执行禁用态用例）

## v0.1.2

安全加固（无新功能，接口行为除下述收敛外不变）

- **TOTP 密钥改为独立派生**：加密密钥从 `SHA-256('kg-panel-totp:' + SECRET_KEY)` 派生，改管理口令不再让已绑定的验证器失效；历史数据在首次读取时用新密钥重写，无感迁移
- **验证码发码按 IP 限流**：单 IP 每小时 5 次、全站每小时 20 次，防止他人反复触发把你自己锁在门外、并耗尽发信额度
- **不再支持 `?token=` 查询串鉴权**：凭据只走 `Authorization` / `X-Admin-Token`，避免令牌进入访问日志与 Referer
- **统一安全响应头**：`X-Frame-Options: DENY`（防点击劫持）、`Referrer-Policy: no-referrer`、`X-Content-Type-Options: nosniff`、`Permissions-Policy`、CSP 限制为同源 + 内联样式脚本
- 测试 349 → **356** 项（新增密钥迁移与按 IP 发码限流用例）

## v0.1.1

- 修复 `/api/status` 在未登录状态下回显完整收码邮箱的问题（改为 `al***@example.com` 脱敏，登录后回显完整）
- 移除已下线的微信推送（Server酱）通道死代码：2 条路由、`sendOtp`/`verifyOtp`/`hasPushChannel`、`pushConfigured` 字段
## v0.1.0

基于上游 [luckyyy60/auto-kgvip](https://github.com/luckyyy60/auto-kgvip)（MIT）的首个下游版本。
签到核心逻辑（签名、加密、设备指纹、听歌/广告领取、定时编排）保持上游实现不变，
本版本重做了后台登录与安全部分。

### 新增

- **三种登录通道**
  - TOTP 验证器（RFC 6238，SHA1/6 位/30 秒），默认登录方式，校验全部在 Worker 本地完成
  - 邮箱验证码（Resend 发信，可选；未配置 `RESEND_API_KEY` 时该通道自动隐藏）
  - 管理口令（沿用 `ADMIN_PASSWORD`，向后兼容上游的 `ADMIN_TOKEN`）
- **一次性恢复码**：一次生成 10 组 `XXXX-XXXX`，KV 只存 SHA-256 哈希，用一组废一组
- **登录会话**：验证码/口令登录成功后签发 48 位会话令牌（30 天，KV 带过期时间），退出立即作废
- **面板内自助改口令**：新口令以「盐 + SHA-256」存入 KV，即时生效，无需重新部署
- **设置页新增「登录与安全」**：验证器绑定/解绑、恢复码生成、收码邮箱、修改口令

### 安全加固

- 登录失败限流：同一 IP 连续失败 10 次锁定 15 分钟（口令 / 验证码 / 恢复码共用计数）
- 验证码：5 分钟有效、用过即作废、发码 1 分钟限流、单 IP 每小时最多 5 次 / 全站每小时最多 20 次、单 IP 输错 5 次锁定
- TOTP 防重放：同一个 30 秒窗口的验证码只能使用一次
- 口令比较使用常数时间实现，避免时序侧信道

### 界面

- 登录页默认只显示验证码输入，口令入口折叠为「其他方式：管理口令」
- 移除界面中所有服务商名称（标题、副标题、顶栏、未配置提示），`/api/status` 也不再暴露平台信息
- 移除微信推送（Server酱）登录通道及相关密钥

### 工程

- 新增 `test/panel-auth.mjs`：口令哈希、会话、TOTP 标准向量与防重放、邮箱发码、恢复码、限流，共 61 项
- `test/ui.mjs` 补充三种登录方式的渲染与交互用例
- 离线测试总数 269 → **349** 项
- 本仓库不含任何私有配置：真实的 KV id、域名与密钥全部存放在仓库之外（部署时用 `npx wrangler deploy --config <私有配置路径>`），
  发布版 `wrangler.toml` 只保留占位符与写法示例

### 说明

- 上游 README、免责声明与 LICENSE 原样保留
- 部署方式与上游一致，仅管理口令的 secret 名从 `ADMIN_TOKEN` 改为 `ADMIN_PASSWORD`（旧名仍兼容）
