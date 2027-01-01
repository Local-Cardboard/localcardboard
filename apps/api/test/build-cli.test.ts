import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildCliBundles, bundlePathFor, CLI_ENTRYPOINTS, runBuildCli } from "@/tools/build-cli";

describe("build-cli", () => {
  it("maps every CLI entrypoint from src/<dir>/<name>.ts to dist/<dir>/<name>.mjs at 2-level depth", () => {
    expect(CLI_ENTRYPOINTS).toEqual([
      "src/db/publish-search.ts",
      "src/db/migrate.ts",
      "src/tools/check-stock.ts",
      "src/tools/send-stock-alerts.ts",
      "src/tools/searchd-snapshot.ts",
      "src/tools/places-index.ts",
      "src/tools/watchdog.ts",
      "src/tools/notify-unit-failure.ts",
      "src/imports/stock.ts",
      "src/imports/nightly.ts",
    ]);

    const distDir = "/opt/localcardboard/current/apps/api/dist";
    for (const entry of CLI_ENTRYPOINTS) {
      const outFile = bundlePathFor(entry, distDir);
      const rel = relative(distDir, outFile);
      const parts = rel.split(sep);
      expect(parts).toHaveLength(2);
      expect(parts[1]).toMatch(/\.mjs$/);
      expect(dirname(dirname(outFile))).toBe(distDir);
      expect(rel).toBe(entry.slice("src/".length).replace(/\.ts$/, ".mjs"));
    }

    expect(() => bundlePathFor("src/top-level.ts", distDir)).toThrow(/src\/<dir>\/<name>\.ts/);
    expect(() => bundlePathFor("src/a/b/deep.ts", distDir)).toThrow(/src\/<dir>\/<name>\.ts/);
    expect(() => bundlePathFor("other/tools/foo.ts", distDir)).toThrow(/src\/<dir>\/<name>\.ts/);
    expect(() => bundlePathFor("src/../test.ts", distDir)).toThrow(/src\/<dir>\/<name>\.ts/);
    expect(() => bundlePathFor("src/./test.ts", distDir)).toThrow(/src\/<dir>\/<name>\.ts/);
    expect(() => bundlePathFor("src/tools/..ts", distDir)).toThrow(/src\/<dir>\/<name>\.ts/);
    expect(() => bundlePathFor("src/tools/foo\\bar.ts", distDir)).toThrow(/src\/<dir>\/<name>\.ts/);
    expect(() => bundlePathFor("src\\tools\\check-stock.ts", distDir)).toThrow(
      /src\/<dir>\/<name>\.ts/,
    );
  });

  it("bundles real entrypoints that execute import.meta.main cleanly under Node", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "lcb-build-cli-"));
    try {
      const result = await buildCliBundles({
        outDir,
        entrypoints: ["src/db/publish-search.ts", "src/tools/check-stock.ts"],
      });

      expect(result.bundles).toHaveLength(2);
      expect(result.totalBytes).toBeGreaterThan(0);

      const publishBundle = join(outDir, "db/publish-search.mjs");
      const checkStockBundle = join(outDir, "tools/check-stock.mjs");
      expect(existsSync(publishBundle)).toBe(true);
      expect(existsSync(checkStockBundle)).toBe(true);

      // Verify publish-search.mjs runs its own import.meta.main (printing usage error & exit 1)
      // and does NOT fire imported modules' import.meta.main (e.g. searchd-snapshot.ts).
      const t0 = performance.now();
      const publishRun = spawnSync(process.execPath, [publishBundle], {
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: undefined },
      });
      const publishMs = performance.now() - t0;
      expect(publishRun.error).toBeUndefined();
      expect(publishRun.status).toBe(1);
      expect(publishRun.stderr).toContain(
        "searchd:publish: pass --out <snapshot> and --socket <serving socket>",
      );
      expect(publishRun.stdout).toBe("");
      expect(publishMs).toBeLessThan(2_000);

      // Verify check-stock.mjs runs its import.meta.main and fails at pure Zod slug validation
      // before touching /var/lib/* or Postgres.
      const t1 = performance.now();
      const checkStockRun = spawnSync(process.execPath, [checkStockBundle, "NOT A SLUG"], {
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: undefined },
      });
      const checkStockMs = performance.now() - t1;
      expect(checkStockRun.error).toBeUndefined();
      expect(checkStockRun.status).toBe(1);
      expect(checkStockRun.stderr).toContain("Stock check failed:");
      expect(checkStockRun.stdout).toBe("");
      expect(checkStockMs).toBeLessThan(2_000);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("supports --only and --outdir flags and reports bundle count, KB, and wall time", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "lcb-build-cli-only-"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await runBuildCli(["--only", "src/tools/send-stock-alerts.ts", "--outdir", outDir]);
      expect(existsSync(join(outDir, "tools/send-stock-alerts.mjs"))).toBe(true);
      expect(log).toHaveBeenCalledWith(
        expect.stringMatching(/^build-cli: built 1 bundle \(\d+\.\d KB\) in \d+ms$/),
      );
    } finally {
      log.mockRestore();
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
