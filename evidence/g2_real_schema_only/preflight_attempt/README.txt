This directory contains a FAILED LOCAL preflight attempt, not the database owner's reported preflight evidence.

Facts:
- preflight_output.csv is EMPTY (0 bytes).
- stderr.txt records: "psql: error: connection to server at "localhost" (::1), port 5432 failed:
  fe_sendauth: no password supplied" — the local attempt failed because no password was supplied.
- Therefore this directory is NOT evidence of successful authentication and NOT evidence of any
  successful privilege verification. No privilege check ever ran.

This directory MUST NOT be cited as proof of the operator-reported preflight result
(Z99 FAIL - P09 no SELECT on 16 public tables, P10 no SELECT on 13 sequences).
That result remains OPERATOR-REPORTED unless its actual output file is separately supplied
and preserved in the repository.

Both files are preserved as historical evidence of the failed local attempt; they are not
to be modified, deleted, renamed or overwritten.
