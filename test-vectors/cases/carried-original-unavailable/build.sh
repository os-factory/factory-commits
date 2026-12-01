#!/bin/sh
. "$(dirname "$0")/../../lib.sh"
fc_init "$1"
# Two changes rebased, then their original commits pruned (as in a CI clone after a server-side
# rebase). Only the original that records its change (factory-run "change") can still be checked.
seq 1 20 > f.txt
git add f.txt
git commit -q -m "chore: base"
old_base=$(fc_rev)
fc_topic gone f.txt 5 X
gone=$(fc_rev)
gone_entry=$(fc_entry "$(fc_statement "$(fc_tree)")")
fc_note HEAD "$gone_entry"
git checkout -q main
fc_topic recorded f.txt 15 X
recorded=$(fc_rev)
change=$(jq -cn --arg b "$old_base" --arg p "$(fc_change_id "$old_base" HEAD)" '{ base: $b, patchId: $p }')
recorded_entry=$(fc_entry "$(fc_statement "$(fc_tree)" "" "$(fc_predicate ".change = $change")")")
fc_note HEAD "$recorded_entry"
git checkout -q main
fc_commit other.txt other "chore: main moves"
for b in gone recorded; do
  git checkout -q "$b"
  GIT_COMMITTER_DATE="2026-01-02T00:00:00Z" git rebase -q main
done
fc_note gone "$(fc_entry "$(fc_carried gone "$gone" "$old_base" "$gone_entry" main)")"
fc_note recorded "$(fc_entry "$(fc_carried recorded "$recorded" "$old_base" "$recorded_entry" main)")"
git checkout -q main
rm -f .git/ORIG_HEAD
git reflog expire --expire=now --all
git gc -q --prune=now
for c in "$gone" "$recorded"; do
  if git cat-file -e "$c^{commit}" 2>/dev/null; then echo "original $c was not pruned" >&2; exit 1; fi
done
