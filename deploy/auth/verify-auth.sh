#!/usr/bin/env bash
# 鉴权四档验证（承接 rwnwbZ 验收）
# 用法：LOCAL_KEY=xxx AITOEARN_KEY=yyy BASE_URL=http://localhost:8000 bash deploy/auth/verify-auth.sh
set -uo pipefail

BASE_URL="${BASE_URL:-http://localhost:8000}"
LOCAL_KEY="${LOCAL_KEY:-}"
AITOEARN_KEY="${AITOEARN_KEY:-}"
PROBE_PATH="${PROBE_PATH:-/api/runs}"

code() {
  # $1 = token（可为空）；空 token 时不带 Authorization 头
  if [ -n "$1" ]; then
    curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $1" "$BASE_URL$PROBE_PATH"
  else
    curl -s -o /dev/null -w '%{http_code}' "$BASE_URL$PROBE_PATH"
  fi
}

fail=0
check() {
  local name="$1" expected="$2" actual="$3"
  if [ "$actual" = "$expected" ]; then
    echo "PASS $name ($actual)"
  else
    echo "FAIL $name: expected $expected got $actual"
    fail=1
  fi
}

check "本地 key 放行" "200" "$(code "$LOCAL_KEY")"
check "AiToEarn key 放行" "200" "$(code "$AITOEARN_KEY")"
check "bogus key 拒绝" "401" "$(code "bogus-key-should-fail")"
check "无 key 拒绝" "401" "$(code "")"

exit $fail
