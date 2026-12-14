#!/bin/sh
. "$(dirname "$0")/../../lib.sh"
fc_init "$1"
# notes.rewriteRef (SPEC §7.1) copies the note when a verified commit is rebased onto a base that
# moved, so the rebased commit's note holds a statement for the old tree. The producer re-verifies
# and appends a statement for the new tree, keeping the copied one (SPEC §7.2).
git config notes.rewriteRef refs/notes/factory
seq 1 20 > f.txt
git add f.txt
git commit -q -m "chore: base"
fc_topic topic f.txt 15 X
fc_note HEAD "$(fc_entry "$(fc_statement "$(fc_tree)")")"
git tag original
git checkout -q main
fc_commit other.txt other "chore: main moves"
# rebased: rebased, then re-verified.
git checkout -q -b reverified original
GIT_COMMITTER_DATE="2026-01-02T00:00:00Z" git rebase -q main
git tag rebased
# copied: the same rebase (another committer date, so another commit), not re-verified.
git checkout -q -b stale original
GIT_COMMITTER_DATE="2026-01-03T00:00:00Z" git rebase -q main
git tag copied
# The rebases copied the note: it holds only the statement for the original tree.
[ "$(fc_note_count rebased)" = 1 ] && [ "$(fc_note_count copied)" = 1 ]
[ "$(fc_tree rebased)" != "$(fc_tree original)" ]
fc_note_append rebased "$(fc_entry "$(fc_statement "$(fc_tree rebased)")")"
