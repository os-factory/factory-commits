#!/bin/sh
. "$(dirname "$0")/../../lib.sh"
fc_init "$1"
# Rebased twice. "flattened" carries the root factory-run again; "chained" embeds the first
# carried statement as its original, which extensions/carried-proof.md §2 forbids.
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
first_base=$(fc_rev)
git checkout -q topic
GIT_COMMITTER_DATE="2026-01-02T00:00:00Z" git rebase -q main
git tag first
first=$(fc_entry "$(fc_carried first original "$old_base" "$original" main)")
fc_note first "$first"
git checkout -q main
fc_commit more.txt more "chore: main moves again"
git checkout -q -b flat topic
GIT_COMMITTER_DATE="2026-01-03T00:00:00Z" git rebase -q main
git tag flattened
fc_note flattened "$(fc_entry "$(fc_carried flattened original "$old_base" "$original" main)")"
git checkout -q -b chain topic
GIT_COMMITTER_DATE="2026-01-04T00:00:00Z" git rebase -q main
git tag chained
fc_note chained "$(fc_entry "$(fc_carried chained first "$first_base" "$first" main)")"
