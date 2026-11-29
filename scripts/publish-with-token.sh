#!/usr/bin/env bash
# 以环境变量传入 npm token 完成发布；token 只写入临时文件并在退出时删除，不落盘到仓库。
#
# 用法（ BASh / Git Bash ）：
#   NPM_TOKEN=npm_xxxxxxxx bash scripts/publish-with-token.sh
#
# Windows PowerShell：
#   $env:NPM_TOKEN="npm_xxxxxxxx"; bash scripts/publish-with-token.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -z "${NPM_TOKEN:-}" ]]; then
  echo "缺少 NPM_TOKEN 环境变量。请先执行 npm token create（需 publish 权限）获取 token。"
  exit 1
fi

TMP_NPMRC="$(mktemp)"
trap 'rm -f "$TMP_NPMRC"' EXIT
printf '//registry.npmjs.org/:_authToken=%s\n' "$NPM_TOKEN" > "$TMP_NPMRC"
export NPM_CONFIG_USERCONFIG="$TMP_NPMRC"

echo "==> 1/4 登录身份"
npm whoami

echo "==> 2/4 包名查重"
if npm view majiang-codegen-mcp version >/dev/null 2>&1; then
  echo "包名已被占用（可能已发布），终止。"
  exit 1
fi

echo "==> 3/4 构建 + 测试"
npm run build
npm test

echo "==> 4/4 发布"
npm publish --access public

echo "完成。验证：npx -y majiang-codegen-mcp"
