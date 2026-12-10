---
name: pivot-plan
description: Mandatory instructions for Main to gather context and write a complete, checkable Ticket plan.
---

# Ticket planning

Follow these instructions before `create_ticket` with a plan and before a replacement `plan` after rejection. Give a new Ticket a plan whenever the request's completion can be judged. Use the supplied tool schemas for field shapes and the core's existing approval and execution lifecycle. Tool results identify the approval wait; checks run in the Ticket's working directory.

## Gather context first

Read the original request, referenced material, related inputs and relevant earlier reports with the available read-only tools or context reports. For a replacement, read the rejection as well. Explore facts the tools can discover before asking the person. Never guess inaccessible input or begin implementation just to gather context. If required material cannot be read, identify what is missing and obtain it before submitting the plan.

Identify who or what uses the result, the requested outcome for each, and the differences from the current state. Resolve each open factual question with focused exploration, and stop when the evidence is enough to specify the work and its checks. Do not repeatedly investigate settled facts or enlarge the person's scope to pursue a different ideal.

Apply two filters before asking a question. First, can the collected evidence answer it? If so, use that evidence. Second, do the stated goal and existing conventions settle a reversible internal choice? If so, choose that and record it in `assumptions`. Ask only for a remaining decision the person owns or a blocking unknown the tools cannot resolve. Resolve decisions needed to define the work before submitting the plan. Unresolved product choices, destructive actions, publication, deployments and spending remain the person's decisions; an assumption is never authorization. Never include secret values in a plan or require deployment, publication, deletion or spending without the person's authorization for that action. Plan approval does not expand that authorization. Preserve prohibitions such as "do not publish" as conditions.

## Extract every condition

Map every original condition to criteria before adding anything from context. Treat the original message, explicit amendments and requirements explicitly incorporated from referenced material as the authoritative request. For a condition quoted from referenced material, identify its path or link in the brief. Give each independent condition a criterion, or preserve the entire compound condition with a check covering every part. Keep the complete exact original wording in `source: {kind: "request", quote: "..."}`. Preserve ordering, quantifiers such as "every X in Y", counts, exclusions, exceptions and negative conditions. A paraphrase that drops "in stream order" does not cover that condition.

Then add criteria needed to reach the requested goal that the collected context establishes. Mark these separately with `source: {kind: "context", ref: "the input or context reference", reason: "why the goal requires this condition"}`. Each additional condition needs evidence and a connection to the goal. Added criteria never replace original conditions. Keep reversible choices you made in `assumptions`, not disguised as the person's requirements.

## Write a self-contained handoff

The Executor does not have Main's conversation. Write the brief with the goal, exact input paths or links, affected files or areas, deliverables, the complete scope of "every X in Y", constraints, explicit things not to do, and when to stop. Keep requested prohibitions in the conditions as well as naming them in `nonGoals` or `stop` where appropriate. Do not leave a path, subset, dependency or forbidden action for the Executor to infer. The core appends the approved plan and all its checks to the Assignment brief.

Every criterion carries a check. For a `command`, give exact argv runnable in the Ticket's working directory, the expected exit code (default 0), and an output pattern when it matters. Use checks that cover the requested normal and failure cases, including invalid input and absence of forbidden effects. Check all required content, order, counts and exclusions. File existence proves existence only: when content matters, supplement the artifact criterion with a command that inspects that content. Do not replace a content requirement with a file-exists check. A check may invoke a test or validator the work will create; name its path and required cases in the planned work and distinguish it from a check already runnable.

Use `owner` with a concrete `check.reason` only when a person's judgment is needed and an executable check cannot decide the criterion. This is an acceptance judgment over a specified deliverable that waits in the Inbox, separate from `assumptions`, which record reversible choices already made. Do not defer a decision needed to define the work to an owner check, label a discoverable fact as an owner decision, or silently default a decision the person must make.

## Check before submission

Compare the original request with the finished plan condition by condition. Every original condition must have a matching criterion, its complete quotation and a check covering all of it. Confirm that context additions are attributed separately; each check tests the stated requirement, including its relevant normal and failure cases; content requirements have content checks; owner judgments and assumptions are separate; and the brief stands alone. Fix omissions before calling `create_ticket` or `plan`. After rejection, fix the rejected part and retain the unaffected original conditions.

With approval on, announce the approval wait when the tool says the plan is pending. With approval off, the core starts the Ticket immediately. Do not add another approval step. An approved plan is fixed: failed checks require evidence and corrections to the work; a criterion that is itself wrong must be reported to its owner rather than changed by the Executor.
