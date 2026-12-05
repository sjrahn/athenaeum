// events.ts — what a command reports while it runs: a bus with sinks (the terminal in text mode, a collector in tests).
import type { Io } from "./io.ts";
import type { Clock, EventBus, EventLevel, EventSink, KitEvent } from "./types.ts";

const RANK: Record<EventLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export function createEventBus(clock: Clock): EventBus {
  const sinks = new Set<EventSink>();
  return {
    emit(e) {
      const stamped: KitEvent = { ...e, ts: e.ts ?? clock.iso() };
      for (const s of sinks) s(stamped);
    },
    subscribe(s) {
      sinks.add(s);
      return () => void sinks.delete(s);
    },
  };
}

/** `-q` → warn and above; default → info and above; `-v` → everything. */
export function levelFor(verbose: number, quiet: boolean): EventLevel {
  if (quiet) return "warn";
  return verbose > 0 ? "debug" : "info";
}

export function textSink(io: Io, min: EventLevel): EventSink {
  return (e) => {
    if (RANK[e.level] < RANK[min]) return;
    io.err(`${e.level === "info" ? "" : `${e.level}: `}${e.msg}\n`);
  };
}

/** A long run's progress on the event bus: each item at debug, and a count at info no more often than every `every` ms
 * — the item done of the total, and what the caller adds. A run that ends sooner prints nothing at info. */
export function progressOf(
  events: EventBus,
  kind: string,
  total: number,
  every = 5000,
  now: () => number = () => performance.now(),
): (item: string, extra?: string) => void {
  let last = now();
  let n = 0;
  return (item, extra = "") => {
    n++;
    events.emit({ kind, level: "debug", msg: item });
    if (now() - last < every) return;
    last = now();
    events.emit({ kind, level: "info", msg: `${kind}: ${n} of ${total}${extra}` });
  };
}

export function collectSink(): EventSink & { events: KitEvent[] } {
  const events: KitEvent[] = [];
  const sink = ((e: KitEvent) => void events.push(e)) as EventSink & { events: KitEvent[] };
  sink.events = events;
  return sink;
}
