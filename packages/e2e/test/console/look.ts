// The look rules of the console (#160), measured in the page: contrast, the type scale, the spacing grid, target sizes,
// sideways overflow, running animations, headings, live regions and uppercase transforms. `measureLook` runs inside the
// browser (`page.evaluate`), so it closes over nothing; `focusRing` reads one focused element the same way.

export interface LookRules {
  /** The element whose subtree is measured; `#app` unless a full-page overlay is what is in front. */
  readonly root?: string;
  /** The type scale's steps, in px: every rendered font size is one of them. */
  readonly scale: readonly number[];
  /** The smallest a target may be, in px, on either side. */
  readonly target: number;
  /** A text field's size, in px, where it must not let the browser zoom (the phone), else undefined. */
  readonly fieldPx?: number;
}

export interface LookReport {
  readonly checked: { readonly text: number; readonly targets: number; readonly spacing: number };
  readonly contrast: readonly string[];
  readonly type: readonly string[];
  readonly spacing: readonly string[];
  readonly targets: readonly string[];
  readonly overflow: readonly string[];
  readonly animations: readonly string[];
  readonly h1: number;
  readonly liveRegions: readonly string[];
  readonly statusLines: number;
  readonly uppercase: readonly string[];
  readonly backgrounds: readonly string[];
  /** Controls with no name a screen reader can say: no label and no word in their text (an icon or a lone glyph). */
  readonly unnamed: readonly string[];
}

/** The type scale's steps and the smallest target, measured at a window wider than a phone. */
export const DESKTOP_RULES: LookRules = { scale: [11, 13, 15, 19, 22], target: 24 };
/** The same on a phone, where a text field must also keep the browser from zooming into it. */
export const PHONE_RULES: LookRules = { scale: [11, 13, 15, 16, 19, 22], target: 44, fieldPx: 16 };

export function measureLook(rules: LookRules): LookReport {
  const app = document.querySelector(rules.root ?? "#app")!;
  const EPS = 0.5;
  const style = (el: Element, pseudo?: string) => getComputedStyle(el, pseudo);
  const desc = (el: Element | null | undefined): string => {
    if (!el) return "(none)";
    const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
    return `${el.localName}${el.id ? `#${el.id}` : ""}${[...el.classList].slice(0, 2).map((c) => `.${c}`).join("")} "${name}"`;
  };
  type Box = { left: number; top: number; right: number; bottom: number };
  const viewport: Box = { left: 0, top: 0, right: document.documentElement.clientWidth, bottom: document.documentElement.clientHeight };
  const meet = (a: Box, b: Box): Box => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
  const solid = (r: Box) => r.right - r.left > EPS && r.bottom - r.top > EPS;
  // The part of `rect` a person can see: inside the viewport and inside every ancestor that clips.
  const seen = (el: Element, rect: Box): Box | undefined => {
    let r = meet(rect, viewport);
    for (let n = el.parentElement; n && solid(r); n = n.parentElement) {
      const s = style(n);
      if (s.overflowX !== "visible" || s.overflowY !== "visible") r = meet(r, n.getBoundingClientRect());
    }
    return solid(r) ? r : undefined;
  };
  const shown = (el: Element) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !el.closest("[inert]");

  // Colours: any CSS colour, read back as sRGB through a canvas pixel.
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  type Rgba = { r: number; g: number; b: number; a: number };
  const cache = new Map<string, Rgba>();
  const parse = (css: string): Rgba => {
    const hit = cache.get(css);
    if (hit) return hit;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data as unknown as number[];
    const color = { r: r!, g: g!, b: b!, a: a! / 255 };
    cache.set(css, color);
    return color;
  };
  const over = (c: Rgba, b: Rgba): Rgba => ({ r: c.r * c.a + b.r * (1 - c.a), g: c.g * c.a + b.g * (1 - c.a), b: c.b * c.a + b.b * (1 - c.a), a: 1 });
  const lum = (c: Rgba) => {
    const f = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a: Rgba, b: Rgba) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  const backdrop = (el: Element): Rgba => {
    const layers: Rgba[] = [];
    for (let n: Element | null = el; n; n = n.parentElement) {
      const c = parse(style(n).backgroundColor);
      if (c.a > 0) layers.push(c);
      if (c.a === 1) break;
    }
    if (layers.at(-1)?.a !== 1) layers.push(parse(style(document.documentElement).backgroundColor || "#fff"));
    return layers.reverse().reduce((b, c) => over(c, b));
  };

  // Every piece of text a person can see, with the element that styles it; empty fields show their placeholder.
  type Glyph = { el: Element; placeholder: boolean; field: boolean };
  const glyphs: Glyph[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const el = node.parentElement;
    if (!el || !node.data.trim() || el.closest("script,style,option,svg,textarea") || !shown(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    if ([...range.getClientRects()].some((r) => seen(el, r))) glyphs.push({ el, placeholder: false, field: false });
  }
  for (const el of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input:not([type=hidden],[type=checkbox],[type=radio]),textarea")) {
    if (!shown(el) || !seen(el, el.getBoundingClientRect())) continue;
    if (el.value) glyphs.push({ el, placeholder: false, field: true });
    else if (el.placeholder) glyphs.push({ el, placeholder: true, field: true });
  }
  for (const el of document.querySelectorAll("select")) if (shown(el) && seen(el, el.getBoundingClientRect())) glyphs.push({ el, placeholder: false, field: true });

  const contrast: string[] = [];
  const type: string[] = [];
  const uppercase = new Set<string>();
  for (const { el, placeholder, field } of glyphs) {
    const s = style(el, placeholder ? "::placeholder" : undefined);
    let opacity = 1;
    for (let n: Element | null = el; n; n = n.parentElement) opacity *= Number(style(n).opacity);
    const fg = parse(s.webkitTextFillColor || s.color);
    const bg = backdrop(el);
    const px = parseFloat(s.fontSize);
    const need = px >= 24 || (px >= 18.66 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
    const got = ratio(over({ ...fg, a: fg.a * opacity }, bg), bg);
    if (got < need) contrast.push(`${desc(el)}${placeholder ? " placeholder" : ""}: ${got.toFixed(2)} < ${need}`);
    if (!rules.scale.some((step) => Math.abs(px - step) <= 0.1)) type.push(`${desc(el)}: ${px}px`);
    if (field && rules.fieldPx !== undefined && Math.abs(parseFloat(style(el).fontSize) - rules.fieldPx) > 0.1) type.push(`${desc(el)}: field at ${style(el).fontSize}`);
    if (/uppercase|capitalize/.test(style(el).textTransform)) uppercase.add(desc(el));
  }

  // Spacing: 0, 1 px, 2 px or a multiple of 4 px, on everything drawn (an auto margin resolves to anything).
  const spacing = new Map<string, number>();
  let spacingChecked = 0;
  const sides = ["padding-top", "padding-right", "padding-bottom", "padding-left", "margin-top", "margin-right", "margin-bottom", "margin-left", "row-gap", "column-gap"];
  const insets = ["top", "right", "bottom", "left"];
  for (const el of [app, ...app.querySelectorAll("*")]) {
    if (!shown(el) || el.closest("svg")) continue;
    const s = style(el);
    const specified = (el as HTMLElement).computedStyleMap?.();
    for (const prop of [...sides, ...(s.position === "static" ? [] : insets)]) {
      const value = s.getPropertyValue(prop);
      if (!/^-?[\d.]+px$/.test(value)) continue;
      spacingChecked += 1;
      const n = Math.abs(parseFloat(value));
      if (n <= 2.01 || Math.abs(n / 4 - Math.round(n / 4)) < 0.01) continue;
      const declared = String(specified?.get(prop) ?? "");
      if (declared === "auto" || declared.includes("%")) continue;
      const key = `${desc(el)} ${prop} ${value}`;
      spacing.set(key, (spacing.get(key) ?? 0) + 1);
    }
  }

  // Targets: everything a person can press or type in, by its box.
  const controls = 'button,a[href],input:not([type=hidden]),select,textarea,summary,[role=button],[role=tab],[role=link],[role=option],[role=menuitem],[role=switch],[tabindex]:not([tabindex="-1"])';
  // A link inside running text is exempt, as WCAG's target-size rule exempts it: padding it would break the sentence.
  const inline = (el: Element) => el.matches(".prose a") && style(el).display === "inline";
  const pressable = [...app.querySelectorAll(controls), ...document.querySelectorAll(".skip-link")].filter(
    (el) => !(el as HTMLButtonElement).disabled && !inline(el) && shown(el) && seen(el, el.getBoundingClientRect()),
  );
  const unnamed = [...new Set(pressable)]
    .filter((el) => !el.getAttribute("aria-label")?.trim() && !el.getAttribute("aria-labelledby") && !(el as HTMLInputElement).labels?.length && !/\p{L}/u.test(el.textContent ?? ""))
    .map(desc);
  const targets: string[] = [];
  for (const el of new Set(pressable)) {
    const r = el.getBoundingClientRect();
    if (r.width < rules.target - EPS || r.height < rules.target - EPS) targets.push(`${desc(el)}: ${r.width.toFixed(1)}x${r.height.toFixed(1)}`);
  }

  // Sideways overflow: the page scrolls sideways, or a drawn box reaches past the viewport's right edge.
  const overflow: string[] = [];
  if (document.documentElement.scrollWidth > document.documentElement.clientWidth) overflow.push(`page: ${document.documentElement.scrollWidth} > ${document.documentElement.clientWidth}`);
  for (const el of app.querySelectorAll("*")) {
    if (!shown(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > viewport.right + EPS && seen(el, { ...r, right: Math.min(r.right, viewport.right + 1e6) }) && style(el).position !== "fixed") {
      let scroller = false;
      for (let n = el.parentElement; n; n = n.parentElement) if (/auto|scroll|hidden|clip/.test(style(n).overflowX)) scroller = true;
      if (!scroller) overflow.push(`${desc(el)}: right ${r.right.toFixed(0)}`);
    }
  }

  void document.documentElement.offsetWidth;
  const animations = document
    .getAnimations()
    .filter((a) => a.playState === "running" || a.pending)
    .map((a) => `${desc((a.effect as KeyframeEffect | null)?.target as Element | null)}: ${(a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty ?? "animation"}`);

  const backgrounds: string[] = [];
  for (const el of [app, ...app.querySelectorAll("*")]) {
    for (const pseudo of [undefined, "::before", "::after"]) if (style(el, pseudo).backgroundImage !== "none") backgrounds.push(`${desc(el)}${pseudo ?? ""}`);
  }

  return {
    checked: { text: glyphs.length, targets: pressable.length, spacing: spacingChecked },
    contrast,
    type,
    spacing: [...spacing.keys()],
    targets,
    overflow,
    animations,
    h1: [...document.querySelectorAll("h1")].filter(shown).length,
    liveRegions: [...document.querySelectorAll("[aria-live],[role=alert],[role=log],[role=marquee],[role=timer]")].map(desc),
    statusLines: document.querySelectorAll('[role="status"]').length,
    uppercase: [...uppercase],
    backgrounds,
    unnamed,
  };
}

/**
 * The focused element's ring, or why it has none: a ring at least 2 px wide, drawn inside the element (so no scrolling
 * parent clips it) or around a field's frame (the composer's text field shows focus on `.composer-frame`).
 */
export function focusRing(): string | undefined {
  const el = document.activeElement;
  if (!el || el === document.body) return "nothing focused";
  const name = `${el.localName}${[...el.classList].slice(0, 2).map((c) => `.${c}`).join("")} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30)}"`;
  const frame = el.matches("textarea") ? (el.closest(".composer-frame") ?? el) : el;
  const s = getComputedStyle(frame);
  const width = parseFloat(s.outlineWidth);
  if (s.outlineStyle === "none" || !(width >= 2)) return `${name}: no 2 px ring (outline ${s.outline})`;
  if (parseFloat(s.outlineOffset) > -width) {
    // An outer ring must stay inside every clipping ancestor.
    const grow = width + Math.max(0, parseFloat(s.outlineOffset));
    const r = frame.getBoundingClientRect();
    for (let n = frame.parentElement; n; n = n.parentElement) {
      const p = getComputedStyle(n);
      if (p.overflowX === "visible" && p.overflowY === "visible") continue;
      const q = n.getBoundingClientRect();
      if (r.left - grow < q.left - 0.5 || r.right + grow > q.right + 0.5 || r.top - grow < q.top - 0.5 || r.bottom + grow > q.bottom + 0.5) return `${name}: ring clipped by ${n.localName}.${n.className}`;
    }
  }
  return undefined;
}
