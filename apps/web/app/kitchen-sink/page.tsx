import { readFileSync } from "node:fs";
import { join } from "node:path";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { readTokens } from "../../scripts/ds-tokens.ts";
import { Buttons } from "./buttons";
import { Color } from "./color";
import { Modals } from "./modals";
import { Motion } from "./motion";
import { SearchBars } from "./search-bars";
import { Shape } from "./shape";
import { ThemeSwitch } from "./theme-switch";
import { Tiles } from "./tiles";
import { Together } from "./together";
import { Type } from "./type";

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="grid grid-cols-1 gap-4 pt-16">
      <h2 className="text-heading">{title}</h2>
      <div>{children}</div>
    </section>
  );
}

export default function KitchenSink() {
  // For design work only, so players never see it.
  if (process.env.NODE_ENV === "production") notFound();
  const { colors } = readTokens(readFileSync(join(process.cwd(), "DESIGN.md"), "utf8"));
  return (
    <main className="px-4 py-6 md:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-heading">Kitchen sink</h1>
        <ThemeSwitch />
      </div>
      <Section id="color" title="Color, by job">
        <Color colors={colors} />
      </Section>
      <Section id="type" title="Type">
        <Type />
      </Section>
      <Section id="shape" title="Shape">
        <Shape />
      </Section>
      <Section id="motion" title="Motion">
        <Motion />
      </Section>
      <Section id="components" title="Components">
        <Buttons />
        <SearchBars />
        <Tiles />
        <Modals />
      </Section>
      <Section id="together" title="Together: the results page">
        <Together />
      </Section>
    </main>
  );
}
