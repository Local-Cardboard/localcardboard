import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
  {
    encoding: "utf8",
  },
)
  .split("\0")
  .filter((file) => Boolean(file) && existsSync(file));

describe("the agents' instructions", () => {
  // Claude's guidance keeps a memory file under 200 lines; Antigravity cuts its rules at
  // about 24,000 characters and Codex its project docs at 32 KiB.
  it("keep AGENTS.md under 200 lines and 16,000 bytes", () => {
    const bytes = readFileSync("AGENTS.md");
    const text = bytes.toString("utf8");
    expect(text.split("\n").length - (text.endsWith("\n") ? 1 : 0)).toBeLessThanOrEqual(200);
    expect(bytes.length).toBeLessThanOrEqual(16_000);
  });

  it("can follow the relative Markdown links in AGENTS.md, README.md and the task guides", () => {
    const guides = files.filter(
      (file) => file === "AGENTS.md" || file === "README.md" || /^docs\/agents\/.*\.md$/.test(file),
    );
    for (const file of guides) {
      const markdown = readFileSync(file, "utf8");
      for (const [, target] of markdown.matchAll(/\]\(([^#\s)]+)(?:#[^)]*)?\)/g)) {
        if (!target || /^(?:[a-z][a-z\d+.-]*:|\/)/i.test(target)) continue;
        expect(existsSync(resolve(dirname(file), target)), `${file} links to ${target}`).toBe(true);
      }
    }
  });

  // Codex reads AGENTS.override.md in place of AGENTS.md, and reads an AGENTS.md in each
  // folder down to where it runs; Claude and Antigravity load nested files of their own.
  it("are the root AGENTS.md and CLAUDE.md alone", () => {
    const instructionFiles = files.filter((file) =>
      /^(AGENTS|CLAUDE|GEMINI)(\.override)?\.md$/.test(basename(file)),
    );
    expect(instructionFiles.sort()).toEqual(["AGENTS.md", "CLAUDE.md"]);
  });

  // Claude reads CLAUDE.md, Codex and Antigravity AGENTS.md: one import keeps them one text.
  it("give Claude AGENTS.md through a CLAUDE.md that only imports it", () => {
    expect(readFileSync("CLAUDE.md", "utf8")).toBe("@AGENTS.md\n");
  });
});

// Lint skips .agents/skills, so a skill of our own keeps its JavaScript and TypeScript in
// src/tools. A skill skills-lock.json lists is someone else's, copied in as it is.
const CODE = /\.[cm]?[jt]sx?$/;

function repoSkillCode(folder: string, locked: string[]): string[] {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !locked.includes(entry.name))
    .flatMap(({ name }) =>
      readdirSync(join(folder, name), { recursive: true }).map((file) => join(name, String(file))),
    )
    .filter((file) => CODE.test(file))
    .sort();
}

describe("the skills", () => {
  it("reach Claude through .claude/skills, a link to .agents/skills", () => {
    expect(readlinkSync(".claude/skills")).toBe("../.agents/skills");
  });

  it("of our own hold no JavaScript or TypeScript", () => {
    const { skills } = JSON.parse(readFileSync("skills-lock.json", "utf8")) as {
      skills: Record<string, unknown>;
    };
    expect(
      repoSkillCode(".agents/skills", Object.keys(skills)),
      "Lint skips .agents/skills, so keep repo skill JS/TS in src/tools",
    ).toEqual([]);
  });

  it("find code in a skill of our own, and leave a locked skill and a shell script alone", () => {
    const folder = mkdtempSync(join(tmpdir(), "skills-"));
    onTestFinished(() => rmSync(folder, { recursive: true }));
    for (const file of [
      "ours/SKILL.md",
      "ours/check.sh",
      "ours/probe.ts",
      "ours/scripts/run.mjs",
      "theirs/SKILL.md",
      "theirs/scripts/shifts.cjs",
    ]) {
      mkdirSync(dirname(join(folder, file)), { recursive: true });
      writeFileSync(join(folder, file), "");
    }
    expect(repoSkillCode(folder, ["theirs"])).toEqual(["ours/probe.ts", "ours/scripts/run.mjs"]);
  });
});

describe("the agents' settings", () => {
  const json = <T>(file: string) => JSON.parse(readFileSync(file, "utf8")) as T;

  it("keep Greptile from reviewing on its own or approving", () => {
    expect(json<object>(".greptile/config.json")).toMatchObject({
      autoReview: [],
      triggerOnDrafts: false,
      autoApprove: { enabled: false },
    });
  });

  it("give Greptile only files that exist", () => {
    const { files: context } = json<{ files: { path: string }[] }>(".greptile/files.json");
    expect(context.map(({ path }) => path).filter((path) => !existsSync(path))).toEqual([]);
  });

  it("keep Claude's memory off and its denials in place", () => {
    const settings = json<{ autoMemoryEnabled?: boolean; permissions: { deny: string[] } }>(
      ".claude/settings.json",
    );
    expect(settings.autoMemoryEnabled).toBe(false);
    expect(settings.permissions.deny).toEqual(
      expect.arrayContaining([
        "Bash(gh auth *)",
        "Read(./.env)",
        "Read(./.env.local)",
        "Read(./secrets/**)",
      ]),
    );
    const bashDenies = settings.permissions.deny.flatMap((rule) => {
      const pattern = /^Bash\((.+)\)$/.exec(rule)?.[1];
      if (!pattern) return [];
      const regex = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
      return [new RegExp(`^${regex}$`)];
    });
    const denied = (command: string) => bashDenies.some((rule) => rule.test(command));
    for (const command of [
      "gh auth token",
      "git push --force",
      "git push --force-with-lease",
      "git push origin main --force",
      "git push -f",
      "git push -f origin main",
      "git push origin main -f",
      "git push origin -f main",
      "git push --no-verify",
      "git push origin main --no-verify",
      "git commit --no-verify -m msg",
      "git commit -m msg --no-verify",
      "git commit -n",
      "git commit -n -m msg",
      "git commit -m msg -n",
      "git commit -a -n -m msg",
      "git branch -D feat",
      "npx modern-web-guidance search dialog",
      "npx -y modern-web-guidance search dialog",
      "bunx modern-web-guidance search dialog",
    ]) {
      expect(denied(command), `expected deny for: ${command}`).toBe(true);
    }
    for (const command of [
      "git push origin my-feature",
      "git commit -m 'fix -name'",
      "git branch -d feat",
      "npm run -s web:guidance -- search dialog",
    ]) {
      expect(denied(command), `unexpected deny for: ${command}`).toBe(false);
    }
  });

  it("have no .mwgrc", () => {
    expect(existsSync(".mwgrc")).toBe(false);
  });

  it("start the site on 127.0.0.1 alone", () => {
    const { scripts } = json<{ scripts: Record<string, string> }>("package.json");
    expect(scripts.dev).toMatch(/^next dev .*-H 127\.0\.0\.1(?: |$)/);
    expect(scripts.start).toMatch(/^next start .*-H 127\.0\.0\.1(?: |$)/);
  });

  // A lone carriage return joins two patterns into one, and git keeps a trailing tab in the
  // pattern, so either line matches nothing and what it names gets committed.
  it("ignore files through a .gitignore with no carriage return or trailing whitespace", () => {
    const lines = readFileSync(".gitignore", "utf8").split("\n");
    expect(lines.filter((line) => line.includes("\r") || /\s$/.test(line))).toEqual([]);
  });
});
