#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
if ! command -v node >/dev/null 2>&1; then
  echo 'Node.js 24以降をインストールしてから実行してください。'
  exit 1
fi
node -e 'if(Number(process.versions.node.split(".")[0])<24){console.error("Node.js 24以降が必要です。");process.exit(1)}'
if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:3300 -sTCP:LISTEN >/dev/null 2>&1; then
  echo '3300番ポートは使用中です。起動中の確認画面を停止してから実行してください。'
  exit 1
fi
if [[ ! -d node_modules ]]; then npm ci --no-audit --no-fund; fi
if ! node -e 'const D=require("better-sqlite3"),d=new D(":memory:");d.close()' >/dev/null 2>&1; then
  echo 'このMac用のデータライブラリを準備します。'
  npm rebuild better-sqlite3
  node -e 'const D=require("better-sqlite3"),d=new D(":memory:");d.close()'
fi
unset GMAIL_CLIENT_ID GMAIL_CLIENT_SECRET GMAIL_REDIRECT_URI AUTH_MFA_KEY AUTH_BOOTSTRAP_EMAIL AUTH_BOOTSTRAP_PASSWORD
export SMILE_VERIFICATION_DATA_DIR="$(pwd -P)/data/verification"
export SMILE_VERIFICATION_MODE=1
export SMILE_VERIFICATION_EPHEMERAL=0
export SMILE_AUTOMATIC_BACKUP=1
printf '%s\n' '確認用ログインを準備します。初回だけ、12文字以上の新しい確認用パスワードを入力してください。'
node scripts/review-restart-setup.mjs
printf '%s\n' '終了するときは、このターミナルで control + C を押してください。'
PORT=3300 SMILE_VERIFICATION_HOST=127.0.0.1 SMILE_VERIFICATION_ORIGIN=http://localhost:3300 node scripts/verification.mjs start &
smile_review_pid=$!
trap 'kill "$smile_review_pid" 2>/dev/null || true' EXIT
for ((smile_attempt=0; smile_attempt<90; smile_attempt++)); do
  if curl --fail --silent --output /dev/null http://localhost:3300/login/basic; then
    printf '%s\n' '確認画面: http://localhost:3300/login/basic'
    if command -v open >/dev/null 2>&1; then open http://localhost:3300/login/basic; fi
    break
  fi
  if ! kill -0 "$smile_review_pid" 2>/dev/null; then wait "$smile_review_pid"; exit 1; fi
  sleep 1
done
wait "$smile_review_pid"
