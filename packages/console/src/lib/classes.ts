// The class strings more than one console part draws: the center column, a report's summary line, its prose, and a
// ticket row's chevron. They live here so one change reaches every shell and every list that draws the same thing.

export const CONVERSATION_CLASS = "center-conversation flex min-h-0 flex-1 flex-col";
export const SUMMARY_CLASS = "flex min-h-(--target) cursor-pointer items-center text-xs text-mute";
export const REPORT_TEXT_CLASS = "report-text prose [word-break:break-word] leading-[1.6]";
export const CHEVRON_CLASS = "chevron inline-block flex-none text-xs leading-auto text-mute transition-transform duration-120 ease-[ease]";
