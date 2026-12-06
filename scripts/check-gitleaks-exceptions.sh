#!/usr/bin/env bash
# Self-check of the gitleaks exceptions (.gitleaks.toml): every exception must hide only what it lists, never a whole
# file. For every path in every `paths` entry of the config, a copy of the committed file (same relative path, in a
# fresh scratch folder) plus one generated key-like line (made here, never committed) must give exactly one finding,
# of rule generic-api-key, on the added line. The generated value is first checked to be reported in a file that no
# exception covers, so the rule's own filters (stopwords, entropy) can't make the check fail at random.
#
# Usage, from the repository root: scripts/check-gitleaks-exceptions.sh <path to gitleaks> <path to .gitleaks.toml>
# Findings are redacted; on failure only each finding's rule and line are printed, never a value.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <path to gitleaks> <path to .gitleaks.toml>" >&2
  exit 2
fi
gitleaks="$(realpath "$1")"
config="$(realpath "$2")"
[ -x "$gitleaks" ] || { echo "error: gitleaks binary not found or not executable: $1" >&2; exit 2; }
[ -f "$config" ] || { echo "error: config not found: $2" >&2; exit 2; }

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

# The anchored path regexes of every `paths` entry; each entry must be a one-line array of '''...''' literals.
regexes=()
while IFS= read -r entry; do
  if ! [[ "$entry" =~ ^[[:space:]]*paths[[:space:]]*=[[:space:]]*\[.*\][[:space:]]*$ ]]; then
    echo "error: a paths entry must be a one-line array: $entry" >&2
    exit 1
  fi
  rest="$entry"
  while [[ "$rest" =~ \'\'\'([^\']*)\'\'\' ]]; do
    regexes+=("${BASH_REMATCH[1]}")
    rest="${rest/"${BASH_REMATCH[0]}"/}"
  done
  if ! [[ "$rest" =~ ^[[:space:]]*paths[[:space:]]*=[[:space:]]*\[[[:space:],]*\][[:space:]]*$ ]]; then
    echo "error: a paths entry may hold only '''...''' literals: $entry" >&2
    exit 1
  fi
done < <(grep -E '^[[:space:]]*paths[[:space:]]*=' "$config" || true)

if [ "${#regexes[@]}" -eq 0 ]; then
  echo "error: no allowlist paths found in $2; nothing to probe" >&2
  exit 1
fi

# An anchored literal path regex (^backend/tests/Api/ApiTestCase\.php$) to its path; anything else is an error.
files=()
for regex in "${regexes[@]}"; do
  if ! [[ "$regex" =~ ^\^(([A-Za-z0-9_/-]|\\\.)+)\$$ ]]; then
    echo "error: not a plain anchored literal path: $regex" >&2
    exit 1
  fi
  file="${BASH_REMATCH[1]//\\./.}"
  if [ ! -f "$file" ]; then
    echo "error: allowlisted file does not exist: $file" >&2
    exit 1
  fi
  files+=("$file")
done

# Appends the planted line to file $1 on a line of its own (some files, such as a PEM key, end without a newline).
plant() {
  if [ -s "$1" ] && [ -n "$(tail -c 1 "$1")" ]; then
    printf '\n' >> "$1"
  fi
  printf "    protected const PROBE_API_KEY = '%s';\n" "$2" >> "$1"
}

# Scans folder $1 and prints one "rule line" pair per finding.
scan() {
  local report="$scratch/report.json"
  (cd "$1" && "$gitleaks" dir --config "$config" --redact --no-banner --log-level error --exit-code 0 \
    --report-format json --report-path "$report" .)
  jq -r '.[] | "\(.RuleID) \(.StartLine)"' "$report"
}

# A candidate value: 32 characters of consonants and digits, at least one digit.
candidate() {
  local value=""
  until [[ "$value" =~ [0-9] ]]; do
    value="$(head -c 512 /dev/urandom | tr -dc 'bcdfghjklmnpqrstvwxzBCDFGHJKLMNPQRSTVWXZ0-9' | head -c 32)"
  done
  printf '%s' "$value"
}

# Pick a value that the rule demonstrably reports in a file no exception covers.
value=""
for _ in $(seq 1 20); do
  try="$(candidate)"
  dir="$scratch/precheck"
  rm -rf "$dir"
  mkdir -p "$dir"
  plant "$dir/probe.php" "$try"
  if [ "$(scan "$dir")" = "generic-api-key 1" ]; then
    value="$try"
    break
  fi
done
if [ -z "$value" ]; then
  echo "error: no generated value was reported by generic-api-key in an uncovered file (20 tries)" >&2
  exit 1
fi

failed=0
for file in "${files[@]}"; do
  dir="$scratch/probe"
  rm -rf "$dir"
  mkdir -p "$dir/$(dirname "$file")"
  cp "$file" "$dir/$file"
  plant "$dir/$file" "$value"
  line="$(wc -l < "$dir/$file")"
  findings="$(scan "$dir")"
  count=0
  [ -z "$findings" ] || count="$(printf '%s\n' "$findings" | wc -l)"
  if [ "$findings" = "generic-api-key $line" ]; then
    echo "ok: $file (1 finding, generic-api-key on the added line $line)"
  else
    failed=1
    echo "FAIL: $file: $count finding(s), expected 1 of generic-api-key on line $line" >&2
    while IFS=' ' read -r rule at; do
      if [ -n "$rule" ]; then
        echo "  finding: rule $rule, line $at" >&2
      fi
    done <<< "$findings"
  fi
done

if [ "$failed" -ne 0 ]; then
  echo "error: an exception hides more than its listed values (see above)" >&2
  exit 1
fi
echo "All ${#files[@]} allowlisted paths hide only their listed values."
