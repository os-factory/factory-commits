#!/bin/sh
. "$(dirname "$0")/../../lib.sh"
fc_init "$1"
# The embedded original is a valid factory-run statement whose verdict is fail.
seq 1 20 > f.txt
git add f.txt
git commit -q -m "chore: base"
old_base=$(fc_rev)
fc_topic topic f.txt 15 X
original=$(fc_entry "$(fc_statement "$(fc_tree)" "" "$(fc_predicate '.stages[1].status = "failed" | .verdict = "fail"')")")
fc_note HEAD "$original"
git tag original
git checkout -q main
fc_commit other.txt other "chore: main moves"
git checkout -q topic
GIT_COMMITTER_DATE="2026-01-02T00:00:00Z" git rebase -q main
git tag rebased
fc_note rebased "$(fc_entry "$(fc_carried rebased original "$old_base" "$original" main)")"
