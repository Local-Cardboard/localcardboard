import { describe, expect, it } from "vitest";
import * as button from "@/components/ui/button";
import * as combobox from "@/components/ui/combobox";
import * as command from "@/components/ui/command";
import * as dialog from "@/components/ui/dialog";
import * as drawer from "@/components/ui/drawer";
import * as input from "@/components/ui/input";
import * as inputGroup from "@/components/ui/input-group";
import * as popover from "@/components/ui/popover";
import * as textarea from "@/components/ui/textarea";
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
const SYMBOL_LINKS = expect.stringContaining(
  "Show set and card symbols from our own copy, never Scryfall's icon_svg_uri or svg_uri links",
);
const CARD_KEY = expect.stringContaining(
  "Key a card through cardKey, cardKeyOf, isOfCard or isOfCards (src/db/shown-printings.ts)",
);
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
const APP_MODULE = "src/app/shops/read-shops.ts";
const APP_PROTOTYPE = "src/app/prototypes/landing/read-shops.ts";
const symbolLinkBypass = [
  'import { cardSet } from "@/db/schema";\nexport const symbol = () => cardSet.iconSvgUri;',
  'import { cardSymbol } from "@/db/schema";\nexport const symbol = () => cardSymbol.svgUri;',
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`SELECT icon_svg_uri FROM card_set`;",
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`SELECT svg_uri FROM card_symbol`;",
];
const SYMBOL_FILES = [APP_MODULE, "src/components/set-symbol.tsx"];
const cardKeyBypass = [
  'import { cardPrinting } from "@/db/schema";\nexport const key = () => cardPrinting.oracleId;',
  'import { cardPrinting as cp } from "@/db/schema";\nexport const key = () => cp.oracleId;',
  'import * as schema from "@/db/schema";\nexport const key = () => schema.cardPrinting.oracleId;',
  'import { cardPrinting } from "@/db/schema";\nconst { oracleId } = cardPrinting;\nexport const key = () => oracleId;',
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`SELECT DISTINCT oracle_id FROM card_printing`;",
];
const cardKeyOwners = [
  "src/db/search/tags.ts",
  "src/db/search/fields.ts",
  "src/db/search/card-printings.ts",
  "src/db/search/joke-printings.ts",
  "src/db/search/sets.ts",
  "src/db/shown-printings.ts",
];
const otherOracleIds = [
  'import { tagging } from "@/db/schema";\nexport const key = () => tagging.oracleId;',
  "export const word = { oracleid: (value: string) => value };",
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
  ...[shownBypass[0]!, shownBypass[7]!, shopBypass[0]!, shopBypass[4]!].map((code) => ({
    path: APP_PROTOTYPE,
    code,
  })),
  ...symbolLinkBypass.flatMap((code) => [
    { path: APP_PROTOTYPE, code },
    { path: "src/imports/symbols.ts", code },
  ]),
  ...cardKeyOwners.flatMap((path) =>
    [cardKeyBypass[0]!, cardKeyBypass[4]!].map((code) => ({ path, code })),
  ),
  ...otherOracleIds.map((code) => ({ path: "src/db/search/colors.ts", code })),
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
  ...[...shownBypass, ...shopBypass].map((code) => ({ path: APP_MODULE, code })),
  ...cardKeyBypass.map((code) => ({ path: "src/db/search/colors.ts", code })),
  ...symbolLinkBypass.flatMap((code) => SYMBOL_FILES.map((path) => ({ path, code }))),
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

  it.each(shownBypass)("refuses raw shown-printing checks in src/app: %s", (code) => {
    expect(errors(APP_MODULE, code)).toEqual([SHOWN]);
  });

  it.each(shopBypass)("refuses raw shop.listed checks in src/app: %s", (code) => {
    expect(errors(APP_MODULE, code)).toEqual([SHOPS]);
  });

  it.each(symbolLinkBypass)(
    "refuses Scryfall's symbol links in src/app and src/components: %s",
    (code) => {
      for (const path of SYMBOL_FILES) expect(errors(path, code)).toEqual([SYMBOL_LINKS]);
    },
  );

  it.each(cardKeyBypass)(
    "refuses the oracle ID in src/db/search outside its readers, and names cardKey: %s",
    (code) => {
      expect(errors("src/db/search/colors.ts", code)).toEqual([CARD_KEY]);
    },
  );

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
  ['<Button className="text-palette-label" />', "design-system(layout-only-classname)"],
  ['<Combobox className="rounded-none" />', "design-system(layout-only-classname)"],
  ['<div className="dark:bg-card" />', "design-system(no-theme-overrides)"],
  ['<div className="w-[calc(100%-1rem)]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="leading-[1.3]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="w-[var(--panel)]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="[mask-type:luminance]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="text-(--sand-11)" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="hover:bg-(--broadwater-9)" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="bg-card/(--alpha)" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="w-(--does-not-exist)" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="text-(length:--panel-text)" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="shadow-(--shadow-popover)" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="bg-(--sand-1,var(--card))" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="w-(--panel,calc(100%-1rem))" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="bg-card/(--alpha,var(--opacity))" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="bg-card/[var(--alpha)]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="bg-card/[0.37]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="text-sm/[17px]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="[--x:#ff0000]" />', "design-gaps(no-arbitrary-values)"],
  ["<div className=\"before:content-['(']\" />", "design-gaps(no-arbitrary-values)"],
  ["<div className=\"before:content-[']']\" />", "design-gaps(no-arbitrary-values)"],
  ["<div className=\"before:content-['\\'(']\" />", "design-gaps(no-arbitrary-values)"],
  ["<div className=\"before:content-['\\\\']\" />", "design-gaps(no-arbitrary-values)"],
  ["<div className={'before:content-[\"[\"]'} />", "design-gaps(no-arbitrary-values)"],
  ['<div className="before:content-[\\(]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="before:content-[\\)]" />', "design-gaps(no-arbitrary-values)"],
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
  '<div className="aspect-card rounded-2xl bg-card text-palette-body text-muted-foreground shadow-popover" />',
  '<p className="text-xs leading-4 font-medium tracking-tight" />',
  "<div className=\"data-[label='(']:bg-card\" />",
];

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

const refusedImports = [
  'import { Command } from "cmdk";\nexport { Command };',
  'import { Dialog } from "@base-ui/react/dialog";\nexport { Dialog };',
];
const allowedImports = ['import type { Command } from "cmdk";\nexport type { Command };'];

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
const requiredCn = 'const { cn } = require("cn");\nmodule.exports = cn("mt-4");\n';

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
  "<Dialog open={props.open}>{props.children}</Dialog>",
].map(composing);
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

  it.each(loneParts)("refuses <$root> with only <$part> under it", ({ part, code }) => {
    expect(designRules(PROTOTYPE, code)).toEqual([
      "design-system(complete-composition)",
      ...(part === "DialogOverlay" ? DEPRECATED : []),
    ]);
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

function reported(path: string, code: string, rule: string): string[] {
  return findings({ path, code })
    .filter((finding) => finding.rule === rule)
    .map((finding) => finding.text);
}

const COMPOSITE = "src/components/shop-stock.tsx";

const withTooltip = (inside: string) =>
  [
    'import Link from "next/link";',
    'import { Button, ButtonBase } from "@/components/ui/button";',
    'import { Combobox, ComboboxInput, ComboboxTrigger } from "@/components/ui/combobox";',
    'import { Command, CommandInput } from "@/components/ui/command";',
    'import { DialogTrigger } from "@/components/ui/dialog";',
    'import { Input } from "@/components/ui/input";',
    'import { InputGroupButton, InputGroupInput } from "@/components/ui/input-group";',
    'import { Kbd } from "@/components/ui/kbd";',
    'import { PopoverTrigger } from "@/components/ui/popover";',
    'import { Textarea } from "@/components/ui/textarea";',
    'import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";',
    `export const Probe = () => <><Button>Open</Button><Tooltip><TooltipTrigger>Advanced search</TooltipTrigger><TooltipContent>${inside}</TooltipContent></Tooltip></>;`,
    "export const parts = [Link, Button, ButtonBase, Combobox, ComboboxInput, ComboboxTrigger, Command, CommandInput, DialogTrigger, Input, InputGroupButton, InputGroupInput, Kbd, PopoverTrigger, Textarea];",
    "",
  ].join("\n");
const controlsInTooltip: [string, string][] = [
  ["Button", "<Button>Open</Button>"],
  ["a", '<a href="/help">Help</a>'],
  ["button", '<button type="button">Open</button>'],
  ["input", '<input aria-label="Card name" />'],
  ["select", '<select aria-label="Sort" />'],
  ["textarea", '<textarea aria-label="Note" />'],
  ["Button", "<p>Pick colours <span><Button>Open</Button></span></p>"],
  ["Input", '<Input aria-label="Card name" />'],
  ["Textarea", '<Textarea aria-label="Deck list" />'],
  ["Combobox", '<Combobox items={["Sol Ring"]} />'],
  ["ComboboxInput", '<ComboboxInput aria-label="Card name" />'],
  ["ComboboxTrigger", "<ComboboxTrigger />"],
  ["Command", '<Command label="Cards" />'],
  ["CommandInput", "<CommandInput />"],
  ["InputGroupInput", '<InputGroupInput aria-label="Card name" />'],
  ["InputGroupButton", "<InputGroupButton>Clear</InputGroupButton>"],
  ["DialogTrigger", "<DialogTrigger>Advanced search</DialogTrigger>"],
  ["PopoverTrigger", "<PopoverTrigger>Search area</PopoverTrigger>"],
  ["Link", '<Link href="/help">Help</Link>'],
];
const labelInTooltip = withTooltip("Advanced search <Kbd>A</Kbd>");
const TOOLTIP = "design-gaps(tooltip-text-only)";

const inList = (list: string) =>
  [
    'import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox";',
    'import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";',
    'import { Empty, EmptyTitle } from "@/components/ui/empty";',
    'import { Item, ItemTitle } from "@/components/ui/item";',
    `export const Probe = () => ${list};`,
    "export const parts = [Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, Command, CommandEmpty, CommandInput, CommandItem, CommandList, Empty, EmptyTitle, Item, ItemTitle];",
    "",
  ].join("\n");
const inCombobox = (row: string) =>
  `<Combobox items={["Sol Ring"]}><ComboboxInput aria-label="Card name" /><ComboboxContent><ComboboxList>${row}</ComboboxList></ComboboxContent></Combobox>`;
const inCommand = (row: string) =>
  `<Command label="Cards"><CommandInput /><CommandList>${row}</CommandList></Command>`;
const otherListParts: [string, string][] = [
  [inList(inCombobox("<Item>Sol Ring</Item>")), "use ComboboxItem"],
  [inList(inCombobox("<Empty>No cards found</Empty>")), "use ComboboxEmpty"],
  [inList(inCommand("<Item>Sol Ring</Item>")), "use CommandItem"],
  [inList(inCommand("<Empty>No cards found</Empty>")), "use CommandEmpty"],
];
const ownListParts = [
  inList(
    inCombobox(
      '<ComboboxItem value="Sol Ring">Sol Ring</ComboboxItem><ComboboxEmpty>No cards found</ComboboxEmpty>',
    ),
  ),
  inList(
    inCommand("<CommandItem>Sol Ring</CommandItem><CommandEmpty>No cards found</CommandEmpty>"),
  ),
  inList(
    "<><Item><ItemTitle>Sol Ring</ItemTitle></Item><Empty><EmptyTitle>No shops</EmptyTitle></Empty></>",
  ),
];
const LIST_PARTS = "design-gaps(list-parts)";

const withOverlay =
  'import { DialogOverlay } from "@/components/ui/dialog";\nexport const Probe = () => <DialogOverlay />;\n';
const overlayFiles = ["src/app/probe.tsx", COMPOSITE, PRIMITIVE, PROTOTYPE];

const withAspectRatio = (ratio: string) =>
  `import { AspectRatio } from "@/components/ui/aspect-ratio";\nexport const Probe = () => <AspectRatio ratio={${ratio}} />;\n`;
const typedCardShapes = [
  withAspectRatio("488 / 680"),
  withAspectRatio("63 / 88"),
  "export const CARD_RATIO = 63 / 88;\n",
  "export const height = (width: number) => width * (680 / 488);\n",
  'export const shape = { aspectRatio: "488 / 680" };\n',
  'export const ratio = "63/88";\n',
  "export const ratio = `488/680`;\n",
];
const themeCardShapes = [
  'export const Probe = () => <div className="aspect-card" />;\n',
  withAspectRatio("16 / 9"),
  "export const half = 488 / 2;\n",
];
const CARD_SHAPE = "design-gaps(card-shape)";
const shapeFiles = ["src/app/probe.tsx", COMPOSITE, "src/lib/scryfall/card-shape.tsx"];

const ringFocus = [
  '<div tabIndex={0} className="focus-visible:ring-2" />',
  '<div tabIndex={0} className="focus-visible:ring-3" />',
  '<div tabIndex={0} className="focus:ring" />',
  '<div className="focus-within:ring-2" />',
  '<div className="group-focus-visible:ring-2" />',
  '<div tabIndex={0} className={cn("rounded-lg", "focus-visible:ring-ring")} />',
].map(onPage);
const outlineFocus = [
  '<div tabIndex={0} className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />',
  '<div className="ring-1 ring-border" />',
].map(onPage);
const FOCUS = "design-gaps(palette-focus-outline)";
const FOCUS_FILES = [PALETTE, PROTOTYPE, "src/app/page.tsx", "src/components/card.tsx"];

const animating = (body: string) =>
  `export function run(el: HTMLElement, m: { openMs: number }) {\n  ${body}\n}\n`;
const typedTimings: [string, string][] = [
  [animating("el.animate([{ opacity: 0 }, { opacity: 1 }], 200);"), "duration"],
  [animating('el.animate([{ opacity: 1 }], { duration: 200, fill: "forwards" });'), "duration"],
  [animating("el.animate([{ opacity: 1 }], { duration: m.openMs, delay: 80 });"), "delay"],
  [
    animating(
      'el.animate([{ opacity: 1 }], { duration: m.openMs, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });',
    ),
    "easing",
  ],
  [
    animating(
      'el.animate([{ opacity: 0, easing: "ease-out" }, { opacity: 1 }], { duration: m.openMs });',
    ),
    "easing",
  ],
  [
    animating(
      'const timing = { duration: 150, fill: "forwards" } as const;\n  el.animate([{ opacity: 1 }], timing);',
    ),
    "duration",
  ],
  [
    animating("const OPEN_MS = 250;\n  el.animate([{ opacity: 1 }], { duration: OPEN_MS });"),
    "duration",
  ],
];
const tokenTimings = [
  animating(
    'el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: m.openMs, fill: "forwards" });',
  ),
  animating("el.animate([{ opacity: 1 }], { duration: 0 });"),
  animating(
    'const timing: KeyframeAnimationOptions = { duration: m.openMs, fill: "forwards" };\n  el.animate([{ opacity: 1 }], timing);',
  ),
];
const MOTION = "design-gaps(palette-motion-tokens)";

const variantShadows = [
  '<div className="rounded-lg shadow-card hover:shadow-card-hover" />',
  '<div tabIndex={0} className="focus-visible:shadow-card" />',
  '<div className={cn("shadow-card", props.wide && "data-[selected=true]:shadow-selected-card")} />',
  '<div className={cn("hover:shadow-card-hover", props.wide && "forced-colors:outline")} />',
  '<div className={props.wide ? "hover:shadow-card-hover" : "forced-colors:outline"} />',
  '<div className={cn(props.wide && "hover:shadow-card-hover", props.tone && "forced-colors:outline")} />',
  '<div className="hover:shadow-card-hover forced-colors:outline-offset-2" />',
  '<div className="hover:shadow-card-hover forced-colors:outline-none" />',
  '<div className="hover:shadow-card-hover forced-colors:outline-hidden" />',
  '<div className="hover:shadow-card-hover forced-colors:outline-0" />',
  '<div className="hover:shadow-card-hover forced-colors:outline-ring" />',
  '<div className="hover:shadow-card-hover md:forced-colors:outline" />',
  '<div className="hover:shadow-card-hover focus-visible:forced-colors:outline-2" />',
].map(onPage);
const outlinedShadows = [
  '<div className="shadow-card hover:shadow-card-hover forced-colors:outline" />',
  '<div className={cn(props.wide && "hover:shadow-card-hover", "forced-colors:outline")} />',
  '<div className={cn(props.wide && "hover:shadow-card-hover", props.wide && "forced-colors:outline")} />',
  '<div className={props.wide ? "hover:shadow-card-hover forced-colors:outline" : "shadow-card"} />',
  '<div className="shadow-card" />',
  '<div className="hover:shadow-none" />',
  '<div className="hover:shadow-card-hover forced-colors:outline-2 forced-colors:outline-offset-2" />',
  '<div className="hover:shadow-card-hover forced-colors:outline-solid" />',
  '<div className="hover:shadow-card-hover hover:forced-colors:outline" />',
  '<div className="hover:shadow-card-hover forced-colors:hover:outline" />',
  '<div className="md:hover:shadow-card-hover md:forced-colors:outline" />',
].map(onPage);
const SHADOWS = "design-gaps(forced-colors-shadows)";

const WIDGET_ROLE_NAMES = [
  "listbox",
  "menu",
  "dialog",
  "tablist",
  "separator",
  "switch",
  "slider",
  "radiogroup",
  "toolbar",
  "tree",
];
const handRolledWidgets = [
  ...WIDGET_ROLE_NAMES.map((role) => `<div role="${role}" />`),
  '<ul role="listbox" aria-label="Cards" />',
  '<div role={"menu"} />',
].map(onPage);
const otherRoles = ['<div role="group" aria-label="Sort shops" />', '<p role="status" />'].map(
  onPage,
);
const WIDGETS = "design-gaps(no-hand-rolled-widgets)";

const docRuleCases = [
  ...[...controlsInTooltip.map(([, control]) => withTooltip(control)), labelInTooltip].flatMap(
    (code) => [
      { path: "src/app/probe.tsx", code },
      { path: COMPOSITE, code },
      { path: PRIMITIVE, code },
    ],
  ),
  ...[...otherListParts.map(([code]) => code), ...ownListParts].flatMap((code) => [
    { path: "src/app/probe.tsx", code },
    { path: COMPOSITE, code },
    { path: PRIMITIVE, code },
  ]),
  ...overlayFiles.map((path) => ({ path, code: withOverlay })),
  { path: "src/components/ui/dialog.tsx", code: withOverlay },
  ...[...typedCardShapes, ...themeCardShapes].flatMap((code) =>
    shapeFiles.map((path) => ({ path, code })),
  ),
  ...[...ringFocus, ...outlineFocus].flatMap((code) =>
    [...FOCUS_FILES, PRIMITIVE].map((path) => ({ path, code })),
  ),
  ...[...typedTimings.map(([code]) => code), ...tokenTimings].flatMap((code) => [
    { path: PALETTE, code },
    { path: PROTOTYPE, code },
  ]),
  ...[...variantShadows, ...outlinedShadows].flatMap((code) => [
    { path: "src/app/probe.tsx", code },
    { path: PROTOTYPE, code },
    { path: COMPOSITE, code },
  ]),
  ...[...handRolledWidgets, ...otherRoles].flatMap((code) => [
    { path: "src/app/probe.tsx", code },
    { path: PROTOTYPE, code },
  ]),
];

describe("a tooltip's contents", () => {
  it.each(controlsInTooltip)("refuses <%s> inside TooltipContent: %s", (name, control) => {
    const code = withTooltip(control);
    for (const path of ["src/app/probe.tsx", COMPOSITE]) {
      expect(reported(path, code, TOOLTIP)).toEqual([
        expect.stringMatching(new RegExp(`^<${name}> inside <TooltipContent>.+Use a Popover`)),
      ]);
    }
  });

  it("names styled controls that src/components/ui exports", () => {
    const exported = [button, combobox, command, dialog, input, inputGroup, popover, textarea];
    const styled = controlsInTooltip.filter(([name]) => /^[A-Z]/.test(name) && name !== "Link");
    for (const [name] of styled) {
      expect(
        exported.some((parts) => name in parts),
        name,
      ).toBe(true);
    }
  });

  it("allows a label and a key, and a Button outside the tooltip", () => {
    expect(designRules("src/app/probe.tsx", labelInTooltip)).toEqual([]);
    expect(designRules(COMPOSITE, labelInTooltip)).toEqual([]);
  });

  it("leaves the primitives' own files alone", () => {
    expect(reported(PRIMITIVE, withTooltip(controlsInTooltip[0]![1]), TOOLTIP)).toEqual([]);
  });
});

describe("a Combobox's and a Command's rows", () => {
  it.each(otherListParts)("refuses another list's part: %s", (code, instead) => {
    for (const path of ["src/app/probe.tsx", COMPOSITE]) {
      expect(designFindings(path, code)).toEqual([
        { rule: LIST_PARTS, text: expect.stringContaining(instead) },
      ]);
    }
  });

  it.each(ownListParts)(
    "allows the list's own parts, and Item or Empty outside one: %s",
    (code) => {
      expect(designRules("src/app/probe.tsx", code)).toEqual([]);
      expect(designRules(COMPOSITE, code)).toEqual([]);
    },
  );

  it("leaves the primitives' own files alone", () => {
    expect(reported(PRIMITIVE, otherListParts[0]![0], LIST_PARTS)).toEqual([]);
  });
});

describe("DialogOverlay", () => {
  it.each(overlayFiles)("refuses it in %s, and names DialogContent", (path) => {
    expect(designFindings(path, withOverlay)).toEqual([
      {
        rule: DEPRECATED[0],
        text: expect.stringContaining("Use DialogContent, which renders its own overlay"),
      },
    ]);
  });

  it("allows it in src/components/ui/dialog.tsx, which renders it inside DialogContent", () => {
    expect(designRules("src/components/ui/dialog.tsx", withOverlay)).toEqual([]);
  });
});

describe("the card's shape", () => {
  it.each(typedCardShapes)("refuses a card ratio typed in: %s", (code) => {
    for (const path of shapeFiles) {
      expect(designFindings(path, code)).toEqual([
        { rule: CARD_SHAPE, text: expect.stringContaining("the aspect-card class") },
      ]);
    }
  });

  it.each(themeCardShapes)("allows aspect-card and other ratios: %s", (code) => {
    for (const path of shapeFiles) expect(designRules(path, code)).toEqual([]);
  });
});

describe("keyboard focus", () => {
  it.each(ringFocus)("refuses a focus ring on a page or composite component: %s", (code) => {
    for (const path of FOCUS_FILES) {
      expect(designFindings(path, code)).toEqual([
        { rule: FOCUS, text: expect.stringContaining("focus-visible:outline-2") },
      ]);
    }
  });

  it.each(outlineFocus)("allows the focus outline, and a ring that isn't focus: %s", (code) => {
    for (const path of FOCUS_FILES) expect(designRules(path, code)).toEqual([]);
  });

  it.each(ringFocus)("leaves a primitive's focus ring alone: %s", (code) => {
    expect(designRules(PRIMITIVE, code)).not.toContain(FOCUS);
  });
});

describe("search palette motion", () => {
  it.each(typedTimings)("refuses a typed-in timing in animate(): %s", (code, timing) => {
    expect(designFindings(PALETTE, code)).toEqual([
      { rule: MOTION, text: expect.stringContaining(`animate() types in its ${timing}`) },
    ]);
  });

  it.each(tokenTimings)("allows timing read from the tokens, and 0: %s", (code) => {
    expect(designRules(PALETTE, code)).toEqual([]);
  });

  it("leaves it to the other prototypes", () => {
    expect(designRules(PROTOTYPE, typedTimings[1]![0])).toEqual([]);
  });
});

describe("a shadow behind a variant", () => {
  it.each(variantShadows)("refuses it without a forced-colours outline in src/app: %s", (code) => {
    for (const path of ["src/app/probe.tsx", PROTOTYPE]) {
      expect(designFindings(path, code)).toEqual([
        { rule: SHADOWS, text: expect.stringContaining("Add forced-colors:outline") },
      ]);
    }
  });

  it.each(outlinedShadows)("allows it with one, and a shadow globals.css outlines: %s", (code) => {
    expect(designRules("src/app/probe.tsx", code)).toEqual([]);
    expect(designRules(PROTOTYPE, code)).toEqual([]);
  });

  it("leaves src/components to its own rules", () => {
    expect(reported(COMPOSITE, variantShadows[0]!, SHADOWS)).toEqual([]);
  });
});

describe("a widget built by hand", () => {
  it.each(handRolledWidgets)("refuses it on a page: %s", (code) => {
    expect(designFindings("src/app/probe.tsx", code)).toEqual([
      { rule: WIDGETS, text: expect.stringContaining("Use one from src/components/ui/") },
    ]);
  });

  it.each(otherRoles)("allows a role no primitive takes: %s", (code) => {
    expect(designRules("src/app/probe.tsx", code)).toEqual([]);
  });

  it("leaves the prototypes to build theirs", () => {
    expect(reported(PROTOTYPE, handRolledWidgets[0]!, WIDGETS)).toEqual([]);
  });
});

const GAP_FILES = ["src/app/probe.tsx", COMPOSITE, PROTOTYPE];

const withTextField = (field: string) =>
  [
    'import { Input } from "@/components/ui/input";',
    'import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";',
    `export const Probe = (props: { kind: "text" | "search" }) => <>{props.kind}${field}</>;`,
    "export const parts = [Input, InputGroup, InputGroupAddon, InputGroupInput];",
    "",
  ].join("\n");
const inGroup = (field: string) =>
  `<InputGroup>${field}<InputGroupAddon>mi</InputGroupAddon></InputGroup>`;
const otherControls: [string, string, string][] = [
  ["Input", "checkbox", withTextField('<Input type="checkbox" aria-label="Foil only" />')],
  ["Input", "radio", withTextField('<Input type={"radio"} aria-label="Near Mint" />')],
  ["Input", "submit", withTextField('<Input type="submit" value="Search" />')],
  [
    "Input",
    "hidden",
    withTextField('<Input type="hidden" name="shop" value="board-wipe-owasso" />'),
  ],
  [
    "InputGroupInput",
    "range",
    withTextField(inGroup('<InputGroupInput type="range" aria-label="Distance" />')),
  ],
  [
    "InputGroupInput",
    "color",
    withTextField(inGroup('<InputGroupInput type="color" aria-label="Colour" />')),
  ],
];
const textFields = [
  '<Input aria-label="Card name" />',
  '<Input type="search" aria-label="Card name" />',
  '<Input type="number" aria-label="Copies" />',
  '<Input type={props.kind} aria-label="Card name" />',
  inGroup('<InputGroupInput type="email" aria-label="Email" />'),
].map(withTextField);
const TEXT_ONLY = "design-gaps(input-text-only)";

const withPicture = (picture: string, before = "") =>
  [
    'import { cn } from "@/lib/cn";',
    before,
    `export const Probe = (props: { card: { imageUris: { display: string } }; image: string; wide: boolean }) => <>${picture}</>;`,
    "",
  ].join("\n");
const alteredPictures: [string, string][] = [
  [
    "rounded-lg",
    withPicture(
      '<img src={props.image} alt="" className="aspect-card rounded-lg object-contain" />',
    ),
  ],
  [
    "object-cover",
    withPicture(
      '<img src={props.card.imageUris.display} alt="" className="size-full object-cover" />',
    ),
  ],
  [
    "blur-sm",
    withPicture(
      '<img src="https://cards.scryfall.io/display/front/a/b.webp" alt="" className="blur-sm" />',
    ),
  ],
  [
    "rounded-xl",
    withPicture(
      '<div data-takeover="card-picture"><span><img src={props.image} alt="" className={cn("size-full object-contain", props.wide && "rounded-xl")} /></span></div>',
    ),
  ],
  [
    "object-cover",
    withPicture(
      '<img src={props.image} alt="" className={props.wide ? "aspect-card object-contain" : "aspect-card object-cover"} />',
    ),
  ],
  [
    "hover:rounded-t-lg",
    withPicture('<img src={props.image} alt="" className="aspect-card hover:rounded-t-lg" />'),
  ],
  [
    "blur",
    withPicture(
      '<img src={props.image} alt="" className={BLURRED} />',
      'const BLURRED = "aspect-card blur";',
    ),
  ],
  [
    "rounded-lg",
    withPicture('<img src={props.image} alt="" data-proto="card-art" className="rounded-lg" />'),
  ],
  [
    "blur-sm",
    withPicture('<img src={props.image} alt="" data-proto="card-art" className="blur-sm" />'),
  ],
  [
    "object-cover",
    withPicture(
      '<div data-pv="card-frame"><img src={props.image} alt="" className="object-cover" /></div>',
    ),
  ],
  [
    "rounded-md",
    withPicture(
      '<div data-pv="visual-tile-art"><img src={props.image} alt="" className="rounded-md" /></div>',
    ),
  ],
];
const unalteredPictures = [
  '<img src={props.image} alt="" className="aspect-card rounded-none object-contain" />',
  '<img src={props.image} alt="" data-proto="card-art" />',
  '<div data-takeover="card-picture"><img src={props.image} alt="" className="absolute inset-0 size-full object-contain" /></div>',
  '<div data-pv="card-frame"><img src={props.image} alt="" className="size-full object-contain" /></div>',
  '<img src={props.card.imageUris.display} alt="" className="size-full object-contain blur-none" />',
  '<img src={props.image} alt="" className="size-8 rounded-full object-cover" />',
].map((picture) => withPicture(picture));
const CARD_PICTURE = "design-gaps(unaltered-card-image)";

const moving = (classes: string, before = "") =>
  `import { cn } from "@/lib/cn";\n${before}\nexport const Probe = ({ wide }: { wide: boolean }) => <span className={${classes}} />;\n`;
const unguardedMotion: [string, string][] = [
  ["animate-pulse", moving('"h-4 w-24 animate-pulse"')],
  ["animate-spin", moving('"size-4 animate-spin"')],
  ["animate-bounce", moving('"animate-bounce"')],
  ["animate-ping", moving('"size-2 animate-ping"')],
  ["animate-spin", moving('cn("size-4", wide && "animate-spin")')],
  ["animate-pulse", moving('cn("animate-pulse", wide && "motion-reduce:animate-none")')],
  ["animate-pulse", moving('"animate-pulse md:motion-reduce:animate-none"')],
  ["md:animate-spin", moving('"md:animate-spin motion-reduce:animate-none"')],
  ["hover:animate-bounce", moving('"hover:animate-bounce motion-reduce:animate-none"')],
  ["animate-pulse", moving("PULSE", 'const PULSE = "h-4 w-24 animate-pulse";')],
  ["animate-spin", moving('"size-4"', 'export const spinning = cn("size-4", "animate-spin");')],
];
const guardedMotion = [
  '"h-4 w-24 motion-safe:animate-pulse"',
  '"md:motion-safe:animate-spin"',
  '"animate-spin motion-reduce:animate-none"',
  '"md:animate-spin md:motion-reduce:animate-none"',
  'cn(wide && "animate-spin", "motion-reduce:animate-none")',
  'cn(wide && "animate-spin", wide && "motion-reduce:animate-none")',
  '"animate-in fade-in"',
].map((classes) => moving(classes));
const unguardedImportantMotion: [string, string][] = [
  ["animate-spin!", moving('"animate-spin! motion-reduce:animate-none"')],
  ["!animate-pulse", moving('"!animate-pulse motion-reduce:animate-none"')],
  ["md:animate-spin!", moving('"md:animate-spin! md:motion-reduce:animate-none"')],
];
const guardedImportantMotion = [
  '"animate-spin! motion-reduce:animate-none!"',
  '"!animate-pulse motion-reduce:!animate-none"',
  '"motion-safe:animate-spin!"',
  '"animate-spin motion-reduce:animate-none!"',
].map((classes) => moving(classes));
const REDUCED_MOTION = "design-gaps(reduced-motion-animation)";

const onSurface = (tree: string) =>
  `import { cn } from "@/lib/cn";\nexport const Probe = ({ wide }: { wide: boolean }) => ${tree};\n`;
const CARD_ON_MUTED = "raised cards sit on bg-surface-sunken, never bg-muted";
const MUTED_IN_CARD = "bg-muted inside a raised bg-card turns lighter";
const mutedUnderCards: [string, string][] = [
  [
    CARD_ON_MUTED,
    onSurface(
      '<div className="bg-muted p-4"><article className="rounded-xl bg-card p-4 shadow-card" /></div>',
    ),
  ],
  [
    CARD_ON_MUTED,
    onSurface(
      '<section className="bg-muted"><div className="p-4"><article className="bg-card shadow-card" /></div></section>',
    ),
  ],
  [
    CARD_ON_MUTED,
    onSurface(
      '<div className={cn("bg-muted", wide && "p-4")}><article className={cn("bg-card", "shadow-card")} /></div>',
    ),
  ],
  [
    CARD_ON_MUTED,
    onSurface(
      '<div className="bg-muted"><article className="bg-card shadow-card"><div className="bg-card" /></article></div>',
    ),
  ],
  [
    CARD_ON_MUTED,
    onSurface(
      '<div className="bg-muted"><div className="bg-overlay-scrim"><article className="bg-card shadow-card" /></div></div>',
    ),
  ],
  [
    MUTED_IN_CARD,
    onSurface(
      '<article className="bg-card shadow-card"><div className="bg-muted p-2" /></article>',
    ),
  ],
  [
    MUTED_IN_CARD,
    onSurface(
      '<article className="bg-card shadow-card"><p>Sol Ring</p><div className={cn("bg-muted", wide && "p-2")} /></article>',
    ),
  ],
];
const sunkenUnderCards = [
  '<div className="bg-surface-sunken p-4"><article className="bg-card shadow-card" /></div>',
  '<div className="bg-muted"><div className="bg-surface-sunken p-4"><article className="bg-card shadow-card" /></div></div>',
  '<article className="bg-card shadow-card"><div className="bg-background p-4"><div className="bg-muted p-2" /></div></article>',
  '<div className={wide ? "bg-muted" : "bg-surface-sunken"}><article className="bg-card shadow-card" /></div>',
  '<div className="hover:bg-muted"><article className="bg-card shadow-card" /></div>',
  '<article className="bg-card shadow-card"><div className={cn(wide && "bg-muted")} /></article>',
  '<><div className="bg-muted p-4" /><article className="bg-card shadow-card" /></>',
  '<article className="bg-card shadow-card"><div className="bg-card shadow-card" /></article>',
].map(onSurface);
const SURFACES = "design-gaps(no-card-on-muted)";

const gapCases = [
  ...otherControls.map(([, , code]) => code),
  ...textFields,
  ...alteredPictures.map(([, code]) => code),
  ...unalteredPictures,
  ...unguardedMotion.map(([, code]) => code),
  ...guardedMotion,
  ...unguardedImportantMotion.map(([, code]) => code),
  ...guardedImportantMotion,
  ...mutedUnderCards.map(([, code]) => code),
  ...sunkenUnderCards,
].flatMap((code) => [...GAP_FILES, PRIMITIVE].map((path) => ({ path, code })));

describe("a text field's type", () => {
  it.each(otherControls)("refuses <%s type=%s>: %s", (field, type, code) => {
    for (const path of GAP_FILES) {
      expect(designFindings(path, code)).toEqual([
        {
          rule: TEXT_ONLY,
          text: expect.stringMatching(
            new RegExp(`^<${field} type="${type}">.+src/components/INDEX\\.md.+npx shadcn add`),
          ),
        },
      ]);
    }
  });

  it.each(textFields)("allows a text type, and one the file can't show: %s", (code) => {
    for (const path of GAP_FILES) expect(designRules(path, code)).toEqual([]);
  });

  it("leaves the primitives' own files alone", () => {
    expect(reported(PRIMITIVE, otherControls[0]![2], TEXT_ONLY)).toEqual([]);
  });
});

describe("a card picture", () => {
  it.each(alteredPictures)("refuses %s on it: %s", (token, code) => {
    for (const path of GAP_FILES) {
      expect(designFindings(path, code)).toEqual([
        {
          rule: CARD_PICTURE,
          text: expect.stringMatching(
            new RegExp(`^${token} on a card picture: .+DESIGN\\.md, docs/agents/data-sources\\.md`),
          ),
        },
      ]);
    }
  });

  it.each(unalteredPictures)("allows it whole, and another picture rounded: %s", (code) => {
    for (const path of GAP_FILES) expect(designRules(path, code)).toEqual([]);
  });

  it("leaves the primitives' own files alone", () => {
    expect(reported(PRIMITIVE, alteredPictures[0]![1], CARD_PICTURE)).toEqual([]);
  });
});

describe("a pulse, spin or bounce under reduced motion", () => {
  it.each(unguardedMotion)("refuses %s without a stop: %s", (token, code) => {
    for (const path of GAP_FILES) {
      expect(designFindings(path, code)).toEqual([
        {
          rule: REDUCED_MOTION,
          text: expect.stringContaining(
            `${token} keeps moving when the player asks for reduced motion`,
          ),
        },
      ]);
    }
  });

  it.each(guardedMotion)("allows motion-safe, or a stop with its variants: %s", (code) => {
    for (const path of GAP_FILES) expect(designRules(path, code)).toEqual([]);
  });

  it.each(unguardedImportantMotion)(
    "refuses an important %s stopped only by a normal animate-none: %s",
    (token, code) => {
      for (const path of GAP_FILES) {
        expect(reported(path, code, REDUCED_MOTION)).toEqual([
          expect.stringContaining(`${token} keeps moving when the player asks for reduced motion`),
        ]);
      }
    },
  );

  it.each(guardedImportantMotion)(
    "allows an important animation stopped by an important animate-none or motion-safe: %s",
    (code) => {
      for (const path of GAP_FILES) expect(reported(path, code, REDUCED_MOTION)).toEqual([]);
    },
  );

  it("leaves the primitives' own files alone", () => {
    expect(reported(PRIMITIVE, unguardedMotion[0]![1], REDUCED_MOTION)).toEqual([]);
  });
});

describe("bg-card and bg-muted, one inside the other", () => {
  it.each(mutedUnderCards)("refuses it, saying %s: %s", (message, code) => {
    for (const path of GAP_FILES) {
      expect(designFindings(path, code)).toEqual([
        { rule: SURFACES, text: expect.stringContaining(message) },
      ]);
    }
  });

  it.each(sunkenUnderCards)(
    "allows a card on bg-surface-sunken, or bg-muted at times: %s",
    (code) => {
      for (const path of GAP_FILES) expect(designRules(path, code)).toEqual([]);
    },
  );

  it("leaves the primitives' own files alone", () => {
    expect(reported(PRIMITIVE, mutedUnderCards[0]![1], SURFACES)).toEqual([]);
  });
});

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
  "export const pick = (options: { fetch?: typeof fetch }) => options.fetch ?? fetch;",
  'export const get = () => globalThis.fetch("https://mtgjson.com/api/v5/Meta.json");',
];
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
  'const root = typeof window === "undefined" ? global : window;\nexport const get = () => root.fetch("https://api.example.invalid/sets");',
  'const g = window ?? globalThis;\nexport const get = () => g.fetch("https://api.example.invalid/sets");',
  'export const get = () => (self || window).fetch("https://api.example.invalid/sets");',
  'export const get = (a: boolean, b: boolean) => (a ? window : b ? self : globalThis.window).fetch("x");',
  "export const { fetch } = typeof window === 'undefined' ? global : (window as Window);",
];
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
  "const holder = globalThis as { gate?: number };\nexport const gate = () => holder.gate;",
  "const g = globalThis;\nexport const call = (g: { fetch: () => void }) => g.fetch();\nexport const all = g;",
  "export const copy = (text: string) => navigator.clipboard.writeText(text);",
  "const n = window.navigator;\nexport const agent = () => n.userAgent;",
  "export const send = (navigator: { sendBeacon: (url: string) => boolean }) => navigator.sendBeacon('x');",
  'const { client = window } = { client: { fetch: () => Promise.resolve("cached") } };\nexport const load = () => client.fetch();',
  'const globals = globalThis as Record<string, unknown>;\nexport const on = () => globals["navigator.sendBeacon"];',
  "const { window: w = w } = window;\nexport const name = () => w.name;",
  "const { window: { window: w } = w } = window;\nexport const name = () => w.name;",
  'const cached = { fetch: () => Promise.resolve("cached") };\nconst g = typeof window === "undefined" ? cached : window;\nexport const load = () => g.fetch();',
  "export const load = (cached?: { fetch: () => void }) => (cached ?? window).fetch();",
  "export const load = (cached: { fetch: () => void }) => (window || cached).fetch();",
  "export const load = (a: { fetch: () => void }, b: { fetch: () => void }) => (window ? a : b).fetch();",
  'const n = self.window ? navigator : globalThis;\nexport const beacon = () => n.sendBeacon("x");',
];
const localFetch = 'export const get = () => fetch("http://127.0.0.1:3000/");';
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
const serverModules = [
  { path: "src/app/decks/actions.ts", directive: '"use server";\n' },
  { path: "src/app/decks/read-deck.ts", directive: "" },
  { path: "src/components/shop-stock.tsx", directive: "" },
];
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
  'import * as moxfield from "./moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "./moxfield.ts";\nexport const transport = moxfield;',
  'export const load = () => import("@/lib/http-client/moxfield");',
  'export const load = () => import("@/lib/http-client/moxfield.js");',
  'export const load = () => import("./moxfield");',
  'import * as moxfield from "@/lib/http-client/./moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "././moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "../http-client/./moxfield";\nexport const transport = moxfield;',
];
const transportTypes =
  'import type { MoxfieldAnswer } from "@/lib/http-client/moxfield";\nexport type Answer = MoxfieldAnswer;';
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

const PICTURES = expect.stringContaining(
  "Show a card picture from Scryfall's WebP links, thumb, grid or display",
);
const PUBLIC_ENV = expect.stringContaining(
  "is written into the JavaScript every browser downloads, as is every NEXT_PUBLIC_ variable",
);
const UI_SDK = expect.stringContaining(
  "Import a ui-sdk component from its own React entry, @ui-sdk/react/<name>",
);
const PIPE = expect.stringContaining("Join streams with pipeline (node:stream/promises)");
const PIPE_WAY_OUT = "// oxlint-disable-next-line local/no-bare-pipe -- ";

const inSql = (text: string) =>
  `export const q = (sql: (s: TemplateStringsArray) => unknown) => sql\`${text}\`;`;
const oldPictures = [
  inSql("SELECT data->'image_uris'->>'normal' FROM card_printing"),
  inSql("SELECT data->'card_faces'->0->image_uris->'large' FROM card_printing"),
  "export const q = \"SELECT data #>> '{image_uris,art_crop}' FROM card_printing\";",
  "export const q = \"SELECT jsonb_path_query(data, '$.image_uris.png') FROM card_printing\";",
  "export const picture = (card: { image_uris: Record<string, string> }) => card.image_uris.normal;",
  "export const picture = (card: { image_uris?: Record<string, string> }) => card.image_uris?.border_crop;",
  'export const picture = (imageUris: Record<string, string>) => imageUris["small"];',
  "export const picture = (card: { imageUris: Record<string, string> }) => {\n  const { large } = card.imageUris;\n  return large;\n};",
];
const webpPictures = [
  inSql("SELECT data->'image_uris'->>'grid', data->'image_uris'->>'thumb' FROM card_printing"),
  "export const q = \"SELECT data #>> '{image_uris,display}' FROM card_printing\";",
  "export const picture = (card: { image_uris: { grid: string } }) => card.image_uris.grid;",
  "export const size = (sizes: { normal: number; large: number }) => sizes.normal + sizes.large;",
  "export const layout = \"WHERE layout = 'normal'\";",
];
const pictureFiles = ["src/lib/scryfall/pictures.ts", "src/app/cards/read-picture.ts"];

const publicCredentials = [
  "export const key = process.env.NEXT_PUBLIC_MAPS_API_KEY;",
  'export const secret = process.env["NEXT_PUBLIC_SESSION_SECRET"];',
  "export const { NEXT_PUBLIC_GITHUB_TOKEN } = process.env;",
  "export const address = process.env.NEXT_PUBLIC_DATABASE_URL;",
  "export const password = process.env.NEXT_PUBLIC_ADMIN_PASSWORD;",
];
const publicSettings = [
  "export const site = process.env.NEXT_PUBLIC_SITE_URL;",
  "export const key = process.env.SCRYFALL_API_KEY;",
];
const envFiles = ["src/lib/maps.ts", "src/app/decks/deck-form.tsx"];

// #787: a download joined to its file with .pipe() crashed the run when the source failed.
const pipedStreams = [
  'import { createReadStream, createWriteStream } from "node:fs";\nexport const copy = (from: string, to: string) => createReadStream(from).pipe(createWriteStream(to));',
  'import type { Readable, Writable } from "node:stream";\nexport const save = (body: Readable | undefined, file: Writable) => body?.pipe(file);',
  'import type { Writable } from "node:stream";\nexport const save = (body: unknown, file: Writable) => (body as NodeJS.ReadableStream)["pipe"](file);',
];
const pipedTwice =
  'import { createGunzip } from "node:zlib";\nimport type { Readable, Writable } from "node:stream";\nexport const unzip = (from: Readable, to: Writable) => from.pipe(createGunzip()).pipe(to);';
const streamNamedZ =
  'import { createReadStream, createWriteStream } from "node:fs";\nexport function copy(from: string, to: string) {\n  const z = createReadStream(from);\n  return z.pipe(createWriteStream(to));\n}';
// The rule reads one file, so another module's export is refused even when it is a schema.
const untracedPipe =
  'import { printingShape } from "./shapes";\nexport const strict = printingShape.pipe(printingShape);';
const markedPipe = untracedPipe.replace("export", `${PIPE_WAY_OUT}a zod schema\nexport`);
const pipelines = [
  'import { pipeline } from "node:stream/promises";\nimport { createGunzip } from "node:zlib";\nimport type { Readable, Writable } from "node:stream";\nexport const unzip = (from: Readable, to: Writable) => pipeline(from, createGunzip(), to);',
  'import { z } from "zod";\nexport const count = z.string().trim().pipe(z.coerce.number());',
  'import { z } from "zod";\nconst text = z.string();\nconst trimmed = text.trim();\nexport const count = trimmed.pipe(z.coerce.number());',
  'import { z as zod } from "zod";\nexport const count = zod.string().pipe(zod.coerce.number());',
  'import * as z from "zod";\nexport const count = z.string().pipe(z.coerce.number());',
];
const pipeFiles = ["src/lib/mtgjson/files.ts", "src/tools/scryfall-get.ts"];
const testServer = {
  path: "test/moxfield-server.ts",
  code: 'import type { Socket } from "node:net";\nexport function join(client: Socket, upstream: Socket) {\n  client.pipe(upstream);\n  upstream.pipe(client);\n}',
};

const otherUiSdkEntries = [
  'import { Combobox } from "@ui-sdk/react";\nexport { Combobox };',
  'export { Tree } from "@ui-sdk/react";',
  'import { createListbox } from "@ui-sdk/core/internal/listbox";\nexport { createListbox };',
  'import { Select } from "@ui-sdk/vue/select";\nexport { Select };',
  'import { Select } from "@ui-sdk/svelte";\nexport { Select };',
  'import { Slider } from "@ui-sdk/solid/slider";\nexport { Slider };',
  'import "@ui-sdk/web";',
];
const reactEntries = [
  'import { Combobox } from "@ui-sdk/react/combobox";\nexport { Combobox };',
  'import { createListbox } from "@ui-sdk/core";\nexport { createListbox };',
];
const uiSdkFiles = [
  "src/app/probe.tsx",
  COMPOSITE,
  "src/imports/stock.ts",
  "src/lib/http-client/moxfield.ts",
  "src/lib/http-client/scryfall-transport.ts",
  "src/lib/moxfield/deck.ts",
];

const srcBoundaryCases = [
  ...[...oldPictures, ...webpPictures].flatMap((code) =>
    pictureFiles.map((path) => ({ path, code })),
  ),
  ...[...publicCredentials, ...publicSettings].flatMap((code) =>
    envFiles.map((path) => ({ path, code })),
  ),
  ...[...otherUiSdkEntries, ...reactEntries].flatMap((code) =>
    uiSdkFiles.map((path) => ({ path, code })),
  ),
  ...[...pipedStreams, pipedTwice, streamNamedZ, untracedPipe, markedPipe, ...pipelines].flatMap(
    (code) => pipeFiles.map((path) => ({ path, code })),
  ),
  testServer,
];

describe("Scryfall's picture links", () => {
  it.each(oldPictures)("refuses a link its January 2027 image change takes away: %s", (code) => {
    for (const path of pictureFiles) expect(errors(path, code), path).toEqual([PICTURES]);
  });

  it.each(webpPictures)("allows thumb, grid and display, and the words elsewhere: %s", (code) => {
    for (const path of pictureFiles) expect(errors(path, code), path).toEqual([]);
  });
});

describe("a credential in a NEXT_PUBLIC_ variable", () => {
  it.each(publicCredentials)("refuses it: %s", (code) => {
    for (const path of envFiles) expect(errors(path, code), path).toEqual([PUBLIC_ENV]);
  });

  it.each(publicSettings)("allows a public setting, and a server-only key: %s", (code) => {
    for (const path of envFiles) expect(errors(path, code), path).toEqual([]);
  });
});

describe("a stream joined with .pipe()", () => {
  it.each(pipedStreams)("refuses it in the site's code: %s", (code) => {
    for (const path of pipeFiles) expect(errors(path, code), path).toEqual([PIPE]);
  });

  it("refuses each .pipe() in a chain", () => {
    for (const path of pipeFiles) expect(errors(path, pipedTwice), path).toEqual([PIPE, PIPE]);
  });

  it("refuses a stream named z", () => {
    for (const path of pipeFiles) expect(errors(path, streamNamedZ), path).toEqual([PIPE]);
  });

  it.each(pipelines)("allows pipeline, and zod's .pipe() under any name or const: %s", (code) => {
    for (const path of pipeFiles) expect(errors(path, code), path).toEqual([]);
  });

  it("names the comment that keeps a .pipe() it can't trace to zod, and that comment works", () => {
    for (const path of pipeFiles) {
      expect(errors(path, untracedPipe), path).toEqual([expect.stringContaining(PIPE_WAY_OUT)]);
      expect(errors(path, markedPipe), path).toEqual([]);
    }
  });

  it("leaves a test's stand-in server alone", () => {
    expect(errors(testServer.path, testServer.code)).toEqual([]);
  });
});

describe("ui-sdk's entries", () => {
  it.each(otherUiSdkEntries)("refuses anything but a React component's entry: %s", (code) => {
    for (const path of uiSdkFiles) expect(errors(path, code), path).toEqual([UI_SDK]);
  });

  it.each(reactEntries)("allows a React component's entry and the core: %s", (code) => {
    for (const path of uiSdkFiles) expect(errors(path, code), path).toEqual([]);
  });
});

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

const failureModeCases = [
  {
    path: "src/components/probe.tsx",
    code: 'export const Card = () => <article className="rounded-xl border border-border bg-card p-4" />;\n',
  },
  {
    path: "src/components/probe.tsx",
    code: 'export const Card = () => <article className="rounded-xl bg-card p-4 shadow-card" />;\n',
  },
  {
    path: "src/components/probe.tsx",
    code: 'export const Track = () => <div className="h-2 w-full rounded-full border border-border bg-card" />;\n',
  },
  {
    path: "src/components/probe.tsx",
    code: 'export const Dashed = () => <article className="rounded-xl border border-dashed border-border bg-card p-4" />;\n',
  },
  {
    path: "src/components/probe.tsx",
    code: 'import { cn } from "@/lib/cn";\nexport const Conditional = ({ on }: { on: boolean }) => <article className={cn("rounded-xl bg-card p-4", on && "border")} />;\n',
  },
  {
    path: "src/components/probe.tsx",
    code: 'export const List = () => <ul className="max-h-72 overflow-y-auto" />;\n',
  },
  {
    path: "src/components/probe.tsx",
    code: 'export const ResponsiveList = () => <ul className="max-h-72 md:overflow-y-auto" />;\n',
  },
  {
    path: "src/components/probe.tsx",
    code: 'export const List = () => <ul className="max-h-72 overflow-y-auto overscroll-contain" />;\n',
  },
  {
    path: "src/components/probe.tsx",
    code: 'export const TableWrap = () => <div className="overflow-x-auto" />;\n',
  },
  {
    path: "src/components/probe.tsx",
    code: "export function Items({ items }: { items: string[] }) { return <ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>; }\n",
  },
  {
    path: "src/components/probe.tsx",
    code: "export function Items({ items }: { items: string[] }) { return <ul>{items.map((x) => <li key={x}>{x}</li>)}</ul>; }\n",
  },
  {
    path: "src/db/probe-endpoint.ts",
    code: 'export const bad = () => Response.json({ error: "bad" }, { status: 400 });\n',
  },
  {
    path: "src/db/probe-endpoint.ts",
    code: "export const badNoInit = () => Response.json({ ok: true });\n",
  },
  {
    path: "src/app/api/probe/route.ts",
    code: 'export const badHeader = () => new Response("nope", { status: 400, headers: { "Content-Type": "text/plain" } });\n',
  },
  {
    path: "src/db/probe-endpoint.ts",
    code: 'export const good = () => Response.json({ error: "bad" }, { status: 400, headers: { "Cache-Control": "no-store" } });\n',
  },
  {
    path: "src/db/helper.ts",
    code: "export const helper = () => Response.json({ ok: true });\n",
  },
];

const OVERSCROLL = "design-gaps(overflow-needs-overscroll-contain)";
const scrollingList = (classes: string) =>
  `import { cn } from "@/lib/cn";\nexport const List = ({ wide, tall }: { wide: boolean; tall: boolean }) => <ul className={${classes}} data-tall={tall} />;\n`;
const overscrollUnderOtherConditions = [
  'wide ? "max-h-72 overflow-y-auto" : "overscroll-contain"',
  'cn("max-h-72 overflow-y-auto", wide && "overscroll-contain")',
  'cn(tall && "max-h-72 overflow-y-auto", wide && "overscroll-contain")',
  'cn({ "overflow-y-auto": tall, "overscroll-contain": wide })',
  '"max-h-72 overflow-y-auto md:overscroll-contain"',
  '"max-h-72 md:overflow-y-auto lg:overscroll-contain"',
  'cn("max-h-72 overflow-y-auto", wide && "md:overscroll-contain")',
].map(scrollingList);
const overscrollUnderTheScrollsConditions = [
  'cn(wide && "max-h-72 overflow-y-auto", "overscroll-contain")',
  'cn(wide && "max-h-72 overflow-y-auto", wide && "overscroll-contain")',
  'wide ? "max-h-72 overflow-y-auto overscroll-contain" : "overflow-hidden"',
  'cn({ "overflow-y-auto": wide, "overscroll-contain": wide })',
  '"max-h-72 md:overflow-y-auto overscroll-contain"',
  '"max-h-72 md:overflow-y-auto md:overscroll-contain"',
  'cn(wide && "max-h-72 md:overflow-y-auto", "md:overscroll-contain")',
].map(scrollingList);

const CACHE_CONTROL = "local(api-response-cache-control)";
const ENDPOINT = "src/db/probe-endpoint.ts";
const constantsWithoutCacheControl = [
  "const headers = {};\nexport const bad = () => Response.json({ ok: true }, { headers });\n",
  'const init = { status: 400 };\nexport const bad = () => Response.json({ error: "bad" }, init);\n',
  'const init = { headers: { "Content-Type": "text/plain" } };\nexport const bad = () => new Response("nope", init);\n',
  'const headers = new Headers({ "Content-Type": "text/plain" });\nexport const bad = () => new Response("nope", { headers });\n',
  'export const bad = () => new Response("nope", { headers: new Headers() });\n',
  'const JSON_TYPE = { "Content-Type": "application/json" };\nexport const bad = () => Response.json({ ok: true }, { headers: { ...JSON_TYPE } });\n',
  'const base = { status: 400 };\nexport const bad = () => Response.json({ error: "bad" }, { ...base });\n',
];
const constantsWithCacheControl = [
  'const headers = { "Cache-Control": "no-store" };\nexport const good = () => Response.json({ ok: true }, { headers });\n',
  'const init = { status: 400, headers: { "cache-control": "no-store" } };\nexport const good = () => Response.json({ error: "bad" }, init);\n',
  'const NO_STORE = { "Cache-Control": "no-store" };\nexport const good = () => Response.json({ ok: true }, { headers: { ...NO_STORE, "Content-Type": "application/json" } });\n',
  'const headers = new Headers({ "Cache-Control": "no-store" });\nexport const good = () => new Response("ok", { headers });\n',
  'const headers = new Headers();\nheaders.set("Cache-Control", "no-store");\nexport const good = () => new Response("ok", { headers });\n',
  "export const good = (init: ResponseInit) => Response.json({ ok: true }, init);\n",
];

describe("ablation failure-mode lint rules", () => {
  it("refuses solid border on padded bg-card without shadow-card, while allowing tracks, dashed cards, and conditional borders", () => {
    expect(findings(failureModeCases[0]!)).toContainEqual({
      rule: "design-gaps(card-uses-shadow-not-border)",
      text: expect.stringContaining("shadow-card"),
    });
    expect(findings(failureModeCases[1]!)).toEqual([]);
    expect(findings(failureModeCases[2]!)).toEqual([]);
    expect(findings(failureModeCases[3]!)).toEqual([]);
    expect(findings(failureModeCases[4]!)).toEqual([]);
  });

  it("refuses vertical scrollable containers (including responsive variants) without overscroll-contain, while allowing overflow-x-auto", () => {
    expect(findings(failureModeCases[5]!)).toContainEqual({
      rule: "design-gaps(overflow-needs-overscroll-contain)",
      text: expect.stringContaining("overscroll-contain"),
    });
    expect(findings(failureModeCases[6]!)).toContainEqual({
      rule: "design-gaps(overflow-needs-overscroll-contain)",
      text: expect.stringContaining("overscroll-contain"),
    });
    expect(findings(failureModeCases[7]!)).toEqual([]);
    expect(findings(failureModeCases[8]!)).toEqual([]);
  });

  it.each(overscrollUnderOtherConditions)(
    "refuses overscroll-contain that a scroll can apply without: %s",
    (code) => {
      expect(reported("src/components/probe.tsx", code, OVERSCROLL)).toEqual([
        expect.stringContaining("with no condition or variant the scroll lacks"),
      ]);
    },
  );

  it.each(overscrollUnderTheScrollsConditions)(
    "allows overscroll-contain with no condition or variant the scroll lacks: %s",
    (code) => {
      expect(reported("src/components/probe.tsx", code, OVERSCROLL)).toEqual([]);
    },
  );

  it("refuses raw array index React keys while allowing stable keys", () => {
    expect(findings(failureModeCases[9]!)).toContainEqual({
      rule: "react(no-array-index-key)",
      text: expect.stringMatching(/index|key/i),
    });
    expect(findings(failureModeCases[10]!)).toEqual([]);
  });

  it("refuses API endpoint responses without an explicit Cache-Control header", () => {
    for (const index of [11, 12, 13]) {
      expect(findings(failureModeCases[index]!)).toContainEqual({
        rule: "local(api-response-cache-control)",
        text: expect.stringContaining("Cache-Control"),
      });
    }
    expect(findings(failureModeCases[14]!)).toEqual([]);
    expect(findings(failureModeCases[15]!)).toEqual([]);
  });

  it.each(constantsWithoutCacheControl)(
    "refuses options or headers kept in a const without Cache-Control: %s",
    (code) => {
      expect(reported(ENDPOINT, code, CACHE_CONTROL)).toEqual([
        expect.stringContaining("Cache-Control"),
      ]);
    },
  );

  it.each(constantsWithCacheControl)(
    "allows options or headers kept in a const with Cache-Control, or ones the file can't show: %s",
    (code) => {
      expect(reported(ENDPOINT, code, CACHE_CONTROL)).toEqual([]);
    },
  );
});

const cases = [
  ...boundaryCases,
  ...designCases,
  ...docRuleCases,
  ...exportCases,
  ...importCases,
  ...srcBoundaryCases,
  ...namedPieceCases,
  ...classComponents,
  ...deprecatedCalls,
  ...failureModeCases,
  ...gapCases,
  ...[...overscrollUnderOtherConditions, ...overscrollUnderTheScrollsConditions].map((code) => ({
    path: "src/components/probe.tsx",
    code,
  })),
  ...[...constantsWithoutCacheControl, ...constantsWithCacheControl].map((code) => ({
    path: ENDPOINT,
    code,
  })),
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
