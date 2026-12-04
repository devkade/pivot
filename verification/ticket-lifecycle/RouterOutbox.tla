---------------------------- MODULE RouterOutbox ----------------------------
(***************************************************************************)
(* The Router's side of a Ticket: one Thread, Main's first reply R and the *)
(* core's held opening line O (create-ticket.ts holdOpening), the outbox   *)
(* (outbox.ts, recovery.ts sweepOutbox) and the Discord messenger's send   *)
(* (extensions/messenger/src/sender.ts send: in-memory `sent` cache,      *)
(* nonce dedupe inside the window, history lookup after it). Plus one     *)
(* /api/deliver hand-over (receive.ts deliverTo) and the console's retry. *)
(* Crash loses every in-memory thing; the platform and the store survive.  *)
(* Synced with integration/all ff413a48 (V5, V6 and L3 fixed).             *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS MaxAttempts,   \* OUTBOX_MAX_ATTEMPTS (8 in code; small here)
          MaxCrashes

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
  answer,     \* [Msgs -> "none" | "post" | "failed"] what channel.send returned
  cache,      \* messenger `sent` map: messages it already answered in this process
  tlock,      \* threadSendLock holder: "none" | "R" | "O"
  hpc,        \* hand-over: "none" | "deliver" (between the Disposition commit and deliver)
  clientWaiting, \* the HTTP caller has not had an answer yet
  \* ghosts
  openingAfterReply,
  deduped,    \* messages a send answered with a post already in the Thread (nonce or history match)
  retried,    \* the console repeated the hand-over with its kept clientMessageId
  endChecks   \* <<message, "post" | "miss" | "error">>: what the exhausted path's history check found

vars == <<status, attempts, lastPost, hdisp, hdel, posted, delayPassed, up, crashes, spc, answer, cache, deduped, tlock,
          hpc, clientWaiting, openingAfterReply, retried, endChecks>>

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
  /\ cache = {} /\ deduped = {} /\ retried = FALSE /\ endChecks = {}
  /\ tlock = "none"
  /\ hpc = "none" /\ clientWaiting = FALSE
  /\ openingAfterReply = FALSE

OnPlatform(m) == \E i \in 1..Len(posted) : posted[i] = m

\* reply.ts: the Receipt commit (pending, in OutboxDoc.pending).
ReplyCommit ==
  /\ up /\ status["R"] = "absent"
  /\ status' = [status EXCEPT !["R"] = "pending"]
  /\ UNCHANGED <<attempts, lastPost, hdisp, hdel, posted, delayPassed, up, crashes, spc, answer, cache, deduped, tlock,
                 hpc, clientWaiting, openingAfterReply, retried, endChecks>>

Tick == /\ ~delayPassed /\ delayPassed' = TRUE
        /\ UNCHANGED <<status, attempts, lastPost, hdisp, hdel, posted, up, crashes, spc, answer, cache, deduped, tlock,
                       hpc, clientWaiting, openingAfterReply, retried, endChecks>>

\* sweepOpenings: release the held opening once the delay passed and no post was recorded after openingAfter.
ReleaseOpening ==
  /\ up /\ status["O"] = "held"
  /\ \/ lastPost # "none" /\ status' = [status EXCEPT !["O"] = "gone"]    \* releaseOpening(.., false) + later drop
     \/ lastPost = "none" /\ delayPassed /\ status' = [status EXCEPT !["O"] = "pending"]
  /\ UNCHANGED <<attempts, lastPost, hdisp, hdel, posted, delayPassed, up, crashes, spc, answer, cache, deduped, tlock,
                 hpc, clientWaiting, openingAfterReply, retried, endChecks>>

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
  /\ UNCHANGED <<lastPost, hdisp, hdel, posted, delayPassed, up, crashes, answer, cache, deduped, hpc, clientWaiting,
                 openingAfterReply, retried, endChecks>>

\* The Discord messenger's send. A post already in the Thread, found by the nonce inside the window or by the history
\* lookup after it, is answered with that post's order (sender.ts:43-58 and own-chunks.ts, V5): before the fix a
\* history match this process had not seen was answered "sent" with no post. `fail`: the call throws (nothing posted,
\* or posted and the answer lost).
ChannelSend(m) ==
  /\ up /\ spc[m] = "send"
  /\ \E fail \in {"no", "before", "after"} :
       IF m \in cache
       THEN answer' = [answer EXCEPT ![m] = "post"] /\ UNCHANGED <<posted, deduped, cache, openingAfterReply, retried, endChecks>>
       ELSE IF OnPlatform(m)
       THEN /\ fail = "no"
            /\ answer' = [answer EXCEPT ![m] = "post"]
            /\ cache' = cache \cup {m}
            /\ deduped' = deduped \cup {m}
            /\ UNCHANGED <<posted, openingAfterReply, retried, endChecks>>
       ELSE IF fail = "before"
       THEN answer' = [answer EXCEPT ![m] = "failed"] /\ UNCHANGED <<posted, deduped, cache, openingAfterReply, retried, endChecks>>
       ELSE /\ posted' = Append(posted, m)
            /\ openingAfterReply' = (openingAfterReply \/ (m = "O" /\ OnPlatform("R")))
            /\ UNCHANGED <<deduped, retried, endChecks>>
            /\ IF fail = "after"
               THEN answer' = [answer EXCEPT ![m] = "failed"] /\ UNCHANGED cache
               ELSE answer' = [answer EXCEPT ![m] = "post"] /\ cache' = cache \cup {m}
  /\ spc' = [spc EXCEPT ![m] = "settle"]
  /\ UNCHANGED <<status, attempts, lastPost, hdisp, hdel, delayPassed, up, crashes, tlock, hpc, clientWaiting>>

\* settleSend: one commit; the post's order advances ThreadDoc.lastMessageOrder.
SettleSend(m) ==
  /\ up /\ spc[m] = "settle"
  /\ IF answer[m] = "failed"
     THEN UNCHANGED <<status, lastPost>>
     ELSE /\ status' = [status EXCEPT ![m] = "sent"]
          /\ lastPost' = m
  /\ spc' = [spc EXCEPT ![m] = "idle"]
  /\ answer' = [answer EXCEPT ![m] = "none"]
  /\ tlock' = "none"
  /\ UNCHANGED <<attempts, hdisp, hdel, posted, delayPassed, up, crashes, cache, deduped, hpc, clientWaiting, openingAfterReply, retried, endChecks>>

\* endFailedReceipt (outbox.ts:202-237, fix c54f91ee), reached from sweepOutbox once attempts are spent
\* (recovery.ts:130-139). Under the Thread lock: an opening the Thread no longer needs is dropped; otherwise the
\* Channel's confirmSend reads the history with the retry matcher and never posts. A confirmed post settles as sent
\* with its order (settleSend); a miss, or a history read that throws, ends the Receipt failed (finalizeExhausted).
\* The `sent` cache answers without reading.
Exhausted(m) ==
  /\ up /\ status[m] = "pending" /\ spc[m] = "idle" /\ attempts[m] >= MaxAttempts /\ tlock = "none"
  /\ IF m = "O" /\ lastPost # "none"
     THEN status' = [status EXCEPT !["O"] = "gone"] /\ UNCHANGED <<lastPost, cache, endChecks>>
     ELSE \E readFails \in BOOLEAN :
            LET found == m \in cache \/ (~readFails /\ OnPlatform(m)) IN
            /\ (readFails => m \notin cache)
            /\ IF found
               THEN /\ status' = [status EXCEPT ![m] = "sent"]
                    /\ lastPost' = m
                    /\ cache' = cache \cup {m}
               ELSE /\ status' = [status EXCEPT ![m] = "failed"]
                    /\ UNCHANGED <<lastPost, cache>>
            /\ endChecks' = endChecks \cup {<<m, IF found THEN "post" ELSE IF readFails THEN "error" ELSE "miss">>}
  /\ UNCHANGED <<attempts, hdisp, hdel, posted, delayPassed, up, crashes, spc, answer, deduped, tlock,
                 hpc, clientWaiting, openingAfterReply, retried>>

\* ---- /api/deliver hand-over (receive.ts with deliverTo, then deliver) ----
HReceive ==
  /\ up /\ hdisp = "none"
  /\ hdisp' = "owned" /\ hpc' = "deliver" /\ clientWaiting' = TRUE
  /\ UNCHANGED <<status, attempts, lastPost, hdel, posted, delayPassed, up, crashes, spc, answer, cache, deduped, tlock,
                 openingAfterReply, retried, endChecks>>

HDeliver ==
  /\ up /\ hpc = "deliver"
  /\ hdel' = TRUE /\ hpc' = "none" /\ clientWaiting' = FALSE
  /\ UNCHANGED <<status, attempts, lastPost, hdisp, posted, delayPassed, up, crashes, spc, answer, cache, deduped, tlock,
                 openingAfterReply, retried, endChecks>>

\* The person resends the failed message: the console keeps its clientMessageId while the body is unchanged
\* (console/src/state/actions/conversation.ts:75-84, V6), so the call is a duplicate whose Disposition names this
\* Ticket and runs deliver again (receive.ts:249-269). Nothing on the server finishes the hand-over by itself.
HRetry ==
  /\ up /\ hdisp = "owned" /\ ~hdel /\ hpc = "none"
  /\ hpc' = "deliver"
  /\ retried' = TRUE
  /\ UNCHANGED <<status, attempts, lastPost, hdisp, hdel, posted, delayPassed, up, crashes, spc, answer, cache, deduped,
                 tlock, clientWaiting, openingAfterReply, endChecks>>

\* ---- crash and restart ----
Crash ==
  /\ up /\ crashes < MaxCrashes
  /\ up' = FALSE /\ crashes' = crashes + 1
  /\ spc' = [m \in Msgs |-> "idle"] /\ answer' = [m \in Msgs |-> "none"]
  /\ cache' = {} /\ tlock' = "none" /\ hpc' = "none"
  /\ UNCHANGED <<status, attempts, lastPost, hdisp, hdel, posted, delayPassed, clientWaiting, openingAfterReply, deduped, retried, endChecks>>

Restart ==
  /\ ~up /\ up' = TRUE
  /\ UNCHANGED <<status, attempts, lastPost, hdisp, hdel, posted, delayPassed, crashes, spc, answer, cache, deduped, tlock,
                 hpc, clientWaiting, openingAfterReply, retried, endChecks>>

Next ==
  \/ ReplyCommit \/ Tick \/ ReleaseOpening
  \/ \E m \in Msgs : SendBegin(m) \/ ChannelSend(m) \/ SettleSend(m) \/ Exhausted(m)
  \/ HReceive \/ HDeliver \/ HRetry
  \/ Crash \/ Restart

Spec == Init /\ [][Next]_vars
\* Weak fairness on HRetry is the person resending; NoRetrySpec drops it.
Fairness(PersonRetries) ==
  /\ WF_vars(Restart) /\ WF_vars(ReleaseOpening) /\ WF_vars(Tick) /\ WF_vars(HDeliver)
  /\ (PersonRetries => WF_vars(HRetry))
  /\ \A m \in Msgs : WF_vars(SendBegin(m)) /\ WF_vars(ChannelSend(m)) /\ WF_vars(SettleSend(m)) /\ WF_vars(Exhausted(m))
FairSpec == Spec /\ Fairness(TRUE)
NoRetrySpec == Spec /\ Fairness(FALSE)

---------------------------------------------------------------------------
\* R1. Each Receipt reaches the Thread at most once (nonce / history lookup).
NoDuplicatePost == \A m \in Msgs : Cardinality({i \in 1..Len(posted) : posted[i] = m}) <= 1
\* R2. The opening line never goes out after Main's reply is visible in the Thread (I2 of the start-thread contract:
\*     the opening fills a silence only; GLOSSARY "Start Thread"). Fails at ff413a48 (finding L3b): the exhausted
\*     path's history read throws, so a reply whose last attempt landed still ends failed (outbox.ts:211-222).
NoOpeningAfterReply == ~openingAfterReply
\* R2'. R2 unless that final history read failed: the L3 fix (c54f91ee) closes every other path.
NoOpeningAfterReadableReply == openingAfterReply => <<"R", "error">> \in endChecks
\* R3. A Receipt ends sent/gone/failed: never pending for ever (liveness, FairSpec).
ReceiptsEnd == \A m \in Msgs : status[m] = "pending" ~> status[m] \in {"sent", "gone", "failed"}
\* R4. A Trigger the core recorded as handed to a Ticket is delivered to it (liveness, FairSpec).
HandoverDelivered == hdisp = "owned" ~> hdel
\* R5. Sent means on the platform.
SentIsPosted == \A m \in Msgs : status[m] = "sent" => OnPlatform(m)

\* Reachability probes for the fixed paths: each must be VIOLATED.
\* V5: after a crash, Main's reply is answered from the post already in the Thread, and the opening line is dropped.
ProbeDedupedThenDropped == ~("R" \in deduped /\ crashes > 0 /\ status["O"] = "gone")
\* V6: the console's retry delivers the hand-over after a crash.
ProbeRetryDelivers == ~(retried /\ hdel /\ crashes > 0)
\* L3: the exhausted path confirms Main's reply from the history, then the opening line is dropped.
ProbeFinalConfirm == ~(<<"R", "post">> \in endChecks /\ status["O"] = "gone")
=============================================================================
