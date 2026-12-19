// Build Interview messages and their stable answer slots for the Console and Core.
import type { InterviewInput, InterviewQuestion } from "@pivot/extension-api";
import { SURFACE_CATALOGS } from "@pivot/extension-api/surface";
import { uax31ComponentId } from "./ids.ts";
import type { SurfaceComponent, SurfaceMessage, SurfaceValue } from "./wire.ts";

/** Older choices imply their kind by carrying options. */
export const questionKind = (question: InterviewQuestion): "choice" | "text" => question.kind ?? (question.options === undefined ? "text" : "choice");

/** Stored numbers survive partial answers. Assign missing slots in the original order before filtering old cards. */
export function cardNumbering() {
  let last = 0;
  return (stored?: number) => {
    const number = stored !== undefined && Number.isSafeInteger(stored) && stored > 0 ? stored : last + 1;
    last = Math.max(last, number);
    return number;
  };
}

/** The same A2UI messages for a stored Ticket Interview and Main's folded question records. */
export function interviewMessages(surfaceId: string, input: {
  readonly interview: InterviewInput;
  readonly questions: readonly { readonly id: string; readonly blocking: boolean }[];
}): SurfaceMessage[] {
  const content = new Map<string, SurfaceValue>();
  const draft: Record<string, SurfaceValue> = {};
  const state: Record<string, SurfaceValue> = {};
  const components: SurfaceComponent[] = [];
  const children: string[] = [];
  const nextNumber = cardNumbering();

  for (const [index, question] of input.interview.questions.entries()) {
    const open = input.questions[index];
    if (open === undefined) throw new RangeError("missing open question");
    const { id, blocking } = open;
    const kind = questionKind(question);
    const numberedOptions =
      kind === "choice" && question.options !== undefined
        ? question.options.map((option) => {
            return {
              number: nextNumber(option.number),
              key: option.key,
              label: option.label,
              result: option.result,
              ...(option.pros === undefined ? {} : { pros: option.pros }),
              ...(option.cons === undefined ? {} : { cons: option.cons }),
              ...(option.recommended === undefined ? {} : { recommended: option.recommended }),
              ...(option.preview === undefined ? {} : { preview: option.preview as unknown as SurfaceValue }),
            };
          })
        : undefined;
    const questionNumber = kind === "choice" ? undefined : nextNumber(question.number);
    content.set(id, {
      text: question.text,
      ...(questionNumber === undefined ? {} : { number: questionNumber }),
      ...(numberedOptions === undefined ? {} : { options: numberedOptions }),
      ...(question.input === undefined ? {} : { input: question.input }),
    });
    draft[id] = kind === "choice" ? [] : "";
    state[id] = { state: "open" };
    const recommended = question.options?.find((option) => option.recommended === true)?.key;
    // The component id is the UAX #31 form of the question id (`q12.1` → `q12_1`); the questionId prop and every data
    // path keep the id the Ticket opened the question under.
    const componentId = uax31ComponentId(id);
    children.push(componentId);
    components.push({
      id: componentId,
      component: "Question",
      questionId: id,
      kind,
      text: { "@path": `/content/questions/${id}/text` },
      ...(kind === "choice"
        ? {
            options: { "@path": `/content/questions/${id}/options` },
            selection: { "@path": `/draft/${id}` },
            ...(recommended === undefined ? {} : { recommended }),
          }
        : { value: { "@path": `/draft/${id}` } }),
      state: { "@path": `/state/${id}/state` },
      blocking,
      ...(question.required === true ? { required: true } : {}),
      ...(question.input === undefined ? {} : { input: question.input }),
    });
  }
  children.push("submit");

  const messages: SurfaceMessage[] = [
    { version: "1.0", createSurface: { surfaceId, catalogId: SURFACE_CATALOGS.interview } },
    {
      version: "1.0",
      updateComponents: {
        surfaceId,
        components: [
          { id: "root", component: "Interview", ...(input.interview.title === undefined ? {} : { title: { "@path": "/content/title" } }), children },
          ...components,
          { id: "submit", component: "Submit", label: "답변 보내기", enabled: { "@path": "/state/canSubmit" } },
        ],
      },
    },
    {
      version: "1.0",
      updateDataModel: {
        surfaceId,
        path: "/",
        value: {
          content: {
            ...(input.interview.title === undefined ? {} : { title: input.interview.title }),
            questions: Object.fromEntries(content),
          },
          draft,
          state: {
            ...state,
            canSubmit: false,
          },
        },
      },
    },
  ];
  return messages;
}
