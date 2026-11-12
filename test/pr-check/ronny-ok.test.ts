import { describe, expect, it } from "vitest";
import { ronnyOk } from "@/tools/pr-check/conditions/ronny-ok";
import { ranPrReady, standIn } from "./stand-in";

// Ronny's ok (src/tools/pr-check/conditions/ronny-ok.ts), through pr:ready's run
// function: a PR that changes what a player or shop sees, or one labelled needs-ok,
// waits for the ronny-ok label.
const conditions = [ronnyOk];

describe("pr:ready, Ronny's ok", () => {
  it("waits on a screen change without the ronny-ok label", async () => {
    const github = standIn({
      changedFiles: ["src/components/search-bar/SearchBar.tsx", "test/search-bar.test.ts"],
      labels: [],
    });

    const { code, printed } = await ranPrReady(["340"], github, { conditions });

    expect(printed).toBe(
      "#340 at 43d59a8 waits for:\n" +
        "- Ronny's ok (the ronny-ok label): it changes what a player or shop sees " +
        "(src/components/search-bar/SearchBar.tsx)",
    );
    expect(code).toBe(1);
  });

  it("is met on a screen change once the ronny-ok label is on", async () => {
    const github = standIn({
      changedFiles: ["src/app/tokens.css", "DESIGN.md"],
      labels: ["build", "ronny-ok"],
    });

    const { code, printed } = await ranPrReady(["340"], github, { conditions });

    expect(printed).toBe("#340 at 43d59a8: ready");
    expect(code).toBe(0);
  });

  it("waits on a needs-ok PR that changes nothing a player sees, until the ok", async () => {
    const changedFiles = ["src/imports/stock.ts"];

    const waiting = await ranPrReady(["340"], standIn({ changedFiles, labels: ["needs-ok"] }), {
      conditions,
    });
    const okd = await ranPrReady(
      ["340"],
      standIn({ changedFiles, labels: ["needs-ok", "ronny-ok"] }),
      { conditions },
    );

    expect(waiting.printed).toBe(
      "#340 at 43d59a8 waits for:\n- Ronny's ok (the ronny-ok label): it is labelled needs-ok",
    );
    expect(okd.printed).toBe("#340 at 43d59a8: ready");
  });

  it("needs no ok for the dev-only pages, the motion inspector, or code players never see", async () => {
    const github = standIn({
      changedFiles: [
        "src/app/motion-test/page.tsx",
        "src/app/preview/page.tsx",
        "src/app/prototypes/search-bar/Harness.tsx",
        "src/dev/motion-inspector/test-page/styles.css",
        "src/instrumentation-client.ts",
        "src/tools/pr-ready.ts",
        "docs/agents/design.md",
        "src/app-notes.md",
      ],
    });

    const { printed } = await ranPrReady(["340"], github, { conditions });

    expect(printed).toBe("#340 at 43d59a8: ready");
  });

  it("counts the site's pages, layouts, style and token files, components, public files and DESIGN.md", async () => {
    const github = standIn({
      changedFiles: [
        "src/app/page.tsx",
        "src/app/preview/page.tsx",
        "src/app/layout.tsx",
        "src/app/palette.css",
        "src/components/site-font.ts",
        "public/favicon.ico",
        "DESIGN.md",
      ],
      labels: ["needs-ok"],
    });

    const { printed } = await ranPrReady(["340"], github, { conditions });

    expect(printed).toBe(
      "#340 at 43d59a8 waits for:\n" +
        "- Ronny's ok (the ronny-ok label): it is labelled needs-ok, and it changes what a " +
        "player or shop sees (src/app/page.tsx, src/app/layout.tsx, src/app/palette.css and 3 more)",
    );
  });
});
