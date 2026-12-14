#!/bin/sh
# Factory Commits conformance runner.
# usage: conformance/run.sh <verifier-executable> [case...]
# Builds each test vector into a temporary directory, runs
#   <verifier> -C <repo> verify <rev> --json [--allowed-signers <file>] [<args>...]
# and compares the level, the set of problem codes and carriedFrom with expected.json, and the exit
# status when expected.json gives one.
set -eu

if [ $# -lt 1 ]; then
  echo "usage: $0 <verifier-executable> [case...]" >&2
  exit 2
fi
verifier=$1; shift
case $verifier in /*) ;; *) verifier=$(cd "$(dirname "$verifier")" && pwd)/$(basename "$verifier") ;; esac
root=$(cd "$(dirname "$0")/.." && pwd)
cases_dir=$root/test-vectors/cases
for tool in git jq ssh-keygen; do
  command -v "$tool" >/dev/null 2>&1 || { echo "missing tool: $tool" >&2; exit 2; }
done

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT INT TERM

if [ $# -eq 0 ]; then set -- $(ls "$cases_dir"); fi

pass=0; fail=0
printf '%-30s %-18s %-6s %s\n' CASE REV RESULT DETAIL
for name in "$@"; do
  dir=$cases_dir/$name
  out=$work/$name
  mkdir -p "$out"
  if ! "$dir/build.sh" "$out" > "$out/build.log" 2>&1; then
    printf '%-30s %-18s %-6s %s\n' "$name" - FAIL "build.sh failed: $(tail -n 1 "$out/build.log")"
    fail=$((fail + 1)); continue
  fi
  signers=""
  [ -f "$out/allowed_signers" ] && signers=$out/allowed_signers
  # A key is a label: the revision is its "rev" field (default: the key itself), with optional
  # extra verifier "args" and an expected "carriedFrom" (a revision, "*" for any, absent for none).
  for key in $(jq -r 'keys[]' "$dir/expected.json"); do
    rev=$(jq -r --arg k "$key" '.[$k].rev // $k' "$dir/expected.json")
    args=$(jq -r --arg k "$key" '(.[$k].args // []) | join(" ")' "$dir/expected.json")
    carried=$(jq -r --arg k "$key" '.[$k].carriedFrom // ""' "$dir/expected.json")
    want_exit=$(jq -r --arg k "$key" '.[$k].exit // ""' "$dir/expected.json")
    case $carried in
      "" | "*") ;;
      *) carried=$(git -C "$out/repo" rev-parse "$carried^{commit}") ;;
    esac
    want=$(jq -c --arg k "$key" --arg c "$carried" \
      '.[$k] | { level, problems: (.problems | unique), carriedFrom: (if $c == "" then null else $c end) }' "$dir/expected.json")
    set +e
    if [ -n "$signers" ]; then
      got=$("$verifier" -C "$out/repo" verify "$rev" --json --allowed-signers "$signers" $args 2> "$out/stderr")
    else
      got=$("$verifier" -C "$out/repo" verify "$rev" --json $args 2> "$out/stderr")
    fi
    code=$?
    set -e
    got=$(printf '%s' "$got" | jq -c --arg c "$carried" '.commits[0]
      | { level, problems: ([.problems[].code] | unique),
          carriedFrom: (if $c == "*" and .carriedFrom != null then "*" else .carriedFrom end) }' 2>/dev/null || true)
    if [ "$code" -gt 1 ] || [ -z "$got" ]; then
      printf '%-30s %-18s %-6s %s\n' "$name" "$key" FAIL "exit $code: $(head -n 1 "$out/stderr")"
      fail=$((fail + 1))
    elif [ -n "$want_exit" ] && [ "$code" != "$want_exit" ]; then
      printf '%-30s %-18s %-6s %s\n' "$name" "$key" FAIL "want exit $want_exit got exit $code ($got)"
      fail=$((fail + 1))
    elif [ "$got" = "$want" ]; then
      printf '%-30s %-18s %-6s %s\n' "$name" "$key" pass "$(printf '%s' "$got" | jq -r '.level + " " + (.problems | join(",")) + (if .carriedFrom then " carried" else "" end)')"
      pass=$((pass + 1))
    else
      printf '%-30s %-18s %-6s %s\n' "$name" "$key" FAIL "want $want got $got"
      fail=$((fail + 1))
    fi
  done
done
echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
