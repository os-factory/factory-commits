#!/bin/sh
. "$(dirname "$0")/../../lib.sh"
fc_init "$1"
# The rebased commit was edited (as a conflict resolution would), but its carried-run statement
# claims the original change id.
seq 1 20 > f.txt
git add f.txt
git commit -q -m "chore: base"
old_base=$(fc_rev)
fc_topic topic f.txt 15 X
original=$(fc_entry "$(fc_statement "$(fc_tree)")")
fc_note HEAD "$original"
git tag original
git checkout -q main
fc_commit other.txt other "chore: main moves"
git checkout -q topic
GIT_COMMITTER_DATE="2026-01-02T00:00:00Z" git rebase -q main
sed 's/^14$/Y/' f.txt > f.tmp && mv f.tmp f.txt
git add f.txt
GIT_COMMITTER_DATE="2026-01-02T00:00:00Z" git commit -q --amend --no-edit
git tag rebased
fc_note rebased "$(fc_entry "$(fc_carried rebased original "$old_base" "$original" main "$(fc_change_id "$old_base" original)")")"
