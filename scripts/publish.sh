#!/usr/bin/env bash
# npm 发布脚本 —— 在本机已登录 npm（npm login）后执行
# 用法：bash scripts/publish.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> 1/4 检查登录状态"
npm whoami

echo "==> 2/4 检查包名是否仍可用"
if npm view majiang-codegen-mcp version >/dev/null 2>&1; then
  echo "包名已被占用，请改用 @majiang/codegen-mcp（同步修改 package.json name 与 README）"
  exit 1
fi

echo "==> 3/4 构建 + 单测（prepublishOnly 会自动再跑一遍）"
npm run build
npm test

echo "==> 4/4 发布"
npm publish --access public

echo "完成。验证：npx -y majiang-codegen-mcp"
