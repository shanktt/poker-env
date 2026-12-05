import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Runs live in ../runs by default; POKER_RUNS_DIR overrides (handy for fixtures). */
function runsDir(): string {
  const override = process.env.POKER_RUNS_DIR;
  return override ? path.resolve(override) : path.resolve(here, "../runs");
}

const RUN_ID = /^[A-Za-z0-9._-]+$/;

interface RunSummary {
  runId: string;
  startedAt: string;
  completedAt: string | null;
  handsPlayed: number;
  seatCount: number;
  models: string[];
}

function parseLines(text: string): unknown[] {
  const out: unknown[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // A partially written trailing line during a live run — skip it.
    }
  }
  return out;
}

async function summarize(runId: string, file: string): Promise<RunSummary | null> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch {
    return null;
  }
  let start: any = null;
  let end: any = null;
  let hands = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (!start && /"type"\s*:\s*"run_start"/.test(line)) {
      try { start = JSON.parse(line); } catch { /* ignore */ }
    } else if (/"type"\s*:\s*"hand_end"/.test(line)) {
      hands++;
    } else if (/"type"\s*:\s*"run_end"/.test(line)) {
      try { end = JSON.parse(line); } catch { /* ignore */ }
    }
  }
  const stat = await fs.stat(file);
  const seats: any[] = Array.isArray(start?.seats) ? start.seats : [];
  return {
    runId,
    startedAt: start?.startedAt ?? stat.mtime.toISOString(),
    completedAt: end?.completedAt ?? null,
    handsPlayed: end?.handsPlayed ?? hands,
    seatCount: seats.length,
    models: [...new Set(seats.map((s) => String(s.label || s.model || "")).filter(Boolean))],
  };
}

async function listRuns(): Promise<RunSummary[]> {
  const dir = runsDir();
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const runs = await Promise.all(
    entries
      .filter((e) => e.isDirectory() && RUN_ID.test(e.name))
      .map((e) => summarize(e.name, path.join(dir, e.name, "events.jsonl"))),
  );
  return runs
    .filter((r): r is RunSummary => r !== null)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

async function handle(req: IncomingMessage, res: ServerResponse, next: () => void) {
  const url = (req.url ?? "").split("?")[0];
  if (!url.startsWith("/api/runs")) return next();

  if (url === "/api/runs" || url === "/api/runs/") {
    return send(res, 200, await listRuns());
  }

  const match = url.match(/^\/api\/runs\/([^/]+)\/events$/);
  if (!match) return send(res, 404, { error: "not found" });

  let runId: string;
  try {
    runId = decodeURIComponent(match[1]);
  } catch {
    return send(res, 400, { error: "bad run id" });
  }
  const dir = runsDir();
  const file = path.resolve(dir, runId, "events.jsonl");
  if (!RUN_ID.test(runId) || runId.includes("..") || !file.startsWith(dir + path.sep)) {
    return send(res, 400, { error: "bad run id" });
  }
  try {
    send(res, 200, parseLines(await fs.readFile(file, "utf8")));
  } catch {
    send(res, 404, { error: `run ${runId} not found` });
  }
}

export function runsApi(): Plugin {
  const mw = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    handle(req, res, next).catch((err) => send(res, 500, { error: String(err) }));
  };
  return {
    name: "poker-runs-api",
    configureServer(server) {
      server.middlewares.use(mw);
    },
    configurePreviewServer(server) {
      server.middlewares.use(mw);
    },
  };
}
