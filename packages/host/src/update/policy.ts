// Recommend a published release without access to the installation, pin or launcher.
import { newerRelease } from "./versions.ts";

/** The launcher has already selected one stable main release. Its tag is the only public candidate ID. */
export type ReleasePolicy = (input: {
  readonly installed: string;
  readonly candidate: string;
}) => { readonly targetId?: string; readonly explanation: string };

/** Recommend only a strict upgrade from the installed version. */
export const recommendRelease: ReleasePolicy = ({ installed, candidate }) =>
  newerRelease(candidate, installed)
    ? { targetId: candidate, explanation: `${installed} → ${candidate}` }
    : { explanation: `${installed}보다 새로운 릴리스가 없습니다` };
