// These choices are the host's, not a conversation's: every start applies `models.main` and `models.executor` from
// Settings. Every redraw comes from the host's answer, never from what was clicked; a refused write re-reads the file.
import { useImperativeHandle, useState } from "react";
import { message } from "../state/actions/context.ts";
import { modelName, thinkingLabel } from "../state/model.ts";
import type { Agent, CatalogueItem, ModelRef } from "../state/types.ts";
import { panelStyles, type PanelSectionProps } from "./panel-section.ts";

const ROLES: Readonly<Record<string, string>> = { main: "Main", executor: "Executor (새 Ticket)" };
const APPLIED: Readonly<Record<string, string>> = {
  live: "저장했습니다. 실행 중인 Pivot에 바로 적용했습니다.",
  restart: "저장했습니다. 실행 중인 Pivot이 없어 다음 시작 시 적용됩니다.",
  unchanged: "이미 같은 설정이라 변경하지 않았습니다.",
};

interface RoleRow {
  readonly role: string;
  readonly model: ModelRef;
  readonly thinkingLevel?: string;
  readonly inheritedThinkingLevel?: string;
  readonly builtinModel?: ModelRef;
  readonly builtinThinkingLevel?: string;
  readonly path: string;
  readonly inEffect: boolean;
}

interface Option {
  readonly value: string;
  readonly label: string;
}

interface ModelChange {
  // Left out when only the level changes: the host keeps the model the file holds, so a stale row cannot write one back.
  readonly model?: ModelRef;
  readonly thinkingLevel?: string | null;
}

const attribution = (row: Pick<RoleRow, "inEffect" | "path">): string => `${row.path} · ${row.inEffect ? "적용 중" : "아직 적용되지 않음"}`;

function modelOptions(row: Pick<RoleRow, "model">, catalogue: readonly CatalogueItem[]) {
  const value = modelName(row.model);
  const groups = new Map<string, Option[]>();
  let offered = false;
  for (const item of catalogue) {
    const optionValue = modelName(item);
    if (item.provider === row.model.provider && item.model === row.model.model) offered = true;
    let group = groups.get(item.provider);
    if (group === undefined) {
      group = [];
      groups.set(item.provider, group);
    }
    group.push({ value: optionValue, label: `${item.model} · ${item.contextWindow.toLocaleString("ko-KR")} 토큰` });
  }
  // A model the provider no longer offers is still what the file holds: name it instead of showing another model.
  const stale = offered ? undefined : { value, label: `${value} (현재 제공되지 않음)` };
  return { value, stale, groups };
}

// Clearing a level removes only that role's key; the Executor then inherits the shared default.
function levelOptions(row: RoleRow, catalogue: readonly CatalogueItem[]) {
  const target = row.builtinThinkingLevel === undefined ? row.builtinModel ?? row.model : row.model;
  const model = catalogue.find((item) => item.provider === target.provider && item.model === target.model);
  const level = row.thinkingLevel;
  const fallback = { value: "", label: row.role === "executor" ? `상속 (${row.inheritedThinkingLevel === undefined ? "기본값" : thinkingLabel(row.inheritedThinkingLevel)})` : `기본 사고 수준${level === undefined ? "" : ` (${thinkingLabel(level)})`}` };
  const levels = model?.thinkingLevels ?? [];
  const stale = row.role === "executor" && level !== undefined && !levels.includes(level) ? [{ value: level, label: `${thinkingLabel(level)} (현재 지원되지 않음)`, disabled: true }] : [];
  return { value: row.role === "main" && level !== undefined && !levels.includes(level) ? "" : level ?? "", options: [fallback, ...stale, ...levels.map((value) => ({ value, label: thinkingLabel(value) }))] };
}

const SELECT = "model-select min-w-0 max-w-none rounded-sm border border-solid border-soft bg-paper px-1 text-xs disabled:opacity-60 phone:text-[16px]";
// The model select takes the room; the level select, whose labels are short, stays narrow.
const modelSelectClass = `${SELECT} flex-[1_1_192px]`;
const levelSelectClass = `${SELECT} flex-[0_1_128px]`;

function ModelRow({ row, catalogue, busy, send }: { readonly row: RoleRow; readonly catalogue: readonly CatalogueItem[]; readonly busy: boolean; readonly send: (role: string, change: ModelChange) => Promise<void> }) {
  const models = modelOptions(row, catalogue);
  const levels = levelOptions(row, catalogue);
  const role = ROLES[row.role] ?? row.role;
  // Stack the name above the wider controls; Extensions keeps them side by side.
  return (
    <div className={`ext-row model-row flex-col items-stretch gap-2 ${panelStyles.row}`}>
      <div className={`ext-name flex-row flex-wrap items-baseline gap-2 ${panelStyles.name}`}>
        <span className={`ext-id ${panelStyles.id}`}>{role}</span>
        <span className={`ext-package ${panelStyles.meta}`}>{attribution(row)}</span>
      </div>
      <div className={`${panelStyles.controls} flex-wrap`}>
        <select
          className={modelSelectClass}
          aria-label={`${role} 모델`}
          disabled={busy}
          value={models.value}
          onChange={(event) => {
            const value = event.currentTarget.value;
            const at = value.indexOf("/");
            if (at > 0) void send(row.role, { model: { provider: value.slice(0, at), model: value.slice(at + 1) } });
          }}
        >
          {models.stale && <option value={models.stale.value}>{models.stale.label}</option>}
          {Array.from(models.groups, ([provider, items]) => (
            <optgroup key={provider} label={provider}>
              {items.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </optgroup>
          ))}
        </select>
        {levels && (
          <select
            className={levelSelectClass}
            aria-label={`${role} 사고 수준`}
            disabled={busy}
            value={levels.value}
            onChange={(event) => {
              const level = event.currentTarget.value;
              void send(row.role, { thinkingLevel: level === "" ? null : level });
            }}
          >
            {levels.options.map((option) => <option key={option.value} value={option.value} disabled={"disabled" in option && option.disabled === true}>{option.label}</option>)}
          </select>
        )}
      </div>
      {row.builtinModel && (
        <p className="wrap-anywhere text-xs text-mute">
          모델 선택은 Executor 기본값을 변경합니다. {row.builtinThinkingLevel === undefined
            ? `사고 수준 목록은 내장 모델 ${modelName(row.builtinModel)} 기준입니다.`
            : `내장 모델은 ${modelName(row.builtinModel)}입니다. 사고 수준 목록은 기본 모델 기준입니다.`}
        </p>
      )}
      {row.builtinThinkingLevel !== undefined && <p className="wrap-anywhere text-xs text-mute">실제 built-in Executor에는 executors.builtin.thinking ({thinkingLabel(row.builtinThinkingLevel)})이 우선 적용됩니다.</p>}
    </div>
  );
}

/** The two reads the section draws from. The catalogue is host-wide, but its route still asks which conversation is reading it. */
export async function readModels(api: PanelSectionProps["api"]): Promise<{ roles: readonly RoleRow[]; catalogue: readonly CatalogueItem[] }> {
  const [answer, agents] = await Promise.all([api<{ roles: readonly RoleRow[] }>("/api/models"), api<Agent>("/api/agents?conversation=main")]);
  return { roles: answer.roles, catalogue: agents.catalogue?.items ?? [] };
}

interface ViewProps {
  readonly roles: readonly RoleRow[];
  readonly catalogue: readonly CatalogueItem[];
  readonly note: string;
  readonly error: string;
  readonly busy: boolean;
  readonly send: (role: string, change: ModelChange) => Promise<void>;
}

export function ModelsView({ roles, catalogue, note, error, busy, send }: ViewProps) {
  return (
    <>
      <p className={panelStyles.lead}>
        Main과 Executor의 모델은 Settings 파일에서 정합니다. 시작할 때와 같은 검사를 거친 뒤 실행 중인 Pivot에 바로 적용하며, 다시 시작해도 같은 값을 사용합니다. Main의 사고 수준은 이 파일의 기본값입니다. Main과 별도 수준을 지정하지 않은 Executor가 이 값을 사용합니다.
      </p>
      {note && <p className={panelStyles.note}>{note}</p>}
      {error && <p className={panelStyles.error}>{error}</p>}
      {roles.map((row) => <ModelRow key={row.role} row={row} catalogue={catalogue} busy={busy} send={send} />)}
      <p className={panelStyles.lead}>이미 실행 중인 Ticket은 현재 실행의 모델을 유지합니다. 여기서 고른 Executor 기본 모델은 별도 모델을 지정하지 않은 Executor의 다음 실행부터 적용됩니다.</p>
    </>
  );
}

export function Models({ api, modelSaved, ref }: PanelSectionProps) {
  const [roles, setRoles] = useState<readonly RoleRow[]>();
  const [catalogue, setCatalogue] = useState<readonly CatalogueItem[]>([]);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const read = await readModels(api);
      setRoles(read.roles);
      setCatalogue(read.catalogue);
    } catch (failure) {
      setError(message(failure));
      setRoles((previous) => previous ?? []);
    }
  }
  useImperativeHandle(ref, () => load);

  async function send(role: string, body: ModelChange) {
    setBusy(true);
    setError("");
    setNote("");
    try {
      const result = await api<{ row: RoleRow; applied: string; warning?: string }>("/api/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role, ...body }),
      });
      setRoles((previous) => previous?.map((row) => (row.role === result.row.role ? result.row : row)));
      await load();
      void modelSaved?.(result.row.role);
      setNote(`${ROLES[result.row.role] ?? result.row.role}: ${APPLIED[result.applied] ?? result.applied}${result.warning === undefined ? "" : ` — ${result.warning}`}`);
    } catch (failure) {
      setError(`${ROLES[role] ?? role}: ${message(failure)}`);
      // A refused write changed nothing: show what the file really holds.
      await load();
    }
    setBusy(false);
  }

  if (roles === undefined) return null;
  return <ModelsView roles={roles} catalogue={catalogue} note={note} error={error} busy={busy} send={send} />;
}
