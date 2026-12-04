import { describe, expect, it } from "vitest";
import * as combobox from "@/components/ui/combobox";
import * as command from "@/components/ui/command";
import * as dialog from "@/components/ui/dialog";
import * as drawer from "@/components/ui/drawer";
import * as inputGroup from "@/components/ui/input-group";
import * as popover from "@/components/ui/popover";
import * as tooltip from "@/components/ui/tooltip";
import { type Finding, lintAs } from "./lint";

const IMPORT_RUN = expect.stringContaining(
  "Record import runs through runImport (src/db/import-run.ts)",
);
const PRICES = expect.stringContaining("Read and write market prices through src/db/prices.ts");
const STOCK = expect.stringContaining("Read and write stock through src/db/stock.ts");
const PACE = expect.stringContaining(
  "Take and give back the Moxfield call slot through src/lib/moxfield/pace.ts",
);
const SHOWN = expect.stringContaining(
  "Check whether a printing is shown through isShown (src/db/shown-printings.ts)",
);
const SHOPS = expect.stringContaining("Filter listed shops through countedShops (src/db/shops.ts)");
const STAGING = expect.stringContaining("Stage rows through src/db/staging.ts");
const PAGE_EXPORTS = expect.stringContaining("A page or layout exports only what Next reads");

const importRunBypass = [
  'import { importRun } from "@/db/schema";\nexport const table = importRun;',
  'import { importStatus as st } from "../db/schema";\nexport const status = st;',
  'import * as schema from "@/db/schema";\nexport const table = schema.importRun;',
  'import * as schema from "@/db/schema";\nconst { importRun } = schema;\nexport const table = importRun;',
  'export { importRun } from "@/db/schema";',
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`SELECT * FROM import_run`;",
];
const priceBypass = [
  'import { cardPrice } from "@/db/schema";\nexport const table = cardPrice;',
  'import * as schema from "@/db/schema";\nexport const table = schema.cardPrice;',
  'import * as schema from "@/db/schema";\nconst { cardPrice } = schema;\nexport const table = cardPrice;',
  'export { cardPrice } from "@/db/schema";',
  'export const q = () => "SELECT price FROM card_price";',
];
const stockBypass = [
  'import { stockLine } from "@/db/schema";\nexport const table = stockLine;',
  'import * as schema from "@/db/schema";\nconst dbSchema = schema;\nexport const table = dbSchema.stockLine;',
  'export { stockLine } from "@/db/schema";',
  "export const q = (db: { query: { stockLine: unknown } }) => db.query.stockLine;",
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`DELETE FROM stock_line`;",
  'import { stockArrival } from "@/db/schema";\nexport const table = stockArrival;',
  'import { droppedStockLine } from "@/db/schema";\nexport const table = droppedStockLine;',
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`TRUNCATE stock_arrival`;",
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`DELETE FROM dropped_stock_line`;",
];
const paceBypass = [
  'import { moxfieldPace } from "@/db/schema";\nexport const table = moxfieldPace;',
  'import * as schema from "@/db/schema";\nexport const table = schema.moxfieldPace;',
  'export { moxfieldPace } from "@/db/schema";',
  "export const q = (db: { query: { moxfieldPace: unknown } }) => db.query.moxfieldPace;",
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`UPDATE moxfield_pace SET blocked_until = NULL`;",
];
const reexportAllSchema = 'export * from "@/db/schema";';
const shownBypass = [
  'import { cardPrinting } from "@/db/schema";\nexport const check = () => cardPrinting.contentWarning;',
  'import { cardPrinting } from "@/db/schema";\nexport const check = () => cardPrinting.missingSince;',
  'import { cardPrinting } from "@/db/schema";\nconst { contentWarning } = cardPrinting;\nexport const check = () => contentWarning;',
  'import { cardPrinting as cp } from "@/db/schema";\nexport const check = () => cp.contentWarning;',
  'import { cardPrinting } from "@/db/schema";\nconst p = cardPrinting;\nexport const check = () => p.contentWarning;',
  'import { cardPrinting } from "@/db/schema";\nexport const check = () => cardPrinting["contentWarning"];',
  'import * as schema from "@/db/schema";\nexport const check = () => schema.cardPrinting.contentWarning;',
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`WHERE content_warning IS NULL`;",
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`WHERE missing_since IS NULL`;",
];
const shopBypass = [
  'import { shop } from "@/db/schema";\nexport const check = () => shop.listed;',
  'import { shop } from "@/db/schema";\nconst { listed } = shop;\nexport const check = () => listed;',
  'import { shop as s } from "@/db/schema";\nexport const check = () => s.listed;',
  'import * as schema from "@/db/schema";\nexport const check = () => schema.shop.listed;',
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`WHERE listed`;",
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`WHERE shop.listed`;",
];

const allowedCases = [
  { path: "src/db/import-run.ts", code: importRunBypass[0]! },
  { path: "src/db/import-run.ts", code: importRunBypass[5]! },
  {
    path: "src/db/schema.ts",
    code: 'export const t = "import_run card_price stock_line moxfield_pace";',
  },
  { path: "src/lib/moxfield/pace.ts", code: paceBypass[0]! },
  { path: "src/lib/moxfield/pace.ts", code: paceBypass[4]! },
  { path: "src/db/prices.ts", code: priceBypass[0]! },
  { path: "src/db/prices.ts", code: priceBypass[4]! },
  { path: "src/db/stock.ts", code: stockBypass[0]! },
  { path: "src/db/stock.ts", code: stockBypass[4]! },
  { path: "src/db/shown-printings.ts", code: shownBypass[0]! },
  { path: "src/db/shops.ts", code: shopBypass[0]! },
  { path: "src/db/search/dev-stock.ts", code: shownBypass[1]! },
  { path: "src/db/search/dev-stock.ts", code: shopBypass[0]! },
  // cardSet.missingSince is not cardPrinting.missingSince (src/db/search/card-printings.ts).
  {
    path: "src/db/search/card-printings.ts",
    code: 'import { cardSet } from "@/db/schema";\nexport const check = () => cardSet.missingSince;',
  },
  {
    path: "src/db/search/card-printings.ts",
    code: "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`WHERE card_set.missing_since IS NULL`;",
  },
  {
    path: "src/db/search/card-printings.ts",
    code: 'export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`WHERE "card_set"."missing_since" IS NULL`;',
  },
  {
    path: "src/app/cards/view.ts",
    code: "export const read = (props: { stockLine: string }) => props.stockLine;",
  },
  {
    path: "src/db/search/shops.ts",
    code: 'import { shop } from "@/db/schema";\nexport const table = shop;\nexport const check = (shop: { listed: boolean }) => shop.listed;',
  },
  {
    path: "src/db/search/side-by-side.ts",
    code: "export const message = (label: string) => `${label} is listed twice`;",
  },
  { path: "src/imports/prices.ts", code: "// logged in import_run\nexport const ok = 1;" },
];

const overlapStaging =
  'export const make = () => "CREATE TEMP TABLE IF NOT EXISTS staged (key text)";';
const overlapPage =
  'export const extra = 1;\nexport default function Page() { return "SELECT * FROM stock_line"; }';

const boundaryCases = [
  ...importRunBypass.map((code) => ({ path: "src/imports/stock.ts", code })),
  ...priceBypass.map((code) => ({ path: "src/db/search/prices.ts", code })),
  ...stockBypass.map((code) => ({ path: "src/db/search/stock.ts", code })),
  ...paceBypass.map((code) => ({ path: "src/lib/moxfield/gate.ts", code })),
  ...paceBypass.map((code) => ({ path: "src/imports/scryfall.ts", code })),
  { path: "src/lib/reexport.ts", code: reexportAllSchema },
  ...shownBypass.map((code) => ({ path: "src/db/search/flags.ts", code })),
  ...shopBypass.map((code) => ({ path: "src/db/search/shops.ts", code })),
  ...allowedCases,
  { path: "src/db/prices.ts", code: overlapStaging },
  { path: "src/app/cards/page.tsx", code: overlapPage },
];

describe("single-owner database boundaries", () => {
  it.each(importRunBypass)(
    "refuses direct import_run use outside src/db/import-run.ts: %s",
    (code) => {
      expect(errors("src/imports/stock.ts", code)).toEqual([IMPORT_RUN]);
    },
  );

  it.each(priceBypass)("refuses direct card_price use outside src/db/prices.ts: %s", (code) => {
    expect(errors("src/db/search/prices.ts", code)).toEqual([PRICES]);
  });

  it.each(stockBypass)("refuses direct stock table use outside src/db/stock.ts: %s", (code) => {
    expect(errors("src/db/search/stock.ts", code)).toEqual([STOCK]);
  });

  it.each(paceBypass)(
    "refuses direct moxfield_pace use outside src/lib/moxfield/pace.ts: %s",
    (code) => {
      expect(errors("src/lib/moxfield/gate.ts", code)).toEqual([PACE]);
      expect(errors("src/imports/scryfall.ts", code)).toEqual([PACE]);
    },
  );

  it("refuses export * from schema outside owning modules", () => {
    expect(errors("src/lib/reexport.ts", reexportAllSchema)).toEqual([
      IMPORT_RUN,
      PRICES,
      STOCK,
      PACE,
    ]);
  });

  it.each(shownBypass)("refuses raw shown-printing checks in src/db/search: %s", (code) => {
    expect(errors("src/db/search/flags.ts", code)).toEqual([SHOWN]);
  });

  it.each(shopBypass)("refuses raw shop.listed checks in src/db/search: %s", (code) => {
    expect(errors("src/db/search/shops.ts", code)).toEqual([SHOPS]);
  });

  it.each(allowedCases)(
    "allows owning modules and explicit exceptions: $path",
    ({ path, code }) => {
      expect(errors(path, code)).toEqual([]);
    },
  );

  it("keeps existing restricted-syntax rules active on overlapping paths", () => {
    expect(errors("src/db/prices.ts", overlapStaging)).toEqual([STAGING]);
    expect(errors("src/app/cards/page.tsx", overlapPage)).toEqual([PAGE_EXPORTS, STOCK]);
  });
});

// The design-system rules in oxlint.config.ts (decision 130), outtrue's and the
// design-gaps ones in oxlint-design-rules.mjs: which ones run, and where. index-in-sync has
// no sample: test/server-render.test.tsx holds the stricter check of the component index.

const onPage = (element: string) =>
  `import { cn } from "@/lib/cn";\nimport { Button } from "@/components/ui/button";\nimport { Combobox } from "@ui-sdk/react/combobox";\nexport const Probe = (props: { tone: string; wide: boolean; className?: string }) => <>{props.tone}<Button /><Combobox />${element}</>;\n`;

const refusedElements: [string, string][] = [
  ['<div className="p-[13px]" />', "design-system(no-raw-values)"],
  ['<div className="text-[13px]" />', "design-system(no-raw-values)"],
  ['<div className="bg-pink-500" />', "design-system(semantic-tokens-only)"],
  ["<div className={`bg-${props.tone}`} />", "design-system(no-template-classname)"],
  ["<div style={{ width: 13 }} />", "design-system(no-inline-style)"],
  ["<button>Search</button>", "design-system(no-rebuilt-primitives)"],
  ['<Button className="rounded-none" />', "design-system(layout-only-classname)"],
  // A type role on a primitive is a look too: the primitive takes it through a variant.
  ['<Button className="text-palette-label" />', "design-system(layout-only-classname)"],
  ['<Combobox className="rounded-none" />', "design-system(layout-only-classname)"],
  ['<div className="dark:bg-card" />', "design-system(no-theme-overrides)"],
  // What @shadcn/lint refused and outtrue lets through.
  ['<div className="w-[calc(100%-1rem)]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="leading-[1.3]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="w-[var(--panel)]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="[mask-type:luminance]" />', "design-gaps(no-arbitrary-values)"],
  // Tailwind 4's shorthand for the same thing: a scale step, an opacity variable, or a
  // variable nothing declares.
  ['<div className="text-(--sand-11)" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="hover:bg-(--broadwater-9)" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="bg-card/(--alpha)" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="w-(--does-not-exist)" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="text-(length:--panel-text)" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="shadow-(--shadow-popover)" />', "design-gaps(no-arbitrary-values)"],
  // A fallback inside the shorthand, a modifier in brackets, and a custom property set in
  // place, none of which outtrue's no-raw-values reads.
  ['<div className="bg-(--sand-1,var(--card))" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="w-(--panel,calc(100%-1rem))" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="bg-card/(--alpha,var(--opacity))" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="bg-card/[var(--alpha)]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="bg-card/[0.37]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="text-sm/[17px]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="[--x:#ff0000]" />', "design-gaps(no-arbitrary-values)"],
  // Quoted and escaped delimiters inside brackets keep the enclosing arbitrary value balanced.
  ["<div className=\"before:content-['(']\" />", "design-gaps(no-arbitrary-values)"],
  ["<div className=\"before:content-[']']\" />", "design-gaps(no-arbitrary-values)"],
  ["<div className=\"before:content-['\\'(']\" />", "design-gaps(no-arbitrary-values)"],
  ["<div className=\"before:content-['\\\\']\" />", "design-gaps(no-arbitrary-values)"],
  ["<div className={'before:content-[\"[\"]'} />", "design-gaps(no-arbitrary-values)"],
  ['<div className="before:content-[\\(]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="before:content-[\\)]" />', "design-gaps(no-arbitrary-values)"],
  // An object's keys in cn() are its classes, and so is a template literal with nothing
  // filled in.
  [
    '<div className={cn({ "text-(--sand-11)": props.wide })} />',
    "design-gaps(no-arbitrary-values)",
  ],
  ['<div className={cn({ "rounded-huge": props.wide })} />', "design-gaps(no-unknown-classes)"],
  ["<div className={`w-(--panel)`} />", "design-gaps(no-arbitrary-values)"],
  [
    '<div className={cn("mt-4", props.wide && "w-(--panel)")} />',
    "design-gaps(no-arbitrary-values)",
  ],
  ['<div className="rounded-huge" />', "design-gaps(no-unknown-classes)"],
  ['<div className="hover:rounded-huge" />', "design-gaps(no-unknown-classes)"],
  ['<div className={cn("mt-4", props.wide && "w-huge")} />', "design-gaps(no-unknown-classes)"],
  ['<style>{".probe { color: red }"}</style>', "design-gaps(no-style-elements)"],
  ["<Button className={props.tone} />", "design-gaps(require-static-classes)"],
  ['<Button className={"mt-" + props.tone} />', "design-gaps(require-static-classes)"],
  ['<Button className={cn("mt-4", props.tone)} />', "design-gaps(require-static-classes)"],
];
const allowedElements = [
  '<Button className="mt-4 w-full" />',
  '<div className="group peer/row dark data-[state=open]:mt-2 text-sm font-heading bg-primary" />',
  '<Button className={props.wide ? "w-full" : "w-auto"} />',
  '<Button className={cn("mt-4", props.className)} />',
  // The theme's own classes, where the shorthand would read their variables in place.
  '<div className="aspect-card rounded-2xl bg-card text-palette-body text-muted-foreground shadow-popover" />',
  // Outside the search palette, type sizes are Not decided and keep Tailwind's scale.
  '<p className="text-xs leading-4 font-medium tracking-tight" />',
  // Quoted delimiters inside a variant leave a semantic utility untouched.
  "<div className=\"data-[label='(']:bg-card\" />",
];

// Classes held outside a className: in a const, a + with nothing filled in, a const object's
// property, and a cva() object's values, whose variant names aren't classes.
const withCva = (classes: string) =>
  `import { cva } from "class-variance-authority";\nexport const probeVariants = cva("mt-4", { variants: { size: { default: "${classes}" } } });\n`;
const refusedHolders: [string, string][] = [
  [
    'const panel = "w-" + "(--panel)";\nexport const Probe = () => <div className={panel} />;\n',
    "design-gaps(no-arbitrary-values)",
  ],
  [
    'const styles = { card: "rounded-huge" } as const;\nexport const Probe = () => <div className={styles.card} />;\n',
    "design-gaps(no-unknown-classes)",
  ],
  [withCva("w-huge"), "design-gaps(no-unknown-classes)"],
];
const allowedCva = withCva("w-full");

// A library a primitive wraps: Base UI from outtrue's own list, and cmdk, which
// oxlint.config.ts adds to it.
const refusedImports = [
  'import { Command } from "cmdk";\nexport { Command };',
  'import { Dialog } from "@base-ui/react/dialog";\nexport { Dialog };',
];
const allowedImports = ['import type { Command } from "cmdk";\nexport type { Command };'];

// The one cn is src/lib/cn.ts's: the package's own reads a text-palette-<role> class as a
// colour. No file imports another, a primitive and a prototype included.
const otherCn = [
  'import { cn } from "cn";\nexport const classes = cn("mt-4");',
  'import { cn } from "@/lib/utils";\nexport const classes = cn("mt-4");',
];
const cnFiles = [
  "src/app/probe.tsx",
  "src/lib/probe.cts",
  "src/components/ui/probe.tsx",
  "src/app/prototypes/landing/probe.tsx",
  "test/probe.ts",
];
const ourCn = [
  {
    path: "src/app/probe.tsx",
    code: 'import { cn } from "@/lib/cn";\nexport const classes = cn("mt-4");',
  },
  {
    path: "src/lib/cn.ts",
    code: 'import { createCn } from "cn/config";\nexport const cn = createCn({});',
  },
];
// Nor through require(), which is refused in every file.
const requiredCn = 'const { cn } = require("cn");\nmodule.exports = cn("mt-4");\n';

// The parts with no look of their own (src/components/INDEX.md), for the prototypes alone.
const prototypeParts: [string, string][] = [
  ["ButtonBase", "button"],
  ["CommandRoot", "command"],
  ["CommandField", "command"],
  ["CommandItems", "command"],
  ["CommandSection", "command"],
  ["CommandRow", "command"],
  ["DialogBackdrop", "dialog"],
  ["DialogPopup", "dialog"],
  ["PopoverPortal", "popover"],
  ["PopoverPositioner", "popover"],
  ["PopoverPopup", "popover"],
];
const withPart = ([part, file]: [string, string]) =>
  `import { ${part} } from "@/components/ui/${file}";\nexport const Probe = () => <${part} />;\n`;
const PROTOTYPE = "src/app/prototypes/landing/probe.tsx";

const withIcon = (element: string) =>
  `import { XIcon } from "lucide-react";\nimport { ButtonBase } from "@/components/ui/button";\nexport const Probe = () => ${element};\n`;
const unnamedIconButton = withIcon("<ButtonBase><XIcon /></ButtonBase>");
const namedIconButton = withIcon('<ButtonBase aria-label="Clear search"><XIcon /></ButtonBase>');

// A composable primitive on a page, with every part it needs or one short.
const composing = (element: string) =>
  [
    'import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox";',
    'import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";',
    'import { Dialog, DialogBackdrop, DialogContent, DialogDescription, DialogPopup, DialogPortal, DialogTitle, DialogTrigger } from "@/components/ui/dialog";',
    'import { Drawer, DrawerContent, DrawerDescription, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer";',
    'import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";',
    'import { Popover, PopoverContent, PopoverPopup, PopoverPortal, PopoverPositioner, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";',
    'import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";',
    `export const Probe = (props: { open: boolean; children?: React.ReactNode }) => ${element};`,
    "export const parts = [ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, CommandEmpty, CommandInput, CommandItem, CommandList, DialogBackdrop, DialogContent, DialogDescription, DialogPopup, DialogPortal, DialogTitle, DialogTrigger, DrawerContent, DrawerDescription, DrawerTitle, DrawerTrigger, InputGroupAddon, InputGroupButton, InputGroupInput, PopoverContent, PopoverPopup, PopoverPortal, PopoverPositioner, PopoverTitle, PopoverTrigger, TooltipContent, TooltipTrigger];",
    "",
  ].join("\n");
const incomplete = [
  // The dialog src/app/prototypes/palette-variants/palette-shell.tsx had: no title.
  '<Dialog open={props.open}><DialogPortal><DialogBackdrop /><DialogPopup aria-label="Search" /></DialogPortal></Dialog>',
  "<Dialog><DialogTrigger>Advanced search</DialogTrigger><DialogContent><DialogDescription>Pick what the bar finds.</DialogDescription></DialogContent></Dialog>",
  "<Dialog><DialogTrigger>Advanced search</DialogTrigger></Dialog>",
  "<Drawer><DrawerTrigger>Search area</DrawerTrigger><DrawerContent><DrawerDescription>Only shops inside it count.</DrawerDescription></DrawerContent></Drawer>",
  "<Popover><PopoverTrigger>Search area</PopoverTrigger></Popover>",
  "<Popover><PopoverContent><PopoverTitle>Search area</PopoverTitle></PopoverContent></Popover>",
  "<Tooltip><TooltipTrigger>Advanced search</TooltipTrigger></Tooltip>",
  '<Command label="Cards"><CommandList><CommandItem>Sol Ring</CommandItem></CommandList></Command>',
  '<Combobox items={["Sol Ring"]}><ComboboxInput aria-label="Card name" /></Combobox>',
  '<InputGroup><InputGroupInput aria-label="Card name" /></InputGroup>',
].map(composing);
const complete = [
  '<Dialog open={props.open}><DialogPortal><DialogBackdrop /><DialogPopup><DialogTitle className="sr-only">Search</DialogTitle></DialogPopup></DialogPortal></Dialog>',
  "<Dialog><DialogTrigger>Advanced search</DialogTrigger><DialogContent><DialogTitle>Advanced search</DialogTitle></DialogContent></Dialog>",
  "<Drawer><DrawerTrigger>Search area</DrawerTrigger><DrawerContent><DrawerTitle>Search area</DrawerTitle></DrawerContent></Drawer>",
  "<Popover><PopoverTrigger>Search area</PopoverTrigger><PopoverContent><PopoverTitle>Search area</PopoverTitle></PopoverContent></Popover>",
  "<Popover><PopoverTrigger>Search area</PopoverTrigger><PopoverPortal><PopoverPositioner><PopoverPopup /></PopoverPositioner></PopoverPortal></Popover>",
  "<Tooltip><TooltipTrigger>Advanced search</TooltipTrigger><TooltipContent>Pick colours</TooltipContent></Tooltip>",
  '<Command label="Cards"><CommandInput /><CommandList><CommandEmpty>No cards found</CommandEmpty></CommandList></Command>',
  '<Combobox items={["Sol Ring"]}><ComboboxInput aria-label="Card name" /><ComboboxContent><ComboboxList>{(name: string) => <ComboboxItem key={name} value={name}>{name}</ComboboxItem>}</ComboboxList></ComboboxContent></Combobox>',
  '<InputGroup><InputGroupInput aria-label="Card name" /><InputGroupAddon><InputGroupButton>Clear</InputGroupButton></InputGroupAddon></InputGroup>',
  // A part may come from the caller, so a root that renders its children is left alone.
  "<Dialog open={props.open}>{props.children}</Dialog>",
].map(composing);
// Every other part a composable primitive's file exports, alone under its root. The rule
// knows each one, so none hides a part from it, and the parts the root lacks are reported.
const composable: [string, string, object][] = [
  ["Combobox", "combobox", combobox],
  ["Command", "command", command],
  ["Dialog", "dialog", dialog],
  ["Drawer", "drawer", drawer],
  ["InputGroup", "input-group", inputGroup],
  ["Popover", "popover", popover],
  ["Tooltip", "tooltip", tooltip],
];
const loneParts = composable.flatMap(([root, file, exports]) =>
  Object.keys(exports)
    .filter((part) => /^[A-Z]/.test(part) && part !== root)
    .map((part) => ({
      root,
      part,
      code: `import { ${root}, ${part} } from "@/components/ui/${file}";\nexport const Probe = () => <${root}><${part} /></${root}>;\n`,
    })),
);

// Search palette text takes a type role (DESIGN.md, "Typography"): one part of a type style
// from Tailwind's scale is refused in the palette's files, in a constant too.
const PALETTE = "src/app/prototypes/search-palette/probe.tsx";
const typeParts = [
  '<p className="text-xs text-muted-foreground" />',
  '<p className="text-sm" />',
  '<p className="sm:text-base" />',
  '<p className="text-lg/7" />',
  '<p className="text-palette-body/6" />',
  '<p className="leading-4" />',
  '<p className="tracking-tight" />',
  '<p className="font-medium" />',
  '<p className={props.wide ? "text-palette-body" : "text-sm"} />',
  '<p className={cn("truncate", props.wide && "font-semibold")} />',
  '<p className={cn({ "text-sm": props.wide })} />',
  "<p className={`text-sm`} />",
  "<p className=\"data-[label='(']:text-sm\" />",
  "<p className=\"data-[label='a]']:text-sm\" />",
].map(onPage);
const typePartArbitrary = [
  ...[
    '<p className="[font-size:17px]" />',
    '<p className="text-(length:--custom-size)" />',
    '<p className="font-[450]" />',
    '<p className="font-[weight:450]" />',
    '<p className="font-(weight:--picked)" />',
  ].map(onPage),
  'const weight = "font-[450]";\nexport const Probe = () => <p className={weight} />;\n',
];
const typePartsInConstants = [
  [
    'import { cn } from "@/lib/cn";',
    'const meta = "text-xs text-muted-foreground" as const;',
    'export const Probe = () => <><p className={meta} /><p className={cn(meta, "tabular-nums")} /></>;',
    "",
  ].join("\n"),
  [
    "export function Probe() {",
    '  const meta = "text-xs text-muted-foreground";',
    "  return <p className={meta} />;",
    "}",
    "",
  ].join("\n"),
  [
    "const styles = { meta: `text-xs text-muted-foreground` } as const;",
    "export const Probe = () => <p className={styles.meta} />;",
    "",
  ].join("\n"),
  [
    'const meta = "text-xs" + " text-muted-foreground";',
    "export const Probe = () => <p className={meta} />;",
    "",
  ].join("\n"),
];
const typeRoles = [
  '<p className="truncate text-center font-heading text-palette-row text-muted-foreground tabular-nums uppercase" />',
  '<p className="text-palette-body font-mono text-foreground" />',
  '<p className={cn("text-palette-caption", props.wide ? "text-foreground" : "text-muted-foreground")} />',
].map(onPage);

// The rules that read a primitive's own file, and the import layers, compare the file's path
// from the run's working folder with src/components/ui, so each of these is linted from its
// own folder. There the primitives folder holds the probe alone, which has no line in the
// component index: index-in-sync says so each time and is left out of what is compared.
const PRIMITIVE = "src/components/ui/probe.tsx";
const inPrimitive = (body: string) =>
  `import { cva, type VariantProps } from "class-variance-authority";\nimport { cn } from "@/lib/cn";\nexport const probeVariants = cva("inline-flex", { variants: { size: { default: "h-5", palette: "h-6" } } });\nexport type Size = VariantProps<typeof probeVariants>;\n${body}\n`;
const refusedPrimitives: { path: string; code: string; rule: string }[] = [
  {
    path: PRIMITIVE,
    code: inPrimitive(
      'export function Probe({ className, ...props }: React.ComponentProps<"kbd">) { return <kbd {...props} />; }',
    ),
    rule: "design-system(classname-passthrough)",
  },
  {
    path: PRIMITIVE,
    code: inPrimitive(
      "export function Probe({ size }: { size: string }) { return <kbd data-size={size} />; }",
    ),
    rule: "design-system(closed-variants)",
  },
  {
    path: PRIMITIVE,
    code: inPrimitive(
      "export function Probe({ large }: { large?: boolean }) { return <kbd data-large={large} />; }",
    ),
    rule: "design-system(no-boolean-variants)",
  },
  {
    path: "src/components/ui/pricing-card.tsx",
    code: inPrimitive("export function PricingCard() { return <div />; }"),
    rule: "design-system(primitive-naming)",
  },
  {
    path: PRIMITIVE,
    code: 'import { ShopStock } from "@/components/shop-stock";\nexport const Probe = ShopStock;\n',
    rule: "design-system(one-way-imports)",
  },
  {
    path: PRIMITIVE,
    code: 'import HomeScreen from "@/app/page";\nexport const Probe = HomeScreen;\n',
    rule: "design-system(one-way-imports)",
  },
  {
    path: "src/components/shop-stock.tsx",
    code: 'import HomeScreen from "../app/page";\nexport const Probe = HomeScreen;\n',
    rule: "design-system(one-way-imports)",
  },
];
const allowedPrimitives = [
  {
    path: PRIMITIVE,
    code: inPrimitive(
      'import { Button } from "@/components/ui/button";\nexport function Probe({ className, size, ...props }: React.ComponentProps<"kbd"> & Size) { return <kbd className={cn(probeVariants({ size }), className)} {...props}><Button /></kbd>; }',
    ),
  },
  // shadcn's own source as its CLI writes it (decision 89): the rules for a page's classes
  // don't read it.
  {
    path: PRIMITIVE,
    code: 'export const Probe = () => <div className="text-[0.8rem] rounded-huge origin-(--transform-origin) aspect-(--ratio) bg-(--drawer-bleed-background,var(--color-popover))" />;\n',
  },
  {
    path: "src/components/shop-stock.tsx",
    code: 'import { Button } from "@/components/ui/button";\nexport const ShopStock = () => <Button />;\n',
  },
  {
    path: "src/app/shops/page.tsx",
    code: 'import { ShopStock } from "@/components/shop-stock";\nexport default ShopStock;\n',
  },
];

const designCases = [
  ...[...refusedElements.map(([element]) => element), ...allowedElements].map((element) => ({
    path: "src/app/probe.tsx",
    code: onPage(element),
  })),
  ...[...refusedHolders.map(([code]) => code), allowedCva].map((code) => ({
    path: "src/app/probe.tsx",
    code,
  })),
  ...[...refusedImports, ...allowedImports].map((code) => ({ path: "src/app/probe.tsx", code })),
  ...cnFiles.flatMap((path) => otherCn.map((code) => ({ path, code }))),
  ...ourCn,
  { path: "src/lib/probe.cjs", code: requiredCn },
  ...prototypeParts.flatMap((part) => [
    { path: "src/app/probe.tsx", code: withPart(part) },
    { path: "src/components/shop-stock.tsx", code: withPart(part) },
    { path: PRIMITIVE, code: withPart(part) },
    { path: PROTOTYPE, code: withPart(part) },
  ]),
  ...[unnamedIconButton, namedIconButton].map((code) => ({ path: PROTOTYPE, code })),
  ...[...incomplete, ...complete, ...loneParts.map(({ code }) => code)].map((code) => ({
    path: PROTOTYPE,
    code,
  })),
  ...[...typeParts, ...typePartArbitrary, ...typePartsInConstants, ...typeRoles].map((code) => ({
    path: PALETTE,
    code,
  })),
  { path: PROTOTYPE, code: typeParts[0]! },
  ...[...refusedPrimitives, ...allowedPrimitives].map(({ path, code }) => ({
    path,
    code,
    fromItsFolder: true,
  })),
];

// What the design-system rules report when linting the text as that file, and their names,
// one a finding.
function designFindings(path: string, code: string): Finding[] {
  return findings({ path, code }).filter(
    ({ rule }) => rule.startsWith("design-system(") || rule.startsWith("design-gaps("),
  );
}

function designRules(path: string, code: string): string[] {
  return designFindings(path, code).map((finding) => finding.rule);
}

const DEPRECATED = ["design-system(no-deprecated)"];

describe("the design-system rules on the site's code", () => {
  it.each(refusedElements)("refuses %s", (element, rule) => {
    expect(designRules("src/app/probe.tsx", onPage(element))).toEqual([rule]);
  });

  it("points colour scale shorthand to Tier 2 semantic tokens", () => {
    expect(
      designFindings("src/app/probe.tsx", onPage('<div className="text-(--sand-11)" />')),
    ).toEqual([
      {
        rule: "design-gaps(no-arbitrary-values)",
        text: expect.stringContaining("Tier 2 token"),
      },
    ]);
  });

  it.each(allowedElements)("allows %s", (element) => {
    expect(designRules("src/app/probe.tsx", onPage(element))).toEqual([]);
  });

  it.each(refusedImports)("refuses %s", (code) => {
    expect(designRules("src/app/probe.tsx", code)).toEqual(["design-system(wrapped-libraries)"]);
  });

  it.each(allowedImports)("allows %s", (code) => {
    expect(designRules("src/app/probe.tsx", code)).toEqual([]);
  });

  it.each(cnFiles)("refuses a cn that isn't src/lib/cn.ts's in %s, and names ours", (path) => {
    for (const code of otherCn) {
      expect(designFindings(path, code)).toEqual([
        { rule: DEPRECATED[0], text: expect.stringContaining("Import from @/lib/cn.") },
      ]);
    }
  });

  it.each(ourCn)("allows the cn import in $path", ({ path, code }) => {
    expect(designRules(path, code)).toEqual([]);
  });

  it("refuses the package's cn through require()", () => {
    expect(findings({ path: "src/lib/probe.cjs", code: requiredCn })).toContainEqual({
      rule: "typescript(no-require-imports)",
      text: expect.any(String),
    });
  });

  it.each(refusedHolders)("refuses a class held outside a className: %s", (code, rule) => {
    expect(designRules("src/app/probe.tsx", code)).toEqual([rule]);
  });

  it("reads a cva() object's values, not its variant names", () => {
    expect(designRules("src/app/probe.tsx", allowedCva)).toEqual([]);
  });
});

describe("the parts with no look of their own", () => {
  it.each(prototypeParts)("refuses %s outside src/app/prototypes", (part, file) => {
    const code = withPart([part, file]);
    expect(designRules("src/app/probe.tsx", code)).toEqual(DEPRECATED);
    expect(designRules("src/components/shop-stock.tsx", code)).toEqual(DEPRECATED);
    expect(designRules(PRIMITIVE, code)).toEqual(DEPRECATED);
  });

  it("names the styled part to use", () => {
    const [refusal] = designFindings("src/app/probe.tsx", withPart(prototypeParts[0]!));
    expect(refusal?.text).toContain("Use Button (ButtonBase has no look");
  });

  it.each(prototypeParts)("allows %s in a prototype", (part, file) => {
    expect(designRules(PROTOTYPE, withPart([part, file]))).toEqual([]);
  });

  it("holds an icon-only ButtonBase to a label, as it holds Button", () => {
    expect(designRules(PROTOTYPE, unnamedIconButton)).toEqual(["design-system(icon-button-label)"]);
    expect(designRules(PROTOTYPE, namedIconButton)).toEqual([]);
  });
});

describe("a composable primitive on a page", () => {
  it.each(incomplete)("refuses one that lacks a part: %s", (code) => {
    expect(designRules(PROTOTYPE, code)).toEqual(["design-system(complete-composition)"]);
  });

  it.each(complete)("allows one with every part: %s", (code) => {
    expect(designRules(PROTOTYPE, code)).toEqual([]);
  });

  it.each(loneParts)("refuses <$root> with only <$part> under it", ({ code }) => {
    expect(designRules(PROTOTYPE, code)).toEqual(["design-system(complete-composition)"]);
  });
});

describe("search palette text", () => {
  it.each(typeParts)("refuses one part of a type style: %s", (code) => {
    expect(designFindings(PALETTE, code)).toEqual([
      {
        rule: "design-gaps(palette-type-roles)",
        text: expect.stringContaining("Use the text-palette-<role> class"),
      },
    ]);
  });

  it.each(typePartsInConstants)(
    "refuses it in a constant the className names, once: %s",
    (code) => {
      expect(designRules(PALETTE, code)).toEqual(["design-gaps(palette-type-roles)"]);
    },
  );

  it.each(typePartArbitrary)("refuses arbitrary font properties too: %s", (code) => {
    expect(designRules(PALETTE, code)).toContain("design-gaps(palette-type-roles)");
  });

  it.each(typeRoles)("allows a type role with a colour, a family and figures: %s", (code) => {
    expect(designRules(PALETTE, code)).toEqual([]);
  });

  it("leaves Tailwind's scale to the other prototypes", () => {
    expect(designRules(PROTOTYPE, typeParts[0]!)).toEqual([]);
  });
});

describe("a primitive's own file, and the import layers", () => {
  const rules = (path: string, code: string) =>
    designRules(path, code).filter((rule) => rule !== "design-system(index-in-sync)");

  it.each(refusedPrimitives)("refuses $rule in $path", ({ path, code, rule }) => {
    expect(rules(path, code)).toEqual([rule]);
  });

  it.each(allowedPrimitives)("allows $path: $code", ({ path, code }) => {
    expect(rules(path, code)).toEqual([]);
  });
});

// Knip leaves the exports of pages and test files alone, so oxlint.config.ts holds a
// page or layout to the names Next reads, and a test file to none (Greptile on #459).

const PAGE = "src/app/page.tsx";
const TEST = "test/stock.test.ts";

const allowedInPage = [
  "export default function Page() { return null; }",
  "export const metadata = {};",
  "export async function generateMetadata() { return {}; }",
  "export const revalidate = 60;",
  "const revalidate = 60;\nexport { revalidate };",
];
const refusedInPage = [
  "export const probe = 1;",
  "export function probe() {}",
  "export class Probe {}",
  "export type Probe = string;",
  "export interface Probe { a: string }",
  "const value = { probe: 1 };\nexport const { probe } = value;",
  "const probe = 1;\nexport { probe };",
  "const value = 1;\nexport { value as probe };",
  'export { userAgent } from "@/lib/http-client";',
  'export * from "@/lib/http-client";',
];
const refusedInTest = [
  "export const probe = 1;",
  "export default {};",
  "export type Probe = string;",
  'export * from "./helper";',
];
const exportCases = [
  ...[...allowedInPage, ...refusedInPage].map((code) => ({ path: PAGE, code })),
  { path: "src/app/layout.tsx", code: "export const probe = 1;" },
  ...refusedInTest.map((code) => ({ path: TEST, code })),
  { path: "test/db.ts", code: "export const probe = 1;" },
];

// Whether linting the text as that file's refuses it.
function refused(path: string, code: string): boolean {
  return findings({ path, code }).some((finding) => finding.rule === "local(restricted-syntax)");
}

describe("exports from a page or layout", () => {
  it.each(allowedInPage)("allows what Next reads: %s", (code) => {
    expect(refused(PAGE, code)).toBe(false);
  });

  it.each(refusedInPage)("refuses anything else: %s", (code) => {
    expect(refused(PAGE, code)).toBe(true);
  });

  it("holds a layout to the same names", () => {
    expect(refused("src/app/layout.tsx", "export const probe = 1;")).toBe(true);
  });
});

describe("exports from a test file", () => {
  it.each(refusedInTest)("refuses every export: %s", (code) => {
    expect(refused(TEST, code)).toBe(true);
  });

  it("lets an ordinary test module export a shared helper", () => {
    expect(refused("test/db.ts", "export const probe = 1;")).toBe(false);
  });
});

// oxlint.config.ts holds every import to the shared code the Scryfall and MTGJSON
// imports share: HTTP through createHttpClient, the command line through
// runImportCommand, staging through src/db/staging.ts.

const HTTP = expect.stringContaining(
  "Fetch through createHttpClient (src/lib/http-client/index.ts)",
);
const NETWORK = expect.stringContaining(
  "Node's network modules stay in the transports, src/lib/http-client/moxfield.ts and scryfall-transport.ts",
);
const TRANSPORT = expect.stringContaining(
  "(src/lib/moxfield/deck.ts): it keeps calls more than a second apart",
);
const COMPUTED = expect.stringContaining("Import a module by its name written out");
const COMMAND = expect.stringContaining("Go through runImportCommand (src/imports/command.ts)");

const globalFetch = [
  'export const get = () => fetch("https://api.example.invalid/sets");',
  // The way a second client would copy http-client/index.ts.
  "export const pick = (options: { fetch?: typeof fetch }) => options.fetch ?? fetch;",
  'export const get = () => globalThis.fetch("https://mtgjson.com/api/v5/Meta.json");',
];
// The global fetch reached through a global object: Node's global, a chain of them, a
// TypeScript wrapper, a computed member, destructuring, a const that keeps one.
const throughGlobalObject = [
  'export const get = () => global.fetch("https://api.example.invalid/sets");',
  'export const get = () => global["fetch"]("https://api.example.invalid/sets");',
  'export const get = () => window.window.fetch("https://api.example.invalid/sets");',
  'export const get = () => globalThis.self["fetch"]("https://api.example.invalid/sets");',
  'export const get = () => self[`fetch`]("https://api.example.invalid/sets");',
  'export const get = () => (window.window as Window).fetch("https://api.example.invalid/sets");',
  'export const get = () => globalThis!.fetch("https://api.example.invalid/sets");',
  "export const { fetch } = globalThis;",
  "export const { fetch: get } = global;",
  "export const { window: { fetch: get } } = globalThis;",
  "export const take = (to: { fetch?: unknown }) => ({ fetch: to.fetch } = window);",
  "export const pick = ({ fetch: get } = self.window) => get;",
  'const g = globalThis;\nexport const get = () => g.fetch("https://api.example.invalid/sets");',
  'const g = window as Window;\nexport const get = () => g["fetch"]("https://api.example.invalid/sets");',
  "const g = globalThis;\nconst w = g.window;\nexport const { fetch } = w;",
  'const { window: w } = globalThis;\nexport const get = () => w.fetch("https://api.example.invalid/sets");',
  'const g = globalThis?.window;\nexport const get = () => g.fetch("https://api.example.invalid/sets");',
  'const { window: w = window } = window;\nexport const get = () => w.fetch("https://api.example.invalid/sets");',
  'export const { "fetch": get } = globalThis;',
  // A choice whose every side is a global object.
  'const root = typeof window === "undefined" ? global : window;\nexport const get = () => root.fetch("https://api.example.invalid/sets");',
  'const g = window ?? globalThis;\nexport const get = () => g.fetch("https://api.example.invalid/sets");',
  'export const get = () => (self || window).fetch("https://api.example.invalid/sets");',
  'export const get = (a: boolean, b: boolean) => (a ? window : b ? self : globalThis.window).fetch("x");',
  "export const { fetch } = typeof window === 'undefined' ? global : (window as Window);",
];
// Requests the browser sends without fetch could go anywhere, so lint refuses them in all
// of src, our own routes included.
const otherRequests = [
  'export const get = () => {\n  const request = new XMLHttpRequest();\n  request.open("GET", "https://api.example.invalid/sets");\n  request.send();\n};',
  'export const events = () => new EventSource("https://api.example.invalid/sets");',
  'export const events = () => new EventSource("/api/suggest?q=bolt");',
  'export const events = () => new window.EventSource("https://api.example.invalid/sets");',
  'export const beacon = () => navigator.sendBeacon("https://api.example.invalid/sets");',
  'export const beacon = () => navigator.sendBeacon("/api/suggest?q=bolt");',
  'export const beacon = () => globalThis.window.navigator["sendBeacon"]("/api/suggest");',
  "export const { sendBeacon } = navigator;",
  "export const { navigator: { sendBeacon: beacon } } = window;",
  'const n = navigator;\nexport const beacon = () => n.sendBeacon("https://api.example.invalid/sets");',
  'const { navigator: n } = self;\nexport const beacon = () => n.sendBeacon("/api/suggest");',
  'const { "navigator": n } = window;\nexport const beacon = () => n.sendBeacon("/api/suggest");',
  'const n = typeof window === "undefined" ? globalThis.navigator : navigator;\nexport const beacon = () => n.sendBeacon("/api/suggest");',
];
const otherFetch = [
  "export type Options = { fetch?: typeof fetch };",
  "export type Fetch = typeof globalThis.fetch;",
  "export const call = (fetch: (url: string) => void) => fetch('x');",
  "export const take = (options: { fetch?: typeof fetch }) => options.fetch;",
  "export const take = (window: { fetch: () => void }) => window.fetch;",
  // A const that keeps a global object but takes something else from it, and a
  // parameter of the same name.
  "const holder = globalThis as { gate?: number };\nexport const gate = () => holder.gate;",
  "const g = globalThis;\nexport const call = (g: { fetch: () => void }) => g.fetch();\nexport const all = g;",
  // The rest of navigator, and a sendBeacon that isn't the browser's.
  "export const copy = (text: string) => navigator.clipboard.writeText(text);",
  "const n = window.navigator;\nexport const agent = () => n.userAgent;",
  "export const send = (navigator: { sendBeacon: (url: string) => boolean }) => navigator.sendBeacon('x');",
  // A default the value never needs, a key with a dot in it, and defaults that read the
  // const they set.
  'const { client = window } = { client: { fetch: () => Promise.resolve("cached") } };\nexport const load = () => client.fetch();',
  'const globals = globalThis as Record<string, unknown>;\nexport const on = () => globals["navigator.sendBeacon"];',
  "const { window: w = w } = window;\nexport const name = () => w.name;",
  "const { window: { window: w } = w } = window;\nexport const name = () => w.name;",
  // A choice with another value on one side, which may never hold the global; one whose
  // test alone is a global object; and one between two different globals.
  'const cached = { fetch: () => Promise.resolve("cached") };\nconst g = typeof window === "undefined" ? cached : window;\nexport const load = () => g.fetch();',
  "export const load = (cached?: { fetch: () => void }) => (cached ?? window).fetch();",
  "export const load = (cached: { fetch: () => void }) => (window || cached).fetch();",
  "export const load = (a: { fetch: () => void }, b: { fetch: () => void }) => (window ? a : b).fetch();",
  'const n = self.window ? navigator : globalThis;\nexport const beacon = () => n.sendBeacon("x");',
];
const localFetch = 'export const get = () => fetch("http://127.0.0.1:3000/");';
// Next runs a page, layout, template and default, and a route handler, on the server.
const pageFetch = ["fetch", "globalThis.fetch"].map(
  (call) =>
    `export default async function Page() {\n  await ${call}("https://api.example.invalid/sets");\n  return null;\n}`,
);
const pages = [
  "src/app/page.tsx",
  "src/app/layout.tsx",
  "src/app/decks/template.tsx",
  "src/app/decks/default.tsx",
];
const routeFetch = ["fetch", "globalThis.fetch"].map(
  (call) => `export const GET = () => ${call}("https://api.example.invalid/sets");`,
);
// Server code beside a page: a server action, a module a page imports, a server component.
const serverModules = [
  { path: "src/app/decks/actions.ts", directive: '"use server";\n' },
  { path: "src/app/decks/read-deck.ts", directive: "" },
  { path: "src/components/shop-stock.tsx", directive: "" },
];
// A module that starts with "use client" runs in the browser, where createHttpClient
// can't, and calls our own routes with the bare fetch: an address of one slash and a
// path. Anything else could send the player's browser to Scryfall's API.
const clientModules = ["src/components/name-search.tsx", "src/app/decks/deck-form.tsx"];
const USE_CLIENT = '"use client";\n';
const ownRoutes = [
  'export const suggest = () => fetch("/api/suggest?q=bolt");',
  "export const suggest = (q: string) => fetch(`/api/suggest?q=${q}`);",
  'export const suggest = (signal: AbortSignal) => fetch("/api/suggest?q=bolt", { signal });',
];
const otherAddresses = [
  'export const get = () => fetch("https://api.example.invalid/sets");',
  "export const get = (id: string) => fetch(`https://api.example.invalid/cards/${id}`);",
  // A second slash or a backslash starts another host, and a tab or newline is dropped.
  'export const get = () => fetch("//api.example.invalid/sets");',
  'export const get = () => fetch("/\\\\api.example.invalid/sets");',
  'export const get = () => fetch("/\\t/api.example.invalid/sets");',
  "export const get = (path: string) => fetch(`/${path}`);",
  "export const get = (url: string) => fetch(url);",
  "export const get = fetch;",
  'export const suggest = () => window.fetch("/api/suggest?q=bolt");',
];
const BARE_FETCH = expect.stringContaining(
  'Browser code, in a module that starts with "use client", calls the bare fetch with one of our own routes',
);
const ownCommandLine = [
  'import { parseArgs } from "node:util";\nparseArgs({ options: {} });',
  'import { connectForImport } from "@/db/client";\nconnectForImport();',
  'import { connectForImport } from "../db/client";\nconnectForImport();',
  'import postgres from "postgres";\npostgres("postgres:///x");',
  "export const path = process.argv[2];",
  'console.error("failed");\nprocess.exit(1);',
  "process.exitCode = 1;",
];
const commandLine =
  'import { parseArgs } from "node:util";\nparseArgs({ options: {} });\nprocess.exit(1);';
const restOfUtil = 'import { styleText } from "node:util";\nconsole.log(styleText("red", "x"));';
const ownStaging = [
  "export const make = (name: string) => sql.raw(`CREATE TEMPORARY TABLE IF NOT EXISTS ${name} (key text)`);",
  'export const make = () => sql.raw("CREATE TEMP TABLE IF NOT EXISTS staged (key text)");',
  "export const fill = (client: Sql, name: string) => client`COPY ${client(name)} (key) FROM STDIN`;",
];
const networkImports = [
  'import { request } from "node:https";\nexport const send = request;',
  'import https from "https";\nexport const send = https.request;',
  'import { request } from "node:http";\nexport const send = request;',
  'import { connect } from "http2";\nexport const open = connect;',
  'import { connect } from "node:tls";\nexport const open = connect;',
  'import { createConnection } from "net";\nexport const open = createConnection;',
  'import { Agent } from "undici";\nexport const agent = new Agent();',
  'import Agent from "undici/lib/dispatcher/agent.js";\nexport const agent = new Agent();',
  'export { request } from "node:https";',
  'export const load = () => import("node:https");',
];
const computedImport =
  'const name = ["node", "https"].join(":");\nexport const load = () => import(name);';
const transport = [
  'import * as moxfield from "@/lib/http-client/moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "@/lib/http-client/moxfield.js";\nexport const transport = moxfield;',
  'import { moxfieldDeckId } from "../http-client/moxfield";\nexport const id = moxfieldDeckId;',
  'import { moxfieldDeckId } from "../http-client/moxfield.ts";\nexport const id = moxfieldDeckId;',
  // As http-client/index.ts, beside the transport, would write it.
  'import * as moxfield from "./moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "./moxfield.ts";\nexport const transport = moxfield;',
  'export const load = () => import("@/lib/http-client/moxfield");',
  'export const load = () => import("@/lib/http-client/moxfield.js");',
  'export const load = () => import("./moxfield");',
  // A ./ segment inside the path names the same file.
  'import * as moxfield from "@/lib/http-client/./moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "././moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "../http-client/./moxfield";\nexport const transport = moxfield;',
];
const transportTypes =
  'import type { MoxfieldAnswer } from "@/lib/http-client/moxfield";\nexport type Answer = MoxfieldAnswer;';
// The folder src/lib/moxfield/ is not the transport.
const moxfieldFolder =
  'import { readMoxfieldDeck } from "@/lib/moxfield/read-deck";\nexport const read = readMoxfieldDeck;';
const outsideTransport = [
  "src/lib/scryfall/api.ts",
  "src/lib/http-client/index.ts",
  "src/lib/moxfield/gate.ts",
  "src/db/stock.ts",
  "src/imports/prices.ts",
  "src/imports/command.ts",
  "src/app/decks/actions.ts",
  "src/tools/dev-server.ts",
];
const workTable = [
  "export const work = sql`",
  "  CREATE TEMPORARY TABLE price_grouped ON COMMIT DROP AS SELECT 1`;",
  'export const note = "a copy of each stock line";',
].join("\n");

const importCases = [
  ...globalFetch.flatMap((code) => [
    { path: "src/lib/mtgjson/files.ts", code },
    { path: "src/imports/prices.ts", code },
    { path: "src/tools/scryfall-search.ts", code },
  ]),
  ...pages.flatMap((path) => pageFetch.map((code) => ({ path, code }))),
  ...routeFetch.map((code) => ({ path: "src/app/api/search/route.ts", code })),
  ...serverModules.flatMap(({ path, directive }) =>
    globalFetch.map((code) => ({ path, code: directive + code })),
  ),
  ...throughGlobalObject.flatMap((code) => [
    { path: "src/lib/mtgjson/files.ts", code },
    { path: "src/imports/prices.ts", code },
  ]),
  ...otherRequests.flatMap((code) => [
    { path: "src/lib/mtgjson/files.ts", code },
    { path: "src/imports/prices.ts", code },
  ]),
  ...clientModules.flatMap((path) =>
    [...ownRoutes, ...otherAddresses, ...throughGlobalObject, ...otherRequests].map((code) => ({
      path,
      code: USE_CLIENT + code,
    })),
  ),
  ...ownRoutes.map((code) => ({ path: "src/components/shop-stock.tsx", code })),
  ...otherFetch.map((code) => ({ path: "src/lib/scryfall/search.ts", code })),
  { path: "src/lib/http-client/index.ts", code: localFetch },
  { path: "src/tools/dev-server.ts", code: localFetch },
  ...ownCommandLine.map((code) => ({ path: "src/imports/stock.ts", code })),
  { path: "src/imports/command.ts", code: commandLine },
  { path: "src/imports/prices.ts", code: restOfUtil },
  ...ownStaging.map((code) => ({ path: "src/db/prices.ts", code })),
  { path: "src/db/prices.ts", code: workTable },
  { path: "src/db/staging.ts", code: ownStaging[2]! },
  ...outsideTransport.flatMap((path) =>
    [...networkImports, computedImport, ...transport, transportTypes, moxfieldFolder].map(
      (code) => ({
        path,
        code,
      }),
    ),
  ),
  ...networkImports.map((code) => ({ path: "src/lib/http-client/moxfield.ts", code })),
  ...networkImports.map((code) => ({ path: "src/lib/moxfield/deck.ts", code })),
  ...transport.map((code) => ({ path: "src/lib/moxfield/deck.ts", code })),
  ...[...networkImports, ...transport].map((code) => ({
    path: "src/lib/http-client/scryfall-transport.ts",
    code,
  })),
];

describe("HTTP from the server code", () => {
  it.each(globalFetch)("refuses the global fetch outside createHttpClient: %s", (code) => {
    expect(errors("src/lib/mtgjson/files.ts", code)).toEqual([HTTP]);
    expect(errors("src/imports/prices.ts", code)).toEqual([HTTP]);
    expect(errors("src/tools/scryfall-search.ts", code)).toEqual([HTTP]);
  });

  it.each(pages)("refuses it in %s, which Next runs on the server", (path) => {
    for (const code of pageFetch) expect(errors(path, code), code).toEqual([HTTP]);
  });

  it("refuses it in a route handler", () => {
    for (const code of routeFetch) {
      expect(errors("src/app/api/search/route.ts", code), code).toEqual([HTTP]);
    }
  });

  it.each(serverModules)("refuses it in $path, server code beside the pages", (module) => {
    for (const code of globalFetch) {
      expect(errors(module.path, module.directive + code), code).toEqual([HTTP]);
    }
  });

  it.each(throughGlobalObject)("refuses it through a global object: %s", (code) => {
    expect(errors("src/lib/mtgjson/files.ts", code)).toEqual([HTTP]);
    expect(errors("src/imports/prices.ts", code)).toEqual([HTTP]);
  });

  it.each(otherRequests)("refuses the browser's other requests: %s", (code) => {
    expect(errors("src/lib/mtgjson/files.ts", code)).toEqual([HTTP]);
    expect(errors("src/imports/prices.ts", code)).toEqual([HTTP]);
  });

  it.each(clientModules)("allows %s, starting with use client, our own routes", (path) => {
    for (const code of ownRoutes) expect(errors(path, USE_CLIENT + code), code).toEqual([]);
  });

  it.each(clientModules)("refuses %s, starting with use client, any other fetch", (path) => {
    for (const code of [...otherAddresses, ...throughGlobalObject, ...otherRequests]) {
      expect(errors(path, USE_CLIENT + code), code).toEqual([BARE_FETCH]);
    }
  });

  it("refuses our own routes in server code", () => {
    for (const code of ownRoutes) {
      expect(errors("src/components/shop-stock.tsx", code), code).toEqual([HTTP]);
    }
  });

  it("refuses it in the tools, a local page included", () => {
    expect(errors("src/tools/dev-server.ts", localFetch)).toEqual([HTTP]);
  });

  it.each(otherFetch)("allows a fetch that isn't the global one, and its type: %s", (code) => {
    expect(errors("src/lib/scryfall/search.ts", code)).toEqual([]);
  });

  it("allows it in createHttpClient", () => {
    expect(errors("src/lib/http-client/index.ts", localFetch)).toEqual([]);
  });
});

describe("Moxfield's transport", () => {
  it.each(outsideTransport)("refuses Node's network modules in %s", (path) => {
    for (const code of networkImports) expect(errors(path, code), code).toEqual([NETWORK]);
  });

  it.each(outsideTransport)("refuses an import() lint can't read in %s", (path) => {
    expect(errors(path, computedImport)).toEqual([COMPUTED]);
  });

  it.each(outsideTransport)("refuses the transport in %s, but not its types", (path) => {
    for (const code of transport) expect(errors(path, code), code).toEqual([TRANSPORT]);
    expect(errors(path, transportTypes)).toEqual([]);
    expect(errors(path, moxfieldFolder)).toEqual([]);
  });

  it("allows Node's network modules in the transport alone", () => {
    for (const code of networkImports) {
      expect(errors("src/lib/http-client/moxfield.ts", code), code).toEqual([]);
      expect(errors("src/lib/moxfield/deck.ts", code), code).toEqual([NETWORK]);
    }
  });

  it("allows the transport in getMoxfieldDeck's module", () => {
    for (const code of transport) expect(errors("src/lib/moxfield/deck.ts", code)).toEqual([]);
  });

  it("allows Node's network modules in Scryfall's transport, but not Moxfield's transport", () => {
    const scryfall = "src/lib/http-client/scryfall-transport.ts";
    for (const code of networkImports) expect(errors(scryfall, code), code).toEqual([]);
    for (const code of transport) expect(errors(scryfall, code), code).toEqual([TRANSPORT]);
  });
});

describe("an import's command line", () => {
  it.each(ownCommandLine)("refuses one of its own: %s", (code) => {
    expect(errors("src/imports/stock.ts", code)).toEqual([COMMAND]);
  });

  it("allows it in runImportCommand", () => {
    expect(errors("src/imports/command.ts", commandLine)).toEqual([]);
  });

  it("allows the rest of node:util", () => {
    expect(errors("src/imports/prices.ts", restOfUtil)).toEqual([]);
  });
});

describe("staging", () => {
  it.each(ownStaging)("refuses a staging table or COPY of its own: %s", (code) => {
    expect(errors("src/db/prices.ts", code)).toEqual([STAGING]);
  });

  it("allows a work table a merge makes and drops, and the word copy in text", () => {
    expect(errors("src/db/prices.ts", workTable)).toEqual([]);
  });

  it("allows both in src/db/staging.ts", () => {
    expect(errors("src/db/staging.ts", ownStaging[2]!)).toEqual([]);
  });
});

// Name a piece before putting it in a query or template literal: lint refuses a call
// nested in a call inside a sql`…` template, and a list built and joined in place inside
// any template literal, in every kind of file the repository has.

const NESTED = expect.stringContaining("Name a piece before putting it inside a query");
const JOINED = expect.stringContaining("Name the list before joining it inside a template literal");

const paths = [
  "src/db/prices.ts",
  "src/db/staging.ts",
  "src/lib/search/query.ts",
  "src/imports/prices.ts",
  "src/tools/stock-reads.ts",
  "src/components/search-box.tsx",
  "src/app/page.tsx",
  "src/app/api/search/route.ts",
  "test/stock.test.ts",
  "test/db.ts",
  "vitest.config.ts",
];

const nestedInSql = [
  "const ids = [1, 2];",
  "console.log(sql`SELECT name FROM card WHERE id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);",
].join("\n");
const joinedInPlace = [
  'const columns = ["name", "set"];',
  'console.log(`SELECT ${[columns[0], columns[1]].join(", ")} FROM card`);',
  'console.log(`SELECT ${columns.map((column) => column.trim()).join(", ")} FROM card`);',
].join("\n");
const named = [
  'const columns = ["name", "set"];',
  "const point = { x: 1, y: 2 };",
  'console.log(`SELECT ${columns.join(", ")} FROM card`);',
  "console.log(sql`SELECT name FROM shop WHERE ${pointSql(point)}`);",
].join("\n");

const namedPieceCases = paths.flatMap((path) =>
  [nestedInSql, joinedInPlace, named].map((code) => ({ path, code })),
);

describe("naming a piece before putting it in a query", () => {
  it.each(paths)("refuses a call nested inside a sql template in %s", (path) => {
    expect(errors(path, nestedInSql)).toEqual([NESTED]);
  });

  it.each(paths)("refuses a list built and joined in a template literal in %s", (path) => {
    expect(errors(path, joinedInPlace)).toEqual([JOINED, JOINED]);
  });

  it.each(paths)("allows a named list and one call to a named helper in %s", (path) => {
    expect(errors(path, named)).toEqual([]);
  });
});

// The local react-class-display-name (oxlint-local-rules.mjs): eslint-plugin-react's
// display-name for a class component without a name, which Oxlint's react/display-name
// never reports (decision 95).

const component = (code: string) => ({
  path: "src/components/probe.tsx",
  code: `import React, { Component } from "react";\n${code}\n`,
});
const classComponents = [
  component("export const K = class extends Component { render() { return null; } };"),
  component("export default class extends React.PureComponent { render() { return null; } }"),
  component("export const K = class Named extends Component { render() { return null; } };"),
  component(
    'export const K = class extends Component { static displayName = "K"; render() { return null; } };',
  ),
  component(
    'export const K = class extends Component { render() { return null; } };\nK.displayName = "K";',
  ),
  component(
    'export const ui = { K: class extends Component { render() { return null; } } };\nui.K.displayName = "K";',
  ),
  component("export const K = class extends Base { render() { return null; } };\nclass Base {}"),
];
const missing = (n: number) =>
  findings(classComponents[n]!)
    .filter((finding) => /display-name/.test(finding.rule))
    .map((finding) => finding.text);
const MISSING = ["Component definition is missing display name"];

describe("a class component's display name", () => {
  it("refuses a class expression without a name", () => {
    expect(missing(0)).toEqual(MISSING);
  });

  it("refuses an exported default class without a name", () => {
    expect(missing(1)).toEqual(MISSING);
  });

  it("allows a class with a name of its own", () => {
    expect(missing(2)).toEqual([]);
  });

  it("allows a static displayName", () => {
    expect(missing(3)).toEqual([]);
  });

  it("allows displayName set on the variable that holds the class", () => {
    expect(missing(4)).toEqual([]);
  });

  it("allows displayName set through an object that holds the class", () => {
    expect(missing(5)).toEqual([]);
  });

  it("passes over a class that isn't a component", () => {
    expect(missing(6)).toEqual([]);
  });
});

// The local react-no-deprecated (oxlint-local-rules.mjs): eslint-plugin-react's
// no-deprecated, which Oxlint's react plugin lacks (decision 95).

const deprecatedCalls = [
  {
    path: "src/components/probe.tsx",
    code: 'import ReactDOM from "react-dom";\nReactDOM.render(null, document.body);\n',
  },
  {
    path: "src/components/probe.mjs",
    code: 'import { hydrate } from "react-dom";\nhydrate(null, document.body);\n',
  },
  {
    path: "src/components/probe.tsx",
    code: 'import { Component } from "react";\nexport class Old extends Component { componentWillMount() {} render() { return null; } }\n',
  },
  {
    path: "src/components/probe.tsx",
    code: 'import { createRoot } from "react-dom/client";\ncreateRoot(document.body).render(null);\n',
  },
];
const deprecated = (n: number) =>
  findings(deprecatedCalls[n]!)
    .filter((finding) => finding.rule === "local(react-no-deprecated)")
    .map((finding) => finding.text);

describe("React's deprecated calls", () => {
  it("refuses ReactDOM.render in TypeScript", () => {
    expect(deprecated(0)).toEqual([expect.stringContaining("ReactDOM.render is deprecated")]);
  });

  it("refuses hydrate in JavaScript", () => {
    expect(deprecated(1)).toEqual([expect.stringContaining("ReactDOM.hydrate is deprecated")]);
  });

  it("refuses a legacy lifecycle method", () => {
    expect(deprecated(2)).toEqual([expect.stringContaining("componentWillMount is deprecated")]);
  });

  it("allows createRoot", () => {
    expect(deprecated(3)).toEqual([]);
  });
});

const cases = [
  ...boundaryCases,
  ...designCases,
  ...exportCases,
  ...importCases,
  ...namedPieceCases,
  ...classComponents,
  ...deprecatedCalls,
];
const results = await lintAs(cases);

function findings({ path, code }: { path: string; code: string }): Finding[] {
  const n = cases.findIndex((one) => one.path === path && one.code === code);
  if (n < 0) throw new Error(`cases doesn't hold ${path}: ${code}`);
  return results[n]!;
}

function errors(path: string, code: string): string[] {
  return findings({ path, code }).map((finding) => finding.text);
}
