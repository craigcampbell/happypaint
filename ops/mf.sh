#!/bin/bash
# HISTORICAL: used 2026-11-29 for the home -> VPS cutover (ops/cutover.sh). Kept for reference and for
# any future data move: it proves two copies of a folder are identical without printing a file name.
#
# usage: ops/mf.sh DIR [DIR ...]
# Prints, for each folder, DIR:<hash of the sorted per-file sha256 list>:<file count>. Run it on both
# machines and compare the lines. File names stay unprinted (they include room codes).
# Works on Linux (sha256sum) and macOS (shasum -a 256 when sha256sum is missing); same output on both.
if command -v sha256sum >/dev/null 2>&1; then SUM="sha256sum"; else SUM="shasum -a 256"; fi
for d in "$@"; do
  # shellcheck disable=SC2086 # $SUM is a command with its options
  (cd "$d" && h=$(find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r $SUM | $SUM | cut -c1-16); n=$(find . -type f | wc -l | tr -d ' '); printf '%s:%s:%s ' "$d" "$h" "$n")
done
echo
