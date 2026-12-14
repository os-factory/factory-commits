#!/bin/sh
. "$(dirname "$0")/../../lib.sh"
fc_init "$1"
# carried-rebase with notes.rewriteRef (SPEC §7.1): the rebase copies the original's note, so the
# carried-run is appended next to a factory-run statement for the old tree. A reword then copies
# that note again, and the carried-run it holds names the previous commit (gitCommit).
git config notes.rewriteRef refs/notes/factory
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
git tag rebased
[ "$(fc_note_count rebased)" = 1 ]
fc_note_append rebased "$(fc_entry "$(fc_carried rebased original "$old_base" "$original" main)")"
# reworded: same tree, new commit id; the note (copied factory-run + carried-run) follows it.
GIT_COMMITTER_DATE="2026-01-03T00:00:00Z" git commit -q --amend -m "feat: topic, reworded

Work-Unit: github:575"
git tag reworded
[ "$(fc_note_count reworded)" = 2 ]
fc_note_append reworded "$(fc_entry "$(fc_carried reworded original "$old_base" "$original" main)")"
