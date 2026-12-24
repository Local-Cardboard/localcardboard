// The snapshot builder (searchd/src/db.rs, config_with) reads only PGHOST and PGPORT where a
// DATABASE_URL leaves something out, while the site's postgres.js and the imports' pg also
// read PGUSER and PGDATABASE. A snapshot can then hold another database's cards and stock.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { StandInPostgres, type Settings } from "../proofs/daemon-store-targets";
import { daemonTestGate } from "../search-daemon-fixture";

const gate = daemonTestGate("test/counterexamples/daemon-store.test.ts");

describe.skipIf(gate.skip)("the snapshot builder's database", () => {
  let postgres: StandInPostgres;

  beforeAll(async () => {
    postgres = new StandInPostgres(gate.requireBinary());
    await postgres.start();
  });

  afterAll(() => postgres.stop());

  async function expectSame(url: string, settings: Settings) {
    const [builder, site, imports] = await postgres.targets(url, settings);
    expect(site).toBeDefined();
    expect(imports).toEqual(site);
    expect(builder).toEqual(site);
  }

  it.fails("is the site's when PGUSER names the user", () =>
    expectSame(`postgresql://127.0.0.1:${postgres.port}/cards`, { PGUSER: "someone" }));

  it.fails("is the site's when PGDATABASE names the database", () =>
    expectSame(`postgresql://ann@127.0.0.1:${postgres.port}`, { PGDATABASE: "other" }));

  // The site then uses localhost, and the builder the socket in /var/run/postgresql.
  it.fails("is the site's when neither the URL nor PGHOST names a server", () =>
    expectSame("postgresql://ann@/cards", { PGPORT: `${postgres.port}` }));
});
