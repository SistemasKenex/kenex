#!/usr/bin/env bash
# Run a SQL test against the Kenex database inside a transaction that is always rolled back.
#   scripts/sql_test.sh <test.sql> [migration.sql ...]
# Migrations given are applied first in the same transaction (their own begin/commit lines are dropped), so a test can be
# seen failing before a migration and passing with it, without changing production. Exit code 1 when the test fails.
# Repeatable read: every statement sees the same snapshot, so orders the live sync commits meanwhile cannot shift a
# before/after count.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
test_file="$1"; shift
{
  echo "begin isolation level repeatable read;"
  for m in "$@"; do grep -viE '^\s*(begin|commit)\s*;\s*$' "$m"; echo; done
  cat "$test_file"
  echo
  echo "rollback;"
} | python3 -I "$here/supa_sql.py" -
