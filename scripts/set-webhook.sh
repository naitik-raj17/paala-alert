#!/usr/bin/env bash
# Points the Telegram bot at the deployed API.
# Usage: TELEGRAM_TOKEN=... WEBHOOK_SECRET=... ./scripts/set-webhook.sh [stack-name]
set -euo pipefail
STACK="${1:-paala-alert}"
: "${TELEGRAM_TOKEN:?set TELEGRAM_TOKEN}" "${WEBHOOK_SECRET:?set WEBHOOK_SECRET}"
API=$(aws cloudformation describe-stacks --stack-name "$STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue" --output text)
echo "API: $API"
curl -sS "https://api.telegram.org/bot${TELEGRAM_TOKEN}/setWebhook" \
  --data-urlencode "url=${API}/telegram" \
  --data-urlencode "secret_token=${WEBHOOK_SECRET}" \
  --data-urlencode 'allowed_updates=["message","callback_query"]' \
  --data-urlencode "drop_pending_updates=true"
echo
curl -sS "https://api.telegram.org/bot${TELEGRAM_TOKEN}/getWebhookInfo"; echo
