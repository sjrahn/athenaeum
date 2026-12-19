// context.ts — what a verb opens: the instance and its chain, the host's local store and custody index.
import { statSync } from "node:fs";
import { join } from "node:path";
import { type CustodyIndex, type LocalStore, openIndex, openLocalStore } from "@ath/custody";
import { type Instance, openInstance } from "@ath/engine/instance/instance.ts";
import { requireSupport } from "@ath/engine/instance/support.ts";
import { AthError } from "@ath/kit/errors.ts";
import { acquireLocks } from "@ath/kit/locks.ts";
import type { KitCtx } from "@ath/kit/types.ts";

export function instanceOf(ctx: KitCtx, diagnostic?: "instance" | "vocab"): Instance {
  if (!ctx.root) throw new AthError("CONFIG", "no instance (--root, $ATHENAEUM_ROOT, or an athenaeum.yaml above the cwd)");
  const inst = openInstance(ctx.root, ctx.host);
  if (!diagnostic) requireSupport(inst, ctx.host);
  return inst;
}

export const localStore = (ctx: KitCtx): LocalStore => openLocalStore(ctx.host.data);
/** The host's custody index; a verb that does not hold the `index` lock takes it should the index need rebuilding. */
export function custodyIndex(ctx: KitCtx): CustodyIndex {
  const path = join(ctx.host.state, "index.sqlite");
  const held = ctx.held?.includes("index");
  // On a new host there are no beliefs yet. A reader can observe that empty state
  // without creating a writable database beside a daemon that has not inventoried yet.
  if (!held && !statSync(path, { throwIfNoEntry: false })) return openIndex(":memory:");
  return openIndex(path, () =>
    held ? null : acquireLocks(() => ctx.host.state, ["index"], ctx.wall.now(), process.pid, ctx.indexWriter, ctx.host.runtime),
  );
}
