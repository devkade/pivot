// exp10 이후 같은 DB를 다시 열어, 끝난 Ticket task 기록(input, result)이 남는지 확인
import { createRegistry, defineExtension, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ctx, makeModels } from "./common.ts";
const { models } = makeModels(() => { throw new Error("no model"); }, 1);
const h = await Harness.open(await openNodeSqliteStorage("/tmp/spike-b/k10.sqlite"), { models, registry: createRegistry() }, ctx);
const t: any = await h.getTask(7 as any, ctx);
console.log("재시작 뒤 끝난 T1 기록 input ", JSON.stringify(t?.input));
console.log("재시작 뒤 끝난 T1 기록 outcome", JSON.stringify(t?.state?.outcome));
await h.close(ctx);
