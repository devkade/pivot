# intent-diff

| intent_id | expected truth | observed reality | diff | violated invariant | source | observations | status | claims |
|---|---|---|---|---|---|---|---|---|
| I-1 | First-pass counts were made by subagents from real files | Census counts reproduce; but several paper-only numbers were presented as measured (Cancel, Add 20.4%, ClarifyBench 198) and two were misread (Ask or Assume 1.02, evolving-intent 87.0/87.5) | paper vs release not separated | 'number = what the file says' | brief | wave-1-provenance-a/b, O-L3, O-L6 | violated (partly) | C2, C7, C12, C13, C14 |
| I-2 | Multi-agent failure taxonomies exist and add coordination situations | MAST, Who&When, OrchBench, OrchestraBench, MAS-FIRE found; none covers ownership/handback/release or duplicated work | as expected, plus a gap | - | brief (memory lead) | wave-1-families-multiagent, wave-2-multiagent-cost | true | C15, C16 |
