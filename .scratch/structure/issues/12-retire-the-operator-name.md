# The person is the user and the door is the server

Status: ready-for-agent
Type: task
Blocked by: 01,03,11

The built-in `person` entry replaces the `operator` pseudo-extension; the home thread becomes `user:home`; the stored id
was already rewritten by ticket 03 (01, answer 3), so no alias is added. Nothing in code, settings or docs says "operator" except the one file B11
allows.

## Done when

A Ticket started under the old id still authorizes `say`; a home written before the change opens; a repository-wide grep
finds the old word only in the one allowed file and in `.re0/` (a record, never renamed).
