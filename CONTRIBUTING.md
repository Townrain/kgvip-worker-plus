# 贡献指南

感谢你关注 **kgvip-worker-plus**！欢迎通过 Issue 或 Pull Request 参与改进。

## 开发原则

1. **零运行时依赖**：`src/` 目录下的 Worker 运行代码必须保持纯 JS + WebCrypto，不引入第三方 npm 运行时依赖（`package.json` 中的依赖仅限开发、测试与构建工具）。
2. **保护免费额度**：所有涉及 Cloudflare KV 的改动需留意每日 1000 次**写**额度限制，避免在高频路径（如每 5 分钟 Cron 空转、二维码轮询）引入多余写操作。
3. **默认行为对公开部署友好**：任何新增的安全开关（如 `ACCESS_PREFIX`）都应在未配置时优雅降级，确保他人 clone 后无需私密配置即可直接运行。
4. **保留血缘与协议声明**：本项目遵循 [MIT](./LICENSE) 协议，二次开发与提交请保留上游项目血缘与免责声明。

## 本地开发流程

前置条件：Node.js **22.12+**（Wrangler 4 要求）。

```bash
git clone https://github.com/Townrain/kgvip-worker-plus.git
cd kgvip-worker-plus
npm ci --ignore-scripts
cp .dev.vars.example .dev.vars
npm run dev
```

## 测试与校验

提交 PR 前，请确保与 GitHub Actions CI 完全一致的检查全部通过：

```bash
# 1. 语法检查
node --check src/index.js

# 2. 全部离线测试
npm test

# 3. Wrangler 打包校验（未压缩产物须 < 500 KB）
npx wrangler deploy --dry-run --outdir=dist
```

> **注意**：CI 会严格校验 `npm test` 实际通过的总项数与 `README.md` 中的声明（`离线测试 **NNN 项**`）完全一致。如果你增减了离线测试用例，请记得同步更新 `README.md`。

### 预览与截图

若修改了前端界面（`src/web/ui.js`），建议同步检查静态预览并重新生成展示截图：

```bash
npm run preview       # 生成带演示数据的静态 HTML
npm run screenshots   # 调用本机 Chrome / Edge 重新生成 screenshots/*.png
```

## 提交规范

推荐使用简洁的 Conventional Commits 前缀，例如：

- `feat: ...` 新功能
- `fix: ...` 问题修复
- `docs: ...` 文档与截图更新
- `ci: ...` 工作流与工程配置
- `test: ...` 测试补充
