# The person is the user and the door is the server

Status: ready-for-agent
Type: task
Blocked by: 01,11

The built-in `person` entry replaces the `operator` pseudo-extension; the home thread becomes `user:home`; the stored id
follows the answer to question 3 of ticket 01. Nothing in code, settings or docs says "operator" except the one file B11
allows.

## Done when

A Ticket started under the old id still authorizes `say`; a home written before the change opens; a repository-wide grep
finds the old word only in the one allowed file and in `.re0/` (a record, never renamed).
