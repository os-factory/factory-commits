#!/bin/sh
. "$(dirname "$0")/../../lib.sh"
fc_init "$1"
# The carried-run statement names a base that is not an ancestor of the rebased commit.
seq 1 20 > f.txt
git add f.txt
git commit -q -m "chore: base"
old_base=$(fc_rev)
git branch side
fc_topic topic f.txt 15 X
original=$(fc_entry "$(fc_statement "$(fc_tree)")")
fc_note HEAD "$original"
git tag original
git checkout -q side
fc_commit side.txt side "chore: side branch"
git checkout -q main
fc_commit other.txt other "chore: main moves"
git checkout -q topic
GIT_COMMITTER_DATE="2026-01-02T00:00:00Z" git rebase -q main
git tag rebased
fc_note rebased "$(fc_entry "$(fc_carried rebased original "$old_base" "$original" side "$(fc_change_id main rebased)")")"
