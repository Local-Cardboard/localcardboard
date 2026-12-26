// Stands in for Postgres to see which server, database and user a client asks for. It answers
// every session with an error, so nothing is read or written.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { sql } from "drizzle-orm";
import { defaults } from "pg";
import { vi } from "vitest";
import { closeDbs, getDb } from "@/db/client";
import { connectForImport } from "@/db/import-client";
import { snapshotPlan } from "@/db/search/closed-sql";

const SSL_REQUEST = 80_877_103;
const SETTINGS = ["PGHOST", "PGPORT", "PGUSERNAME", "PGUSER", "USER", "PGDATABASE"] as const;

export type Settings = Partial<Record<(typeof SETTINGS)[number], string>>;

export interface Target {
  server: "tcp" | "socket";
  user: string;
  database: string;
}

/** What each client asks for, and what the snapshot builder said if it stopped. */
export interface Asked {
  builder: Target | undefined;
  site: Target | undefined;
  imports: Target | undefined;
  said: string;
}

export class StandInPostgres {
  readonly folder = mkdtempSync(join(tmpdir(), "lcb-stand-in-"));
  port = 0;
  private readonly servers: Server[] = [];
  private asked: Target[] = [];

  /** `binary` is the snapshot builder, lcb-search. */
  constructor(private readonly binary: string) {}

  async start(): Promise<void> {
    const tcp = createServer((socket) => this.answer(socket, "tcp")).listen(0, "127.0.0.1");
    this.servers.push(tcp);
    await once(tcp, "listening");
    this.port = (tcp.address() as AddressInfo).port;
    const path = join(this.folder, `.s.PGSQL.${this.port}`);
    const local = createServer((socket) => this.answer(socket, "socket")).listen(path);
    this.servers.push(local);
    await once(local, "listening");
    writeFileSync(join(this.folder, "plan.json"), JSON.stringify(snapshotPlan()));
  }

  async stop(): Promise<void> {
    await Promise.all(
      this.servers.map((server) => new Promise((resolve) => server.close(resolve))),
    );
    rmSync(this.folder, { recursive: true, force: true });
  }

  private answer(socket: Socket, server: Target["server"]): void {
    socket.on("error", () => {});
    let held = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      held = Buffer.concat([held, chunk]);
      if (held.length < 8 || held.length < held.readUInt32BE(0)) return;
      if (held.readUInt32BE(4) === SSL_REQUEST) {
        held = held.subarray(8);
        socket.write("N");
        return;
      }
      const words = held.toString("utf8", 8, held.readUInt32BE(0)).split("\0");
      const sent = new Map<string, string>();
      for (let k = 0; words[k]; k += 2) sent.set(words[k]!, words[k + 1]!);
      const user = sent.get("user")!;
      // Postgres opens the user's own database when the client names none.
      this.asked.push({ server, user, database: sent.get("database") ?? user });
      const fields = "SFATAL\0VFATAL\0C57P03\0Mstand-in\0\0";
      const reply = Buffer.alloc(5 + fields.length);
      reply.write("E");
      reply.writeUInt32BE(4 + fields.length, 1);
      reply.write(fields, 5);
      socket.end(reply);
      held = Buffer.alloc(0);
    });
  }

  /** Asks only the builder, or it and the site, when `others` leaves the rest out. */
  async targets(
    url: string,
    settings: Settings = {},
    others: readonly ("site" | "imports")[] = ["site", "imports"],
  ): Promise<Asked> {
    // Another test file may have left a pool of its own open.
    await closeDbs();
    vi.stubEnv("DATABASE_URL", url);
    for (const name of SETTINGS) vi.stubEnv(name, settings[name]);
    // pg reads USER once, when it's loaded.
    const { user } = defaults;
    defaults.user = settings.USER;
    const first = async (work: () => Promise<unknown>, wanted = true) => {
      if (!wanted) return undefined;
      this.asked = [];
      try {
        await work();
      } catch {
        // The stand-in answers every session with an error, and a driver refuses some URLs.
      }
      return this.asked[0];
    };
    let said = "";
    try {
      return {
        builder: await first(async () => (said = await this.build())),
        site: await first(() => getDb("shops").execute(sql`SELECT 1`), others.includes("site")),
        imports: await first(
          () => connectForImport().withSession(async () => undefined),
          others.includes("imports"),
        ),
        said,
      };
    } finally {
      await closeDbs();
      defaults.user = user;
      vi.unstubAllEnvs();
    }
  }

  private async build(): Promise<string> {
    const plan = join(this.folder, "plan.json");
    const out = join(this.folder, "unused.bin");
    const child = spawn(this.binary, ["build", "--closed-sql", plan, "--out", out], {
      stdio: ["ignore", "ignore", "pipe"],
      env: process.env,
    });
    const [said] = await Promise.all([text(child.stderr), once(child, "exit")]);
    return said;
  }
}
