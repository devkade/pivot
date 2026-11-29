# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the GitHub labels on `devkade/pivot`. An open issue carries exactly one of them; change it with `gh issue edit <n> --remove-label <old> --add-label <new>`.

|Label in mattpocock/skills|Label in our tracker|Meaning|
|---|---|---|
|`needs-triage`|`needs-triage`|Maintainer needs to evaluate this issue|
|`needs-info`|`needs-info`|Waiting on reporter for more information|
|`ready-for-agent`|`ready-for-agent`|Fully specified, ready for an AFK agent|
|`ready-for-human`|`ready-for-human`|Requires human implementation|
|`wontfix`|`wontfix`|Will not be actioned|

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label from this table.

Closing an issue is `gh issue close <n> --reason completed`; `wontfix` is the label plus `gh issue close <n> --reason "not planned"`. A claimed issue is an open issue with an assignee. The type labels (`task`, `bug`, `research`, `grilling`, `prototype`, `spec`, `map`) and the `area:<feature-slug>` labels sit beside the triage label and are not roles.
