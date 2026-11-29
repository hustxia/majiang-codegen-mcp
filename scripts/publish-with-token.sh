#!/usr/bin/env bash
# 以环境变量传入 npm token 完成发布；token 全程只在内存中，不写入任何文件。
#
# 用法（ Bash / Git Bash ）：
#   NPM_TOKEN=npm_xxxxxxxx bash scripts/publish-with-token.sh
#
# Windows PowerShell：
#   $env:NPM_TOKEN="npm_xxxxxxxx"; bash scripts/publish-with-token.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -z "${NPM_TOKEN:-}" ]]; then
  echo "缺少 NPM_TOKEN 环境变量。"
  echo "请在网页生成 granular token（CLI 已无法创建 classic token）："
  echo "  1. 打开 https://www.npmjs.com/settings/<你的用户名>/tokens"
  echo "  2. Generate New Token → Granular Access Token"
  echo "  3. 勾选 Bypass two-factor authentication"
  echo "  4. Packages and scopes 选 Read and write (publish and stage)"
  echo "  5. Select packages 选 All packages（首次发布时包还不存在，下拉里选不到）"
  echo "  6. 设有效期（如 90 天）→ Generate Token → 立即复制（只显示一次）"
  exit 1
fi

# npm 支持 NPM_CONFIG_<配置名> 环境变量；scoped registry 的 key 含 / 和 :，
# 无法用 shell 的 export 赋值，所以通过 env 命令逐次传给需要鉴权的调用。
NPM_AUTH=(env "NPM_CONFIG_//registry.npmjs.org/:_authToken=${NPM_TOKEN}" npm)

echo "==> 1/4 登录身份"
"${NPM_AUTH[@]}" whoami

echo "==> 2/4 包名查重"
if "${NPM_AUTH[@]}" view majiang-codegen-mcp version >/dev/null 2>&1; then
  echo "包名已被占用（可能已发布），终止。"
  exit 1
fi

echo "==> 3/4 构建 + 测试"
npm run build
npm test

echo "==> 4/4 发布"
"${NPM_AUTH[@]}" publish --access public

echo "完成。验证：npx -y majiang-codegen-mcp"
