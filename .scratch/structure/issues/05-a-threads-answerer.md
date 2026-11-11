# Who took a Thread and who may answer in it are separate facts

Status: ready-for-agent
Type: task
Blocked by: 04

`ThreadDoc` gains `channel?: EntryId` beside `entry`, and `composed.homeChannel` names the fallback. `reply`, `outbox`,
`deliver`, `recovery` and `status` ask for the Thread's channel, not for the source's extension. A run whose Thread has
no channel keeps answering in plain text, as today.

## Done when

A test opens a Ticket from one entry's Trigger and has its result answered through another entry's channel (the GitHub
event, Discord answer case); the Ticket-period model is unchanged and green.
