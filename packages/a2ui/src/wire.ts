// The A2UI v1.0 wire types a Pivot surface is stored as. The three messages are the official `@a2ui/web_core/v1_0`
// types; a component payload and a bound value are Pivot's own spelling of what the core writes inside them, so the
// builders, the gate and the page's frame name one type without depending on the library's `any`.

import type { CreateSurfaceMessage, DynamicValue, UpdateComponentsMessage, UpdateDataModelMessage } from "@a2ui/web_core/v1_0";

/** The three official A2UI v1.0 messages a surface is built from: create, update the components, write the data model. */
export type { CreateSurfaceMessage, UpdateComponentsMessage, UpdateDataModelMessage };

/** One prop value of a component: a literal value, or a `@path` binding to the surface's data model. */
export type SurfaceValue = DynamicValue;

/** One entry of a stored surface's flat component list: its id, its catalog component, and its props. */
export interface SurfaceComponent {
  readonly id: string;
  readonly component: string;
  readonly [prop: string]: SurfaceValue | undefined;
}

/** The messages one surface is built from, in the order a renderer applies them. */
export type SurfaceMessage = CreateSurfaceMessage | UpdateComponentsMessage | UpdateDataModelMessage;

/** One surface as stored: the messages the core wrote, and the page draws. */
export interface ReportSurface {
  readonly messages: readonly SurfaceMessage[];
}
