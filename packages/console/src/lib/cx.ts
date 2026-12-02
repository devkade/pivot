/** Joins the class names that are set: `cx("row", active && "active")`. */
export function cx(...names: readonly (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(" ");
}
