#!/usr/bin/env bash
# Deploys web/ to Amplify Hosting (no Git) and prints the public URL.
# Usage: ./scripts/deploy-web.sh [stack-name]
set -euo pipefail
STACK="${1:-paala-alert}"
APP_NAME=paala-alert-dashboard
BRANCH=main
cd "$(dirname "$0")/.."

API=$(aws cloudformation describe-stacks --stack-name "$STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue" --output text)
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
cp web/index.html "$TMP/index.html"
# Bake the API URL in (it is public anyway); the admin key is never baked in.
sed -i "s|const DEFAULT_API = '';|const DEFAULT_API = '${API}';|" "$TMP/index.html"
(cd "$TMP" && zip -q site.zip index.html)

APP_ID=$(aws amplify list-apps --query "apps[?name=='${APP_NAME}'].appId | [0]" --output text)
if [ "$APP_ID" = "None" ] || [ -z "$APP_ID" ]; then
  APP_ID=$(aws amplify create-app --name "$APP_NAME" --query app.appId --output text)
  aws amplify create-branch --app-id "$APP_ID" --branch-name "$BRANCH" >/dev/null
fi
read -r JOB_ID URL < <(aws amplify create-deployment --app-id "$APP_ID" --branch-name "$BRANCH" \
  --query "[jobId, zipUploadUrl]" --output text)
curl -sS -T "$TMP/site.zip" -H "Content-Type: application/zip" "$URL"
aws amplify start-deployment --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB_ID" >/dev/null
echo "Dashboard: https://${BRANCH}.${APP_ID}.amplifyapp.com"
