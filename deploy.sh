#!/bin/bash
# Package the extension, upload it to the Chrome Web Store, and submit it for review.
# Credentials come from .deploy.env (untracked) or, in GitHub Actions, from the
# environment. See "Releasing" in README.md.
#
# Usage: ./deploy.sh [--status | --cancel | --upload-only] [--if-new] [--skip-tests]
#   --if-new      exit 0 instead of failing when manifest.json's version is
#                 already in the store, so CI can run this on every push.
#   --skip-tests  don't run npm test, for CI, which already ran it.

set -euo pipefail
cd "$(dirname "$0")"

MODE=publish IF_NEW=false SKIP_TESTS=false
for arg in "$@"; do
  case "$arg" in
    --status) MODE=status ;;
    --cancel) MODE=cancel ;;
    --upload-only) MODE=upload-only ;;
    --if-new) IF_NEW=true ;;
    --skip-tests) SKIP_TESTS=true ;;
    *) echo "Unknown argument: $arg" >&2; exit 1 ;;
  esac
done

if [[ -f .deploy.env ]]; then
  source .deploy.env
elif [[ -z "${CWS_REFRESH_TOKEN:-}" ]]; then
  echo "Missing .deploy.env. See 'One-time credential setup' in README.md." >&2
  exit 1
fi
: "${CWS_CLIENT_ID:?}" "${CWS_CLIENT_SECRET:?}" "${CWS_REFRESH_TOKEN:?}" "${CWS_PUBLISHER_ID:?}" "${CWS_EXTENSION_ID:?}"

ITEM="publishers/$CWS_PUBLISHER_ID/items/$CWS_EXTENSION_ID"
API="https://chromewebstore.googleapis.com/v2/$ITEM"
UPLOAD_API="https://chromewebstore.googleapis.com/upload/v2/$ITEM"

TOKEN=$(curl -sSf https://oauth2.googleapis.com/token \
  -d client_id="$CWS_CLIENT_ID" \
  -d client_secret="$CWS_CLIENT_SECRET" \
  -d refresh_token="$CWS_REFRESH_TOKEN" \
  -d grant_type=refresh_token | jq -r .access_token)

api() {
  local method=$1 url=$2
  shift 2
  curl -sS -X "$method" -H "Authorization: Bearer $TOKEN" "$@" "$url"
}

LOCAL_VERSION=$(jq -r .version manifest.json)
STATUS=$(api GET "$API:fetchStatus")
PUBLISHED_VERSION=$(echo "$STATUS" | jq -r '.publishedItemRevisionStatus.distributionChannels[0].crxVersion // "none"')
SUBMITTED_VERSION=$(echo "$STATUS" | jq -r '.submittedItemRevisionStatus.distributionChannels[0].crxVersion // "none"')
echo "Local: $LOCAL_VERSION, published: $PUBLISHED_VERSION, submitted: $SUBMITTED_VERSION"

if [[ "$MODE" == status ]]; then
  echo "$STATUS" | jq .
  exit 0
fi

# The store rejects uploads while a submission is in review, so this withdraws it.
if [[ "$MODE" == cancel ]]; then
  api POST "$API:cancelSubmission" | jq .
  exit 0
fi

if [[ "$LOCAL_VERSION" == "$PUBLISHED_VERSION" || "$LOCAL_VERSION" == "$SUBMITTED_VERSION" ]]; then
  if $IF_NEW; then
    echo "Version $LOCAL_VERSION is already in the store. Nothing to publish."
    exit 0
  fi
  echo "Version $LOCAL_VERSION is already in the store. Bump \"version\" in manifest.json first." >&2
  exit 1
fi

if [[ "$SUBMITTED_VERSION" != none && "$SUBMITTED_VERSION" != "$PUBLISHED_VERSION" ]]; then
  echo "Version $SUBMITTED_VERSION is in review, and the store rejects uploads until it's done." >&2
  echo "Wait for the review, or withdraw it with ./deploy.sh --cancel, then rerun this." >&2
  exit 1
fi

$SKIP_TESTS || npm test
./package.sh

echo "Uploading..."
RESULT=$(api POST "$UPLOAD_API:upload" -T new-tab-in-tab-group.zip)
echo "$RESULT" | jq .
STATE=$(echo "$RESULT" | jq -r .uploadState)
while [[ "$STATE" == "IN_PROGRESS" || "$STATE" == "UPLOAD_IN_PROGRESS" ]]; do
  sleep 5
  STATE=$(api GET "$API:fetchStatus" | jq -r .lastAsyncUploadState)
  echo "Upload state: $STATE"
done
if [[ "$STATE" != "SUCCEEDED" ]]; then
  echo "Upload failed: $STATE" >&2
  exit 1
fi

# The dashboard only asks for justifications of permissions in an uploaded
# draft, so a release that adds permissions is uploaded first, then published.
if [[ "$MODE" == upload-only ]]; then
  echo "Uploaded $LOCAL_VERSION as a draft. Fill in anything the dashboard asks for, then run ./deploy.sh to publish."
  exit 0
fi

echo "Publishing..."
RESULT=$(api POST "$API:publish" -H "Content-Type: application/json" -d '{}')
echo "$RESULT" | jq .
if echo "$RESULT" | jq -e .error >/dev/null; then
  exit 1
fi
echo "Submitted $LOCAL_VERSION for review."
