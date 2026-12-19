import { join } from "node:path";
export function fixtureEnv(host: string) {
  return {
    XDG_CONFIG_HOME: join(host, "config"),
    XDG_DATA_HOME: join(host, "data"),
    XDG_RUNTIME_DIR: join(host, "run"),
    XDG_STATE_HOME: join(host, "state"),
    XDG_CACHE_HOME: join(host, "cache"),
  };
}
