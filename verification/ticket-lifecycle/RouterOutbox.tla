---------------------------- MODULE RouterOutbox ----------------------------
(***************************************************************************)
(* The Router's side of a Ticket: one Thread, Main's first reply R and the *)
(* core's held opening line O (create-ticket.ts holdOpening), the outbox   *)
(* (outbox.ts, recovery.ts sweepOutbox) and the Discord messenger's send   *)
(* (extensions/messenger/src/index.ts send: in-memory `sent` cache and     *)
(* `postedNonces`, nonce dedupe inside the window, history lookup after    *)
(* it). Plus one /api/deliver hand-over (receive.ts deliverTo).            *)
(* Crash loses every in-memory thing; the platform and the store survive.  *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS MaxAttempts,   \* OUTBOX_MAX_ATTEMPTS (8 in code; small here)
          MaxCrashes,
          ClientRetriesSameId  \* /api/deliver caller repeats a failed call with the same clientMessageId

Msgs == {"R", "O"}

VARIABLES
  \* durable
  status,     \* [Msgs -> {"absent","held","pending","sent","gone","failed"}]
  attempts,   \* [Msgs -> 0..MaxAttempts]
  lastPost,   \* ThreadDoc.lastMessageOrder advanced by a recorded post: "none" | "R" | "O"
  hdisp,      \* hand-over Trigger: "none" | "owned" (Disposition {kind: "ticket"})
  hdel,       \* its ledger entry (TriggerDoc.delivered) exists
  \* the platform (survives everything)
  posted,     \* sequence of messages visible in the Thread, in order
  delayPassed,\* OPEN_NOTICE_DELAY_MS since the Ticket opened
  \* volatile
  up, crashes,
  spc,        \* [Msgs -> "idle" | "send" | "settle"] one deliverReceipt in flight
  answer,     \* [Msgs -> "none" | "post" | "nopost" | "failed"] what channel.send returned
  cache,      \* messenger `sent` map: messages it already answered in this process
  nonces,     \* messenger `postedNonces`: messages it posted (or saw posted) in this process
  tlock,      \* threadSendLock holder: "none" | "R" | "O"
  hpc,        \* hand-over: "none" | "deliver" (between the Disposition commit and deliver)
  clientWaiting, \* the HTTP caller has not had an answer yet
  \* ghosts
  openingAfterReply

vars == <<status, attempts, lastPost, hdisp, hdel, posted, delayPassed, up, crashes, spc, answer, cache, nonces, tlock,
          hpc, clientWaiting, openingAfterReply>>

Init ==
  /\ status = [m \in Msgs |-> IF m = "O" THEN "held" ELSE "absent"]   \* the Ticket was just created
  /\ attempts = [m \in Msgs |-> 0]
  /\ lastPost = "none"
  /\ hdisp = "none" /\ hdel = FALSE
  /\ posted = <<>>
  /\ delayPassed = FALSE
  /\ up = TRUE /\ crashes = 0
  /\ spc = [m \in Msgs |-> "idle"]
  /\ answer = [m \in Msgs |-> "none"]
  /\ cache = {} /\ nonces = {}
  /\ tlock = "none"
  /\ hpc = "none" /\ clientWaiting = FALSE
  /\ openingAfterReply = FALSE

OnPlatform(m) == \E i \in 1..Len(posted) : posted[i] = m

\* reply.ts: the Receipt commit (pending, in OutboxDoc.pending).
ReplyCommit ==
  /\ up /\ status["R"] = "absent"
  /\ status' = [status EXCEPT !["R"] = "pending"]
  /\ UNCHANGED <<attempts, lastPost, hdisp, hdel, posted, delayPassed, up, crashes, spc, answer, cache, nonces, tlock,
                 hpc, clientWaiting, openingAfterReply>>

Tick == /\ ~delayPassed /\ delayPassed' = TRUE
        /\ UNCHANGED <<status, attempts, lastPost, hdisp, hdel, posted, up, crashes, spc, answer, cache, nonces, tlock,
                       hpc, clientWaiting, openingAfterReply>>

\* sweepOpenings: release the held opening once the delay passed and no post was recorded after openingAfter.
ReleaseOpening ==
  /\ up /\ status["O"] = "held"
  /\ \/ lastPost # "none" /\ status' = [status EXCEPT !["O"] = "gone"]    \* releaseOpening(.., false) + later drop
     \/ lastPost = "none" /\ delayPassed /\ status' = [status EXCEPT !["O"] = "pending"]
  /\ UNCHANGED <<attempts, lastPost, hdisp, hdel, posted, delayPassed, up, crashes, spc, answer, cache, nonces, tlock,
                 hpc, clientWaiting, openingAfterReply>>

\* deliverReceipt -> sendInThread up to beginSend (one attempt counted, then the Channel is called).
HasUnconfirmedReply == status["R"] = "pending" /\ attempts["R"] > 0

SendBegin(m) ==
  /\ up /\ status[m] = "pending" /\ spc[m] = "idle" /\ tlock = "none"
  /\ attempts[m] < MaxAttempts
  /\ IF m = "O" /\ lastPost # "none"
     THEN /\ status' = [status EXCEPT !["O"] = "gone"]       \* dropOpening
          /\ UNCHANGED <<attempts, spc, tlock>>
     ELSE IF m = "O" /\ HasUnconfirmedReply
     THEN UNCHANGED <<status, attempts, spc, tlock>>          \* not this sweep (a stutter)
     ELSE /\ attempts' = [attempts EXCEPT ![m] = @ + 1]
          /\ spc' = [spc EXCEPT ![m] = "send"]
          /\ tlock' = m
          /\ UNCHANGED status
  /\ UNCHANGED <<lastPost, hdisp, hdel, posted, delayPassed, up, crashes, answer, cache, nonces, hpc, clientWaiting,
                 openingAfterReply>>

\* The Discord messenger's send. `inWindow`: the earlier attempt is inside the nonce window (a nonce repost dedupes and
\* returns the message); outside it, findOwnChunks reads the history and the match is nonce-verified only if this
\* process saw the post. `fail`: the call throws (nothing posted, or posted and the answer lost).
ChannelSend(m) ==
  /\ up /\ spc[m] = "send"
  /\ \E inWindow \in BOOLEAN, fail \in {"no", "before", "after"} :
       IF m \in cache
       THEN answer' = [answer EXCEPT ![m] = "post"] /\ UNCHANGED <<posted, nonces, cache, openingAfterReply>>
       ELSE IF OnPlatform(m)
       THEN /\ fail = "no"
            /\ answer' = [answer EXCEPT ![m] = IF inWindow \/ m \in nonces THEN "post" ELSE "nopost"]
            /\ cache' = cache \cup {m}
            /\ UNCHANGED <<posted, nonces, openingAfterReply>>
       ELSE IF fail = "before"
       THEN answer' = [answer EXCEPT ![m] = "failed"] /\ UNCHANGED <<posted, nonces, cache, openingAfterReply>>
       ELSE /\ posted' = Append(posted, m)
            /\ nonces' = nonces \cup {m}
            /\ openingAfterReply' = (openingAfterReply \/ (m = "O" /\ OnPlatform("R")))
            /\ IF fail = "after"
               THEN answer' = [answer EXCEPT ![m] = "failed"] /\ UNCHANGED cache
               ELSE answer' = [answer EXCEPT ![m] = "post"] /\ cache' = cache \cup {m}
  /\ spc' = [spc EXCEPT ![m] = "settle"]
  /\ UNCHANGED <<status, attempts, lastPost, hdisp, hdel, delayPassed, up, crashes, tlock, hpc, clientWaiting>>

\* settleSend: one commit; a post with an order advances ThreadDoc.lastMessageOrder.
SettleSend(m) ==
  /\ up /\ spc[m] = "settle"
  /\ IF answer[m] = "failed"
     THEN UNCHANGED <<status, lastPost>>
     ELSE /\ status' = [status EXCEPT ![m] = "sent"]
          /\ lastPost' = IF answer[m] = "post" THEN m ELSE lastPost
  /\ spc' = [spc EXCEPT ![m] = "idle"]
  /\ answer' = [answer EXCEPT ![m] = "none"]
  /\ tlock' = "none"
  /\ UNCHANGED <<attempts, hdisp, hdel, posted, delayPassed, up, crashes, cache, nonces, hpc, clientWaiting, openingAfterReply>>

\* endFailedReceipt / finalizeExhausted.
Exhausted(m) ==
  /\ up /\ status[m] = "pending" /\ spc[m] = "idle" /\ attempts[m] >= MaxAttempts /\ tlock = "none"
  /\ status' = [status EXCEPT ![m] = IF m = "O" /\ lastPost # "none" THEN "gone" ELSE "failed"]
  /\ UNCHANGED <<attempts, lastPost, hdisp, hdel, posted, delayPassed, up, crashes, spc, answer, cache, nonces, tlock,
                 hpc, clientWaiting, openingAfterReply>>

\* ---- /api/deliver hand-over (receive.ts with deliverTo, then deliver) ----
HReceive ==
  /\ up /\ hdisp = "none"
  /\ hdisp' = "owned" /\ hpc' = "deliver" /\ clientWaiting' = TRUE
  /\ UNCHANGED <<status, attempts, lastPost, hdel, posted, delayPassed, up, crashes, spc, answer, cache, nonces, tlock,
                 openingAfterReply>>

HDeliver ==
  /\ up /\ hpc = "deliver"
  /\ hdel' = TRUE /\ hpc' = "none" /\ clientWaiting' = FALSE
  /\ UNCHANGED <<status, attempts, lastPost, hdisp, posted, delayPassed, up, crashes, spc, answer, cache, nonces, tlock,
                 openingAfterReply>>

\* The caller saw the call fail (the process died under it) and repeats it with the same id: a duplicate whose
\* Disposition names this Ticket runs deliver again (receive.ts:249-269).
HRetry ==
  /\ ClientRetriesSameId
  /\ up /\ hdisp = "owned" /\ ~hdel /\ hpc = "none"
  /\ hpc' = "deliver"
  /\ UNCHANGED <<status, attempts, lastPost, hdisp, hdel, posted, delayPassed, up, crashes, spc, answer, cache, nonces,
                 tlock, clientWaiting, openingAfterReply>>

\* ---- crash and restart ----
Crash ==
  /\ up /\ crashes < MaxCrashes
  /\ up' = FALSE /\ crashes' = crashes + 1
  /\ spc' = [m \in Msgs |-> "idle"] /\ answer' = [m \in Msgs |-> "none"]
  /\ cache' = {} /\ nonces' = {} /\ tlock' = "none" /\ hpc' = "none"
  /\ UNCHANGED <<status, attempts, lastPost, hdisp, hdel, posted, delayPassed, clientWaiting, openingAfterReply>>

Restart ==
  /\ ~up /\ up' = TRUE
  /\ UNCHANGED <<status, attempts, lastPost, hdisp, hdel, posted, delayPassed, crashes, spc, answer, cache, nonces, tlock,
                 hpc, clientWaiting, openingAfterReply>>

Next ==
  \/ ReplyCommit \/ Tick \/ ReleaseOpening
  \/ \E m \in Msgs : SendBegin(m) \/ ChannelSend(m) \/ SettleSend(m) \/ Exhausted(m)
  \/ HReceive \/ HDeliver \/ HRetry
  \/ Crash \/ Restart

Spec == Init /\ [][Next]_vars
FairSpec == Spec
  /\ WF_vars(Restart) /\ WF_vars(ReleaseOpening) /\ WF_vars(Tick) /\ WF_vars(HDeliver) /\ WF_vars(HRetry)
  /\ \A m \in Msgs : WF_vars(SendBegin(m)) /\ WF_vars(ChannelSend(m)) /\ WF_vars(SettleSend(m)) /\ WF_vars(Exhausted(m))

---------------------------------------------------------------------------
\* R1. Each Receipt reaches the Thread at most once (nonce / history lookup).
NoDuplicatePost == \A m \in Msgs : Cardinality({i \in 1..Len(posted) : posted[i] = m}) <= 1
\* R2. The opening line never goes out after Main's reply is visible in the Thread (I2 of the start-thread contract:
\*     the opening fills a silence only; GLOSSARY "Start Thread").
NoOpeningAfterReply == ~openingAfterReply
\* R3. A Receipt ends sent/gone/failed: never pending for ever (liveness, FairSpec).
ReceiptsEnd == \A m \in Msgs : status[m] = "pending" ~> status[m] \in {"sent", "gone", "failed"}
\* R4. A Trigger the core recorded as handed to a Ticket is delivered to it (liveness, FairSpec).
HandoverDelivered == hdisp = "owned" ~> hdel
\* R5. Sent means on the platform.
SentIsPosted == \A m \in Msgs : status[m] = "sent" => OnPlatform(m)
=============================================================================
