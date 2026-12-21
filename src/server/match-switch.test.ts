import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Rgb } from "@/engine/colors";
import type { ParsedMatch } from "@/engine/model";
import { EMPTY_SIDE_STATS } from "@/engine/model";
import type { SessionMirror } from "@/lib/api-types";
import type { LightTransport } from "@/lights/transport";

// Picking a match and switching to another, end to end through the real routes, live-session
// helpers and tick, against an in-memory `sessions` table and one fake strip. Guards the bug
// where a pass still running for the old match saved it back as active, so both matches
// fought over the strip.

type Row = Record<string, unknown>;
type Filter = (r: Row) => boolean;

/** Just enough of the Supabase query builder for the code under test. */
function fakeDb() {
  const tables: Record<string, Row[]> = {
    sessions: [],
    preferences: [],
    hue_links: [],
  };
  let ids = 0;
  const client = (userId: string | null) =>
    ({
      from(table: string) {
        tables[table] ??= [];
        const rows = tables[table];
        const filters: Filter[] = [];
        let op: "select" | "update" | "insert" = "select";
        let patch: Row = {};
        let order: string | null = null;
        let returning = false;
        let one: "single" | "maybe" | null = null;
        const run = () => {
          let out: Row[];
          if (op === "insert") {
            const row: Row = {
              id: `s${++ids}`,
              status: "active",
              runner_state: {},
              light_snapshot: null,
              next_due_at: new Date(0).toISOString(),
              created_at: new Date(ids * 1_000).toISOString(),
              ...(userId ? { user_id: userId } : {}),
              ...patch,
            };
            rows.push(row);
            out = [row];
          } else {
            out = rows.filter((r) => filters.every((f) => f(r)));
            if (op === "update") for (const r of out) Object.assign(r, patch);
            if (order) {
              const k = order;
              out = [...out].sort((a, b) =>
                String(a[k]).localeCompare(String(b[k])),
              );
            }
          }
          const data = out.map((r) => ({ ...r }));
          if (one) return { data: data[0] ?? null, error: null };
          return {
            data: op === "select" || returning ? data : null,
            error: null,
          };
        };
        const q = {
          select: () => {
            if (op !== "select") returning = true;
            return q;
          },
          update: (v: Row) => {
            op = "update";
            patch = v;
            return q;
          },
          insert: (v: Row) => {
            op = "insert";
            patch = v;
            return q;
          },
          eq: (k: string, v: unknown) => {
            filters.push((r) => r[k] === v);
            return q;
          },
          neq: (k: string, v: unknown) => {
            filters.push((r) => r[k] !== v);
            return q;
          },
          in: (k: string, vs: unknown[]) => {
            filters.push((r) => vs.includes(r[k]));
            return q;
          },
          lte: (k: string, v: string) => {
            filters.push((r) => String(r[k]) <= v);
            return q;
          },
          order: (k: string) => {
            order = k;
            return q;
          },
          single: () => {
            one = "single";
            return q;
          },
          maybeSingle: () => {
            one = "maybe";
            return q;
          },
          // biome-ignore lint/suspicious/noThenProperty: mimics Supabase's awaitable builder
          then: (
            res: (v: ReturnType<typeof run>) => unknown,
            rej?: (e: unknown) => unknown,
          ) => Promise.resolve().then(run).then(res, rej),
        };
        return q;
      },
    }) as unknown as SupabaseClient;
  return {
    tables,
    admin: client(null),
    user: client(USER),
    session: (id: string) => tables.sessions.find((s) => s.id === id) as Row,
  };
}

const USER = "u1";

/** One physical strip: what it shows, and every write with the transport that sent it. */
function fakeStrip() {
  const ORIGINAL = { scene: "evening" };
  let shows: unknown = ORIGINAL;
  const writes: { by: number; at: number; colors: Rgb[] }[] = [];
  const restores: unknown[] = [];
  let made = 0;
  const transport = (at: () => number): LightTransport & { n: number } => {
    const n = ++made;
    return {
      n,
      kind: "remote",
      points: 5,
      setGradient: async (colors) => {
        writes.push({ by: n, at: at(), colors });
        shows = colors;
      },
      signal: async () => {
        writes.push({ by: n, at: at(), colors: [] });
      },
      snapshot: async () => shows,
      restore: async (s) => {
        restores.push(s);
        shows = s;
      },
    };
  };
  return {
    ORIGINAL,
    transport,
    writes,
    restores,
    shows: () => shows,
  };
}

const team = (id: string, color: string) => ({
  id,
  name: id,
  short: id,
  color,
  alternateColor: "#ffffff",
});

/** Two live matches with kits that can't be mistaken for each other. */
const MATCHES: Record<string, ParsedMatch> = Object.fromEntries(
  [
    ["red-blue", "#cc0000", "#0000cc"],
    ["green-gold", "#00aa00", "#ffcc00"],
  ].map(([id, home, away]) => [
    id,
    {
      snapshot: {
        id,
        league: "eng.1",
        phase: "second_half",
        minute: 60,
        home: team(`${id}-h`, home),
        away: team(`${id}-a`, away),
        score: { home: 0, away: 0 },
        stats: {
          home: { ...EMPTY_SIDE_STATS, possession: 55 },
          away: { ...EMPTY_SIDE_STATS, possession: 45 },
        },
      },
      events: [],
    } satisfies ParsedMatch,
  ]),
);

/** From this moment the red-blue feed reports a home goal (null: no goal). */
let redBlueGoalFrom: number | null = null;
const feed = (id: string): ParsedMatch => {
  const m = MATCHES[id];
  if (id !== "red-blue" || redBlueGoalFrom == null || clock < redBlueGoalFrom)
    return m;
  return {
    snapshot: { ...m.snapshot, score: { home: 1, away: 0 } },
    events: [
      {
        id: "g1",
        type: "goal",
        side: "home",
        minute: 61,
        wallclock: redBlueGoalFrom,
      },
    ],
  };
};

let db = fakeDb();
let strip = fakeStrip();
let clock = 1_000_000;

mock.module("server-only", () => ({}));
mock.module("@/lib/supabase/admin", () => ({
  createAdminClient: () => db.admin,
}));
mock.module("@/lib/supabase/server", () => ({
  createClient: async () => db.user,
  getAuthUser: async () => ({ id: USER }),
}));
mock.module("@/server/hue-link", () => ({
  getLink: async () => ({ transport: "remote", light_id: "strip-1" }),
  transportFor: async () => ({ transport: strip.transport(() => clock) }),
}));
mock.module("@/server/local-streaming", () => ({
  streamTransportFor: () => null,
}));

const { POST: startRoute } = await import("@/app/api/sessions/start/route");
const { POST: stopRoute } = await import("@/app/api/sessions/stop/route");
const { runDueSessions } = await import("./tick");

/** What the phone sends when the viewer taps a match. */
async function start(eventId: string) {
  const res = await startRoute(
    new Request("http://test/api/sessions/start", {
      method: "POST",
      body: JSON.stringify({ league: "eng.1", eventId }),
    }) as never,
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { sessionId: string }).sessionId;
}

/** One cron tick. `during` runs after each sleep in the pass, with the pass's clock. */
function tick(during?: (t: number) => Promise<void>) {
  const used: number[] = [];
  const done = runDueSessions(db.admin, {
    mode: "remote",
    transportFor: async () => {
      const t = strip.transport(() => clock);
      used.push(t.n);
      return t;
    },
    fetchMatch: async (_league, id) => feed(id),
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      await during?.(clock);
    },
  });
  return { done, used };
}

const isKit = (c: unknown, hex: string) => {
  if (!Array.isArray(c)) return false;
  const want = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return (c as Rgb[]).some((p) =>
    p.every((v, i) => Math.abs(v - want[i]) < 40),
  );
};

beforeEach(() => {
  db = fakeDb();
  strip = fakeStrip();
  clock = 1_000_000;
  redBlueGoalFrom = null;
});

describe("selecting a match", () => {
  test("starts a session and the next tick puts that match on the strip", async () => {
    const id = await start("red-blue");
    expect(db.session(id).status).toBe("active");

    const { done } = tick();
    expect(await done).toEqual({ processed: 1, failed: 0 });

    const row = db.session(id);
    expect(row.status).toBe("active");
    expect((row.snapshot as SessionMirror).match.id).toBe("red-blue");
    // Kick-off remembered how the strip looked, so Stop can put it back.
    expect(row.light_snapshot).toEqual(strip.ORIGINAL);
    expect(strip.writes.length).toBeGreaterThan(0);
    expect(isKit(strip.writes.at(-1)?.colors ?? [], "#cc0000")).toBe(true);
  });

  test("Stop ends it and restores the strip", async () => {
    const id = await start("red-blue");
    await tick().done;
    expect(strip.shows()).not.toEqual(strip.ORIGINAL);

    const res = await stopRoute();
    expect(await res.json()).toEqual({ ok: true, stopped: 1 });
    expect(db.session(id).status).toBe("ended");
    expect(strip.shows()).toEqual(strip.ORIGINAL);
  });
});

describe("switching matches", () => {
  test("the old match's running pass stays ended and lets go of the strip", async () => {
    const first = await start("red-blue");
    await tick().done; // the first match is on the strip

    // The viewer taps another match while the next pass for the first one is running.
    const passStart = clock;
    let switchedAt: number | null = null;
    let second = "";
    const pass = tick(async (t) => {
      if (switchedAt == null && t >= passStart + 4_000) {
        switchedAt = t;
        second = await start("green-gold");
        // The old match goes on without us: a goal there must not reach the strip.
        redBlueGoalFrom = t;
      }
    });
    expect(await pass.done).toEqual({ processed: 1, failed: 0 });
    expect(switchedAt).not.toBeNull();

    // The old pass neither revived its session nor touched the strip after the switch.
    expect(db.session(first).status).toBe("ended");
    const late = strip.writes.filter(
      (w) => pass.used.includes(w.by) && w.at > (switchedAt as number),
    );
    expect(late).toEqual([]);
    expect(db.session(first).snapshot).not.toMatchObject({
      match: { score: { home: 1 } },
    });
    // The switch handed the strip back to how it looked before the first match.
    expect(strip.shows()).toEqual(strip.ORIGINAL);

    // Only the new match is live, so the next tick drives it alone.
    const live = db.tables.sessions.filter((s) => s.status === "active");
    expect(live.map((s) => s.id)).toEqual([second]);
    const next = tick();
    expect(await next.done).toEqual({ processed: 1, failed: 0 });
    const mine = strip.writes.filter((w) => next.used.includes(w.by));
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((w) => !isKit(w.colors, "#cc0000"))).toBe(true);
    expect(isKit(mine.at(-1)?.colors ?? [], "#00aa00")).toBe(true);
    expect((db.session(second).snapshot as SessionMirror).match.id).toBe(
      "green-gold",
    );
    expect(db.session(first).status).toBe("ended");
  });

  test("the new match keeps the lights from before the old one, so Stop restores those", async () => {
    await start("red-blue");
    await tick().done;
    // Switch straight away, with the first match's colours still on the strip.
    const second = await start("green-gold");
    expect(db.session(second).light_snapshot).toEqual(strip.ORIGINAL);

    await tick().done;
    expect(db.session(second).light_snapshot).toEqual(strip.ORIGINAL);
    expect(strip.shows()).not.toEqual(strip.ORIGINAL);

    await stopRoute();
    expect(strip.shows()).toEqual(strip.ORIGINAL);
    expect(strip.restores.at(-1)).toEqual(strip.ORIGINAL);
    expect(strip.restores.some((r) => isKit(r as Rgb[], "#cc0000"))).toBe(
      false,
    );
  });

  test("switching back and forth leaves exactly one live session", async () => {
    for (const id of ["red-blue", "green-gold", "red-blue", "green-gold"]) {
      await start(id);
      await tick().done;
    }
    const live = db.tables.sessions.filter((s) => s.status !== "ended");
    expect(live).toHaveLength(1);
    expect(live[0].event_id).toBe("green-gold");
    expect(live[0].light_snapshot).toEqual(strip.ORIGINAL);
    expect(isKit(strip.writes.at(-1)?.colors ?? [], "#00aa00")).toBe(true);
  });

  test("a pause from the phone mid-pass stands", async () => {
    const id = await start("red-blue");
    await tick().done;
    const pass = tick(async () => {
      db.session(id).status = "paused";
    });
    await pass.done;
    expect(db.session(id).status).toBe("paused");
  });
});
