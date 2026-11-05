----------------------------- MODULE DshOutbox -----------------------------
(***************************************************************************)
(* Reply path of dsh-superagent-prototype: receipts + the `reply` effect +  *)
(* the channel. Two replies of one Ticket to one conversation (1 is queued  *)
(* before 2, e.g. an acknowledgement and then the result).                  *)
(*                                                                          *)
(*   Queue   Outbox.send: the receipt is written with the enqueue in one    *)
(*           transaction (outbox.ts:26-29)                                  *)
(*   Send    the effect's handler calls Source.send (outbox.ts:47-50). It   *)
(*           waits behind an earlier message of the same Ticket and         *)
(*           conversation that has failed fewer than 3 times (store.ts:264) *)
(*   Settle  the receipt is settled AFTER the send, in a separate step      *)
(*   Fail    a transient send error (retry with backoff, abstracted)        *)
(*   Drop    the conversation can never receive it (channelGone)            *)
(*   Crash   process death between Send and Settle re-runs the effect       *)
(* ChanIdem: the channel de-duplicates a re-send (GitHub: an HTML marker     *)
(* checked before posting, github-channel.ts:31-33; Feishu: an idempotency  *)
(* key, feishu-channel.ts:19-27).                                           *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS ChanIdem, OrderGuard, CanDrop, MaxCrash, FailLimit
VARIABLES rc, vis, fails, sent, sends, up, crashes
vars == <<rc, vis, fails, sent, sends, up, crashes>>
Rid == 1..2

Behind(r) == \E q \in Rid : q < r /\ rc[q] = "pend" /\ fails[q] < FailLimit

TypeOK == /\ rc \in [Rid -> {"none", "pend", "settled", "dropped"}]
          /\ vis \in [Rid -> 0..2] /\ fails \in [Rid -> 0..FailLimit]
          /\ sent \in [Rid -> BOOLEAN] /\ sends \in [Rid -> 0..3]
          /\ up \in BOOLEAN /\ crashes \in 0..MaxCrash

Init == /\ rc = [r \in Rid |-> "none"] /\ vis = [r \in Rid |-> 0] /\ fails = [r \in Rid |-> 0]
        /\ sent = [r \in Rid |-> FALSE] /\ sends = [r \in Rid |-> 0]
        /\ up = TRUE /\ crashes = 0

Queue(r) == /\ up /\ rc[r] = "none" /\ \A q \in Rid : q < r => rc[q] # "none"
            /\ rc' = [rc EXCEPT ![r] = "pend"]
            /\ UNCHANGED <<vis, fails, sent, sends, up, crashes>>

Send(r) == /\ up /\ rc[r] = "pend" /\ ~sent[r] /\ ~(OrderGuard /\ Behind(r))
           /\ vis' = [vis EXCEPT ![r] = IF ChanIdem THEN (IF @ = 0 THEN 1 ELSE @)
                                        ELSE (IF @ < 2 THEN @ + 1 ELSE @)]
           /\ sent' = [sent EXCEPT ![r] = TRUE]
           /\ sends' = [sends EXCEPT ![r] = IF @ < 3 THEN @ + 1 ELSE @]
           /\ UNCHANGED <<rc, fails, up, crashes>>

Settle(r) == /\ up /\ sent[r]
             /\ rc' = [rc EXCEPT ![r] = "settled"] /\ sent' = [sent EXCEPT ![r] = FALSE]
             /\ UNCHANGED <<vis, fails, sends, up, crashes>>

Fail(r) == /\ up /\ rc[r] = "pend" /\ ~sent[r] /\ fails[r] < FailLimit
           /\ fails' = [fails EXCEPT ![r] = @ + 1]
           /\ UNCHANGED <<rc, vis, sent, sends, up, crashes>>

Drop(r) == /\ CanDrop /\ up /\ rc[r] = "pend" /\ ~sent[r] /\ vis[r] = 0
           /\ rc' = [rc EXCEPT ![r] = "dropped"]
           /\ UNCHANGED <<vis, fails, sent, sends, up, crashes>>

Crash == /\ up /\ crashes < MaxCrash
         /\ up' = FALSE /\ crashes' = crashes + 1 /\ sent' = [r \in Rid |-> FALSE]
         /\ UNCHANGED <<rc, vis, fails, sends>>
Restart == /\ ~up /\ up' = TRUE /\ UNCHANGED <<rc, vis, fails, sent, sends, crashes>>

Next == Crash \/ Restart \/ \E r \in Rid : Queue(r) \/ Send(r) \/ Settle(r) \/ Fail(r) \/ Drop(r)
Fairness == WF_vars(Restart) /\ \A r \in Rid : WF_vars(Send(r)) /\ WF_vars(Settle(r)) /\ WF_vars(Queue(r))
Spec == Init /\ [][Next]_vars /\ Fairness
SafeSpec == Init /\ [][Next]_vars

(* Safety *)
AtMostOnceVisible == \A r \in Rid : vis[r] <= 1
\* the later reply is visible only after the earlier one, unless that one failed
\* FailLimit times or was dropped
OrderKept == vis[2] > 0 => (vis[1] > 0 \/ rc[1] = "dropped" \/ fails[1] >= FailLimit)
DroppedInvisible == \A r \in Rid : rc[r] = "dropped" => vis[r] = 0
(* Liveness *)
EventuallyDone == \A r \in Rid : rc[r] = "pend" ~> rc[r] \in {"settled", "dropped"}
(* Probes: must be reachable *)
NotReach_Resent        == \A r \in Rid : sends[r] < 2
NotReach_SecondAfterFailures == ~(vis[2] > 0 /\ vis[1] = 0 /\ fails[1] >= FailLimit)
NotReach_Dropped       == \A r \in Rid : rc[r] # "dropped"
=============================================================================
