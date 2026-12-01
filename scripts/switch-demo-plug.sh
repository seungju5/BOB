#!/usr/bin/env bash
# [EN] One-command interactive helper to switch the live demo/presentation SmartThings CLI sync
#      to another person's Samsung account using an isolated CLI profile (--profile=friend).
#      Never stores secrets/emails in source files and preserves all Cloud Run env vars/secrets.
# [KR] 시연용 SmartThings CLI 동기화 계정을 별도 프로파일(--profile=friend)로 1분 만에 전환하는 스크립트입니다.
#      기존 기본 프로파일을 건드리지 않으며, 원시 전력값(W)이나 개인정보를 파일에 저장하지 않습니다.

set -euo pipefail

PROJECT_ID="warming-up-bapmunna"
REGION="asia-northeast3"
SERVICE_NAME="warming-up-smartthings"
PROFILE_NAME="${PILOT_SYNC_PROFILE:-friend}"
LOG_FILE="/tmp/bapmunna-${PROFILE_NAME}-sync.log"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

ST_BIN="$(command -v smartthings || echo "/opt/homebrew/bin/smartthings")"
GCLOUD_BIN="$(command -v gcloud || echo "/opt/homebrew/share/google-cloud-sdk/bin/gcloud")"

if [[ ! -x "${ST_BIN}" ]]; then
  echo "❌ smartthings CLI를 찾을 수 없습니다."
  exit 1
fi

if [[ "${1:-}" == "--logout" ]]; then
  echo "==> [${PROFILE_NAME}] 프로파일 동기화 데몬 중지 및 로그아웃"
  pkill -f "sync-smartthings-pilot.mjs.*--profile=${PROFILE_NAME}" 2>/dev/null || true
  "${ST_BIN}" logout --profile="${PROFILE_NAME}" || true
  echo "✅ [${PROFILE_NAME}] 프로파일 로그아웃을 마쳤습니다."
  exit 0
fi

echo "================================================================"
echo "🍚 밥뭇나 시연용 SmartThings 플러그 1분 전환 (${PROFILE_NAME} 프로파일)"
echo "================================================================"
echo ""
echo "==> 1) 친구분 삼성 계정으로 SmartThings CLI 로그인 및 플러그 조회"
echo "    (브라우저 로그인 창이 열리면 친구분 삼성 계정으로 로그인 → [허용]을 눌러 주세요)"
DEVICES_JSON="$("${ST_BIN}" devices --profile="${PROFILE_NAME}" -c powerMeter -j)"

PLUG_LINES="$(printf '%s' "${DEVICES_JSON}" | node -e "
const raw = JSON.parse(require('fs').readFileSync(0, 'utf8'));
const list = Array.isArray(raw) ? raw : [];
list.forEach((d, idx) => {
  const label = (d.label || d.name || d.deviceId || '스마트 플러그').replace(/\t/g, ' ');
  console.log([idx + 1, d.deviceId, label].join('\t'));
});
")"

if [[ -z "${PLUG_LINES}" ]]; then
  echo "❌ 이 삼성 계정에서 전력 측정(powerMeter) 지원 스마트 플러그를 찾지 못했습니다."
  echo "    SmartThings 앱에 밥솥 플러그가 등록돼 있는지 확인한 뒤 다시 실행해 주세요."
  exit 1
fi

echo ""
echo "발견된 전력 측정 플러그 목록:"
while IFS=$'\t' read -r NUM DEV_ID DEV_LABEL; do
  echo "  [${NUM}] ${DEV_LABEL}"
done <<< "${PLUG_LINES}"

PLUG_COUNT="$(printf '%s\n' "${PLUG_LINES}" | wc -l | tr -d ' ')"
if [[ "${PLUG_COUNT}" == "1" ]]; then
  CHOICE="1"
  echo "    → 플러그 1대 자동 선택"
else
  read -r -p "연동할 플러그 번호를 입력하세요 [1-${PLUG_COUNT}]: " CHOICE
fi

SELECTED_LINE="$(printf '%s\n' "${PLUG_LINES}" | awk -F '\t' -v c="${CHOICE}" '$1 == c { print $0 }')"
if [[ -z "${SELECTED_LINE}" ]]; then
  echo "❌ 올바른 플러그 번호를 입력해 주세요."
  exit 1
fi
DEVICE_ID="$(printf '%s' "${SELECTED_LINE}" | cut -f2)"
DEVICE_LABEL="$(printf '%s' "${SELECTED_LINE}" | cut -f3)"
echo "    선택된 플러그: ${DEVICE_LABEL}"

echo ""
echo "==> 2) 밥뭇나 앱에서 이 플러그를 받아볼 Google(Gmail) 계정 입력"
DEFAULT_EMAIL="${PILOT_SYNC_EMAIL:-}"
if [[ -n "${DEFAULT_EMAIL}" ]]; then
  read -r -p "밥뭇나 로그인 Gmail [${DEFAULT_EMAIL}]: " INPUT_EMAIL
  TARGET_EMAIL="${INPUT_EMAIL:-${DEFAULT_EMAIL}}"
else
  read -r -p "밥뭇나 로그인 Gmail (예: name@example.com): " TARGET_EMAIL
fi
TARGET_EMAIL="$(printf '%s' "${TARGET_EMAIL}" | tr -d '[:space:]')"
if [[ -z "${TARGET_EMAIL}" || "${TARGET_EMAIL}" != *@* ]]; then
  echo "❌ 올바른 Gmail 주소를 입력해 주세요."
  exit 1
fi

echo ""
echo "==> 3) 기존 동기화 데몬 정리 후 즉시 1회 동기화 및 과거 이력 백필"
pkill -f "sync-smartthings-pilot.mjs" 2>/dev/null || true
node "${ROOT_DIR}/scripts/sync-smartthings-pilot.mjs" \
  --profile="${PROFILE_NAME}" \
  --email="${TARGET_EMAIL}" \
  --device="${DEVICE_ID}" \
  --once \
  --backfill

echo ""
echo "==> 4) 60초 간격 실시간 자동 동기화 시작 (백그라운드)"
nohup node "${ROOT_DIR}/scripts/sync-smartthings-pilot.mjs" \
  --profile="${PROFILE_NAME}" \
  --email="${TARGET_EMAIL}" \
  --device="${DEVICE_ID}" \
  --interval=60 > "${LOG_FILE}" 2>&1 &
SYNC_PID=$!
sleep 2
if kill -0 "${SYNC_PID}" 2>/dev/null; then
  echo "    ✅ 자동 동기화 실행 중 (PID: ${SYNC_PID}, 로그: ${LOG_FILE})"
else
  echo "❌ 백그라운드 동기화 시작 실패 — 로그를 확인해 주세요: ${LOG_FILE}"
  exit 1
fi

echo ""
read -r -p "==> 5) '로그인 없이 데모로 둘러보기' 체험 화면도 이 플러그로 바꿀까요? (y/N): " UPDATE_DEMO
if [[ "${UPDATE_DEMO}" =~ ^[Yy]$ ]]; then
  if [[ ! -x "${GCLOUD_BIN}" ]]; then
    echo "⚠️ gcloud CLI가 없어 데모 피드 전환은 건너뜁니다."
  else
    ACCESS_TOKEN="$("${GCLOUD_BIN}" auth print-access-token)"
    LOOKUP_BODY="$(node -e "console.log(JSON.stringify({ email: [process.argv[1]] }))" "${TARGET_EMAIL}")"
    DOC_HASH="$(curl -sS -X POST \
      -H "Authorization: Bearer ${ACCESS_TOKEN}" \
      -H "x-goog-user-project: ${PROJECT_ID}" \
      -H "Content-Type: application/json" \
      -d "${LOOKUP_BODY}" \
      "https://identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:lookup" \
      | node -e "
const crypto = require('crypto');
const d = JSON.parse(require('fs').readFileSync(0, 'utf8'));
const uid = d.users && d.users[0] && d.users[0].localId;
if (!uid) process.exit(1);
console.log(crypto.createHash('sha256').update(uid).digest('hex'));
")"
    if [[ -n "${DOC_HASH}" ]]; then
      "${GCLOUD_BIN}" run services update "${SERVICE_NAME}" \
        --project="${PROJECT_ID}" \
        --region="${REGION}" \
        --update-env-vars="SMARTTHINGS_PILOT_REVIEW_DOC_ID=${DOC_HASH}" \
        --quiet >/dev/null
      echo "    ✅ 체험 모드(로그인 없이 둘러보기) 피드도 친구분 플러그로 전환 완료!"
    else
      echo "⚠️ 해당 Gmail의 Firebase UID를 찾지 못했습니다. 먼저 밥뭇나에 Google 로그인 후 다시 시도해 주세요."
    fi
  fi
fi

echo ""
echo "🎉 전환 완료! 지금 https://warming-up-bapmunna.web.app/home/ 에서 확인해 보세요."
echo "   (시연 종료 후 친구분 계정 로그아웃: bash scripts/switch-demo-plug.sh --logout)"
