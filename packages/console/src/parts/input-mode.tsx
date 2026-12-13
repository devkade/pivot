// How a person's own message reaches a turn that is already going: the settings file's `input.mode`, the choice every
// start applies. Every redraw comes from the host's answer, never from what was clicked; a refused write re-reads the file.
import { useImperativeHandle, useState } from "react";
import { message } from "../state/actions/context.ts";
import { panelStyles, type PanelSectionProps } from "./panel-section.ts";

const MODES: Readonly<Record<string, { readonly label: string; readonly note: string }>> = {
  queue: { label: "대기 (queue)", note: "실행 중인 턴이 끝난 뒤에 읽습니다. 지금까지의 동작입니다." },
  steer: { label: "끼어들기 (steer)", note: "실행 중인 턴에 다음 도구 호출 경계에서 곧바로 들어가 방향을 바꿉니다." },
};
const APPLIED: Readonly<Record<string, string>> = {
  live: "저장했습니다. 실행 중인 Pivot에 바로 적용했습니다.",
  restart: "저장했습니다. 실행 중인 Pivot이 없어 다음 시작 시 적용됩니다.",
  unchanged: "이미 같은 설정이라 변경하지 않았습니다.",
};

interface InputRow {
  readonly mode: string;
  readonly path: string;
  readonly inEffect: boolean;
}

/** The host's answer for the Input section: the mode the settings file holds. */
export async function readInputMode(api: PanelSectionProps["api"]): Promise<InputRow> {
  const answer = await api<{ input: InputRow }>("/api/input");
  return answer.input;
}

/** One row: the mode the file holds, the file, and the two choices, with what the held mode does. */
export function InputModeView({ row, note, error, busy, send }: { readonly row: InputRow; readonly note: string; readonly error: string; readonly busy: boolean; readonly send: (mode: string) => Promise<void> }) {
  return (
    <>
      <p className={panelStyles.lead}>
        콘솔과 메신저로 보낸 메시지가 Main과 Ticket Executor에 들어가는 기본 방식입니다. 설정 파일의 input.mode에 저장되고, 다음 시작도 같은 값을 읽습니다.
      </p>
      {note && <p className={panelStyles.note}>{note}</p>}
      {error && <p className={panelStyles.error}>{error}</p>}
      <div className={`ext-row input-row items-center gap-3 ${panelStyles.row}`}>
        <div className={`ext-name flex-col gap-0 ${panelStyles.name}`}>
          <span className={`input-mode ${panelStyles.id}`}>{MODES[row.mode]?.label ?? row.mode}</span>
          <span className={`input-path ${panelStyles.meta}`}>{`${row.path} · ${row.inEffect ? "적용 중" : "아직 적용되지 않음"}`}</span>
        </div>
        <div className={panelStyles.controls}>
          <select
            className="input-mode-select min-w-0 max-w-none rounded-sm border border-solid border-soft bg-paper px-1 text-xs disabled:opacity-60 phone:text-[16px]"
            aria-label="입력 기본 방식"
            value={row.mode}
            disabled={busy}
            onChange={(event) => void send(event.currentTarget.value)}
          >
            {Object.entries(MODES).map(([value, mode]) => <option key={value} value={value}>{mode.label}</option>)}
          </select>
        </div>
      </div>
      <p className={panelStyles.lead}>{MODES[row.mode]?.note ?? ""}</p>
    </>
  );
}

/** The Input section of Settings. */
export function InputMode({ api, ref }: PanelSectionProps) {
  const [row, setRow] = useState<InputRow>();
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      setRow(await readInputMode(api));
    } catch (failure) {
      setError(message(failure));
      setRow((previous) => previous ?? { mode: "queue", path: "", inEffect: false });
    }
  }
  useImperativeHandle(ref, () => load);

  async function send(mode: string) {
    setBusy(true);
    setError("");
    setNote("");
    try {
      const result = await api<{ row: InputRow; applied: string; warning?: string }>("/api/input", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      // The row the host answered with is drawn at once, so the control never shows the old mode beside a saved note
      // while the re-read is still out.
      setRow(result.row);
      setNote(`${APPLIED[result.applied] ?? result.applied}${result.warning === undefined ? "" : ` — ${result.warning}`}`);
      await load();
    } catch (failure) {
      setError(message(failure));
      // A refused write changed nothing: show what the file really holds.
      await load();
    }
    setBusy(false);
  }

  if (row === undefined) return null;
  return <InputModeView row={row} note={note} error={error} busy={busy} send={send} />;
}
