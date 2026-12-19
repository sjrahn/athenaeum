// dispatch.ts — runCli: global flags, command resolution, then caller → gates → args → locks → run → output → history.
// Never calls process.exit; returns the exit code.
import { type AnyContract, ContractUsageError, contractJsonSchema, parseArgv, usageText } from "@ath/contracts";
import { resolveCaller } from "./caller.ts";
import { clockAt, isoSecond, makeClock, wallClock } from "./clock.ts";
import { errEnvelope, okEnvelope, toAthError } from "./envelope.ts";
import { AthError } from "./errors.ts";
import { createEventBus, levelFor, textSink } from "./events.ts";
import { checkGates, HiddenError, visible } from "./gates.ts";
import { appendHistory } from "./history.ts";
import type { Io } from "./io.ts";
import { journalPending, recoverJournal } from "./journal.ts";
import { acquireLocks } from "./locks.ts";
import type { Registry } from "./registry.ts";
import { findRoot, instanceId } from "./root.ts";
import { type Caller, type CommandDef, type Envelope, ERROR_CODES, type HistoryLine, type KitCtx, type SessionIdentity } from "./types.ts";
import { ATH_VERSION } from "./version.ts";
import { type HostPaths, hostPaths, instanceState } from "./xdg.ts";

export interface DispatchDeps {
  registry: Registry;
  io: Io;
  env: Record<string, string | undefined>;
  cwd: string;
  /** stdin is a terminal. */
  tty: boolean;
  /** The nearest Claude session among the ancestors; absent = none. */
  session?: () => SessionIdentity | null;
  /** Ask at the terminal; absent = admin commands are refused. */
  confirm?: (prompt: string) => Promise<string | null>;
  /** The wall clock (receipts, pass dates, rulings, removals); tests inject one. Absent: the real clock. */
  wall?: () => Date;
  /** History is appended when a root is known; tests may turn it off. */
  history?: boolean;
  prog?: string;
  /** Hand a verb that writes the host index to the host daemon, its single writer while it runs (§18.9.3): the
   * daemon's envelope, or null when no daemon is running and the verb runs here under the index lock. */
  forward?: Forward;
}

export type Forward = (o: { verb: string; args: unknown; root: string | null; cwd: string; caller: Caller }) => Promise<Envelope | null>;

export interface Globals {
  json: boolean;
  verbose: number;
  quiet: boolean;
  root?: string;
  profile?: string;
  now?: string;
  words: string[];
}

const GLOBAL_USAGE = `usage: ath [--json] [-v|-q] [--root PATH] [--profile P] [--now ISO] <words…> [args] [flags]
       ath help [words…] | ath <words…> --help | ath <words…> --schema

global flags (before the command's words):
  --json      print the envelope {ok, cmd, version, elapsed_ms, data | error} instead of text
  -v / -q     more / fewer progress lines on stderr
  --root      the instance root (default: $ATHENAEUM_ROOT, else the nearest athenaeum.yaml above the cwd)
  --profile   narrow the caller's profile (owner · agent · reader); never widens
  --now       fix the clock (ISO-8601) for reproducible output; receipts, passes and rulings keep the wall clock

exit codes: 0 ok · 1 a verdict (check findings, failed bindings) · 64 usage · 66 not found · 69 the daemon is
not running · 70 internal · 71 an external tool failed · 73 a write the contract refuses · 75 busy · 77 denied ·
78 config
`;

export function parseGlobals(argv: readonly string[]): Globals {
  const g: Globals = { json: false, verbose: 0, quiet: false, words: [] };
  let i = 0;
  for (; i < argv.length; i++) {
    const t = argv[i]!;
    if (t === "--json") g.json = true;
    else if (t === "-v") g.verbose++;
    else if (t === "-q") g.quiet = true;
    else {
      const m = /^--(root|profile|now)(?:=(.*))?$/.exec(t);
      if (!m) break;
      let v = m[2];
      if (v === undefined) {
        v = argv[++i];
        if (v === undefined) throw new AthError("USAGE", `--${m[1]}: expected one argument`);
      }
      if (m[1] === "root") g.root = v;
      else if (m[1] === "profile") g.profile = v;
      else g.now = v;
    }
  }
  g.words = argv.slice(i);
  return g;
}

function helpText(registry: Registry, caller: Caller, prog: string, words: string[]): string | null {
  const listed = registry.list().filter((d) => visible(d, caller));
  if (words.length === 0) {
    const groups = registry.groups().filter((g) => listed.some((d) => registry.groupOf(d.contract.key) === g.name));
    const w = Math.max(0, ...groups.map((g) => g.name.length));
    const lines = groups.map((g) => `  ${g.name.padEnd(w)}  ${g.summary}`);
    return `${GLOBAL_USAGE}\ngroups (${prog} help <group> for its commands):\n${lines.join("\n")}\n`;
  }
  const r = registry.resolve(words);
  if (r && r.consumed === words.length && visible(r.def, caller)) return commandHelp(prog, r.def);
  const group = words[0]!;
  const inGroup = listed.filter((d) => registry.groupOf(d.contract.key) === group);
  if (!inGroup.length) return null;
  const w = Math.max(...inGroup.map((d) => d.contract.key.length));
  const lines = inGroup.map((d) => `  ${d.contract.key.replaceAll("-", " ").padEnd(w)}  ${d.meta.summary}`);
  return `${group}:\n${lines.join("\n")}\n`;
}

function commandHelp(prog: string, def: CommandDef): string {
  let s = usageText(prog, def.contract, def.meta.summary);
  if (def.meta.help) s += `\n${def.meta.help.trim()}\n`;
  if (def.meta.examples?.length) s += `\nexamples:\n${def.meta.examples.map((e) => `  ${e}`).join("\n")}\n`;
  s += `\ntier: ${def.meta.tier}${def.meta.mutating ? " · writes" : ""}${def.meta.locks?.length ? ` · locks ${def.meta.locks.join(", ")}` : ""}\n`;
  return s;
}

/** Run one invocation; returns the exit code. */
export async function runCli(argv: readonly string[], deps: DispatchDeps): Promise<number> {
  const io = deps.io;
  const prog = deps.prog ?? "ath";
  const started = performance.now();
  let g: Globals;
  try {
    g = parseGlobals(argv);
  } catch (e) {
    const err = toAthError(e);
    io.err(`${prog}: ${err.message}\n`);
    return err.exit;
  }
  const json = g.json;
  const fail = (cmd: string, e: unknown, caller?: Caller, state?: string | null, words?: string[]): number => {
    const err = toAthError(e);
    if (json) io.out(`${JSON.stringify(errEnvelope(cmd, err, performance.now() - started))}\n`);
    else {
      io.err(`${prog}: ${err.message}\n`);
      if (err.code === "USAGE") io.err(`(${prog} help for usage)\n`);
    }
    if (caller && state && deps.history !== false && !err.relayed) record(state, cmd, words ?? [], caller, err.exit, started, err.code, e);
    return err.exit;
  };

  let clock: ReturnType<typeof makeClock>;
  try {
    clock = makeClock(g.now);
  } catch (e) {
    return fail("", new AthError("USAGE", (e as Error).message));
  }
  const session = deps.session ? deps.session() : null;
  let caller: Caller;
  try {
    caller = resolveCaller({ env: deps.env, tty: deps.tty, session, profileFlag: g.profile });
  } catch (e) {
    return fail("", e);
  }
  const root = findRoot(deps.cwd, deps.env, g.root);
  const host: HostPaths = hostPaths(deps.env);
  const id = root ? instanceId(root) : null;
  const instance = id ? { id, state: instanceState(host, id) } : null;
  const state = instance?.state ?? null;

  const words = g.words;
  if (words.length === 0) {
    io.err(helpText(deps.registry, caller, prog, []) ?? GLOBAL_USAGE);
    return 64;
  }
  if (words[0] === "help") {
    const h = helpText(deps.registry, caller, prog, words.slice(1));
    if (h === null) return fail("help", new AthError("USAGE", `unknown command '${words.slice(1).join(" ")}' (${prog} help lists them)`));
    io.out(h);
    return 0;
  }

  const resolved = deps.registry.resolve(words);
  if (!resolved || !visible(resolved.def, caller)) {
    const shown = words.join(" ");
    return fail(shown, new AthError("USAGE", `unknown command '${shown}' (${prog} help lists them)`));
  }
  const { def, consumed } = resolved;
  const rest = words.slice(consumed);
  const cmd = def.contract.key;
  if (rest[0] === "--help" || rest[0] === "-h") {
    io.out(commandHelp(prog, def));
    return 0;
  }
  if (rest[0] === "--schema") {
    io.out(`${JSON.stringify(contractJsonSchema(def.contract), null, 2)}\n`);
    return 0;
  }

  const gate = checkGates(def, caller);
  if (gate) {
    if (gate instanceof HiddenError && state && deps.history !== false)
      record(state, cmd, rest, caller, gate.exit, started, "DENIED", gate.reason);
    return fail(cmd, gate, gate instanceof HiddenError ? undefined : caller, state, rest);
  }

  let args: unknown;
  try {
    args = parseArgv(def.contract as AnyContract, rest);
  } catch (e) {
    if (!(e instanceof ContractUsageError)) return fail(cmd, e, caller, state, rest);
    if (!json) io.err(`${prog} ${cmd.replaceAll("-", " ")}: ${e.message}\n${usageText(prog, def.contract)}`);
    else io.out(`${JSON.stringify(errEnvelope(cmd, new AthError("USAGE", e.message), performance.now() - started))}\n`);
    return 64;
  }

  if (def.meta.tier === "admin") {
    if (json)
      return fail(
        cmd,
        new AthError("DENIED", `${cmd} is admin-tier and confirms at a terminal; it does not run under --json`),
        caller,
        state,
        rest,
      );
    if (!deps.confirm || !caller.tty)
      return fail(cmd, new AthError("DENIED", `${cmd} is admin-tier: the owner confirms it at a terminal`), caller, state, rest);
    io.err(`${cmd.replaceAll("-", " ")} is the owner's to run. Type the command's words to confirm: `);
    const typed = await deps.confirm("");
    if (typed === null || (typed.trim() !== cmd.replaceAll("-", " ") && typed.trim() !== cmd)) {
      return fail(cmd, new AthError("DENIED", `${cmd}: not confirmed`), caller, state, rest);
    }
  }

  const events = createEventBus(clock);
  // progress goes to stderr in either mode: under --json stdout carries the envelope alone
  const sink = textSink(io, levelFor(g.verbose, g.quiet));
  events.subscribe(sink);
  const ctx: KitCtx = {
    io,
    clock,
    wall: deps.wall ? clockAt(deps.wall) : wallClock(),
    host,
    instance,
    env: deps.env,
    caller,
    events,
    root,
    cwd: deps.cwd,
    json,
    confirm: deps.confirm,
    prog: `${prog} ${cmd.replaceAll("-", " ")}`,
  };

  // a verb that writes the host index goes to the daemon when one runs; `--now` is a global flag the socket refuses,
  // and an admin verb is confirmed here and never crosses it. The host lock still guards both local paths.
  if (deps.forward && def.meta.locks?.includes("index") && def.meta.tier !== "admin" && g.now === undefined) {
    let env: Envelope | null;
    try {
      env = await deps.forward({ verb: cmd, args, root, cwd: deps.cwd, caller });
    } catch (e) {
      return fail(cmd, e, caller, state, rest);
    }
    if (env) {
      if (json) io.out(`${JSON.stringify(env)}\n`);
      else if (!env.ok) io.err(`${prog}: ${env.error.message}\n`);
      else if (def.text) def.text(env.data as never, io, ctx);
      else io.out(`${JSON.stringify(env.data, null, 2)}\n`);
      return env.ok ? (env.exit_code ?? 0) : ERROR_CODES[env.error.code];
    }
  }

  try {
    const result = await execute(def, args, ctx);
    const exit = result.exitCode ?? 0;
    if (json) io.out(`${JSON.stringify(okEnvelope(cmd, result.data, performance.now() - started, exit))}\n`);
    else if (def.text) def.text(result.data as never, io, ctx);
    else io.out(`${JSON.stringify(result.data, null, 2)}\n`);
    if (state && deps.history !== false && !result.relayed) record(state, cmd, rest, caller, exit, started);
    return exit;
  } catch (e) {
    return fail(cmd, e, caller, state, rest);
  }
}

/** Run a verb whose gates have passed: its locks taken in order, an interrupted journal completed or undone first —
 * before any verb, a read included, sees the instance (§19.3.1) — then the verb itself. Throws what the verb throws. */
export async function execute(
  def: CommandDef,
  args: unknown,
  ctx: KitCtx,
): Promise<{ data: unknown; exitCode?: number; relayed?: boolean }> {
  const instance = ctx.instance;
  const cmd = def.contract.key;
  if (def.meta.locks?.includes("repository") && !instance)
    throw new AthError(
      "CONFIG",
      ctx.root
        ? `${ctx.root}/athenaeum.yaml is missing, unparseable or names no id`
        : `${cmd} needs an instance (--root, $ATHENAEUM_ROOT, or an athenaeum.yaml above the cwd)`,
    );
  let held: { release(): void } | null = null;
  try {
    if (def.meta.locks?.length)
      held = acquireLocks(
        (s) => (s === "repository" ? instance!.state : ctx.host.state),
        def.meta.locks,
        ctx.wall.now(),
        process.pid,
        ctx.indexWriter,
        ctx.host.runtime,
      );
    ctx.held = def.meta.locks ?? [];
    if (instance && journalPending(instance.state)) {
      const lock = def.meta.locks?.includes("repository") ? null : acquireLocks(() => instance.state, ["repository"], ctx.wall.now());
      try {
        const done = recoverJournal(instance.state);
        if (done) ctx.events.emit({ kind: "journal.recovered", level: "warn", msg: `an interrupted multi-file write was ${done} first` });
      } finally {
        lock?.release();
      }
    }
    return await def.run(ctx, args as never);
  } finally {
    held?.release();
  }
}

export { record as recordHistory };

function record(
  state: string,
  cmd: string,
  argv: string[],
  caller: Caller,
  exit: number,
  started: number,
  error?: HistoryLine["error"],
  detail?: unknown,
): void {
  const line: HistoryLine = {
    v: 1,
    ts: isoSecond(new Date()),
    cmd,
    argv,
    profile: caller.profile,
    actor: caller.actor,
    exit,
    elapsed_ms: Math.round(performance.now() - started),
  };
  if (error) line.error = error;
  if (typeof detail === "string" && error === "DENIED") (line as HistoryLine & { reason?: string }).reason = detail;
  try {
    appendHistory(state, line);
  } catch {
    // history never fails a command
  }
}

export { ATH_VERSION };
