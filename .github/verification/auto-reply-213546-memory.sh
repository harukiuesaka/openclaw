#!/usr/bin/env bash
set -euo pipefail
entry="${1:-direct}"
limit=10737418240
cgroup_path="$(sed -n 's/^0:://p' /proc/self/cgroup)"
cgroup_dir="/sys/fs/cgroup$cgroup_path"
test "$(cat "$cgroup_dir/memory.max")" = "$limit"
test "$(cat "$cgroup_dir/memory.swap.max")" = 0
echo "entry=$entry memory.max=$limit"
capture_events() {
  rc=$?
  echo "command_exit=$rc"
  echo "memory_peak_bytes=$(cat "$cgroup_dir/memory.peak")"
  cat "$cgroup_dir/memory.events"
}
trap capture_events EXIT
case "$entry" in
  direct) timeout -k 30s 21m node scripts/run-vitest.mjs run --config test/vitest/vitest.auto-reply-reply.config.ts ;;
  folder) timeout -k 30s 21m pnpm test src/auto-reply/reply ;;
  *) echo "Unknown selection $entry" >&2; exit 2 ;;
esac
