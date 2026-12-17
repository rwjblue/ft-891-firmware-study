#!/usr/bin/env bash
set -euo pipefail

summary=${GITHUB_STEP_SUMMARY:?This script is for the publication preview workflow}
cat >> "$summary" <<'EOF'
## Firmware publication preview (read-only)

Merge and preparation independently inspect current GitHub state. Nothing is
submitted or landed by this run. An already queued operation is not a landing,
and a successful preview is not authorization to write. See the job log for
gate results, blockers and any proposed batch.

EOF

# Output can contain GitHub and upstream-authored text. Keep it visible, but
# don't let it become a runner command. Keep all summary text independent of it.
marker=$(node --input-type=module -e 'import { randomBytes } from "node:crypto"; console.log(randomBytes(32).toString("hex"))')
printf '::stop-commands::%s\n' "$marker"
trap 'printf "::%s::\n" "$marker"' EXIT

preview() {
  local task=$1 status=0
  printf '\n== mise run %s --dry-run ==\n' "$task"
  mise run "$task" --dry-run 2>&1 || status=$?
  if (( status == 0 )); then
    printf -- '- `%s`: preview completed; see the log for the result.\n' "$task" >> "$summary"
  else
    printf -- '- `%s`: failed (exit %d); see the log for the blocker.\n' "$task" "$status" >> "$summary"
  fi
  return "$status"
}

status=0
preview publication:merge || status=$?
if (( status != 0 )); then
  printf -- '- `publication:prepare`: skipped after the merge preview failed.\n' >> "$summary"
  exit "$status"
fi
preview publication:prepare
