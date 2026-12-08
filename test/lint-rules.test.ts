import { describe, expect, it } from "vitest";
import * as button from "@/components/ui/button";
import * as command from "@/components/ui/command";
import * as dialog from "@/components/ui/dialog";
import * as input from "@/components/ui/input";
import * as inputGroup from "@/components/ui/input-group";
import * as popover from "@/components/ui/popover";
import * as textarea from "@/components/ui/textarea";
import * as tooltip from "@/components/ui/tooltip";
import { lintAs } from "./lint";

// Each probe is a file Oxlint lints with oxlint.config.ts, and what it must find there:
// for each finding in order, a piece of its rule and message ("local(db-boundaries) Read
// and write stock ..."), and nothing when the file passes. A probe that sets `only` is
// held to the findings of the rules it matches. Every probe is linted in one run first.
type Piece = string | RegExp;
interface Probe {
  path: string;
  code: string;
  finds: Piece[];
  verdict: "refuses" | "allows";
  only?: RegExp;
  fromItsFolder?: boolean;
}

// One probe for each code at each path, all finding the same.
function probes(
  paths: string | string[],
  codes: string[],
  finds: Piece[] = [],
  options: { only?: RegExp; fromItsFolder?: boolean } = {},
): Probe[] {
  const verdict = finds.length > 0 ? "refuses" : "allows";
  return [paths]
    .flat()
    .flatMap((path) => codes.map((code) => ({ path, code, finds, verdict, ...options }) as const));
}

const DESIGN = /^design-/;
const rule = (name: string) => new RegExp(`^${name.replace(/[()]/g, "\\$&")}`);
const inSql = (text: string) =>
  `export const q = (sql: (s: TemplateStringsArray) => unknown) => sql\`${text}\`;`;

const APP = "src/app/probe.tsx";
const COMPOSITE = "src/components/shop-stock.tsx";
const PRIMITIVE = "src/components/ui/probe.tsx";
const PROTOTYPE = "src/app/prototypes/landing/probe.tsx";
const PALETTE = "src/app/prototypes/search-palette/probe.tsx";
const APP_MODULE = "src/app/shops/read-shops.ts";
const APP_PROTOTYPE = "src/app/prototypes/landing/read-shops.ts";

const IMPORT_RUN = "Record import runs through runImport (src/db/import-run.ts)";
const PRICES = "Read and write market prices through src/db/prices.ts";
const STOCK = "Read and write stock through src/db/stock.ts";
const PACE = "Take and give back the Moxfield call slot through src/lib/moxfield/pace.ts";
const SHOWN = "Check whether a printing is shown through isShown (src/db/shown-printings.ts)";
const SHOPS = "Filter listed shops through countedShops (src/db/shops.ts)";
const SYMBOL_LINKS = "Show set and card symbols from our own copy, never Scryfall's";
const CARD_KEY = "Key a card through cardKey, cardKeyOf, isOfCard or isOfCards";
const STAGING = "Stage rows through src/db/staging.ts";
const PAGE_EXPORTS = "A page or layout exports only what Next reads";

const importRunBypass = [
  'import { importRun } from "@/db/schema";\nexport const table = importRun;',
  'import { importStatus as st } from "../db/schema";\nexport const status = st;',
  'import * as schema from "@/db/schema";\nexport const table = schema.importRun;',
  'import * as schema from "@/db/schema";\nconst { importRun } = schema;\nexport const table = importRun;',
  'export { importRun } from "@/db/schema";',
  inSql("SELECT * FROM import_run"),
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
  inSql("DELETE FROM stock_line"),
  'import { stockArrival } from "@/db/schema";\nexport const table = stockArrival;',
  'import { droppedStockLine } from "@/db/schema";\nexport const table = droppedStockLine;',
  inSql("TRUNCATE stock_arrival"),
  inSql("DELETE FROM dropped_stock_line"),
];
const paceBypass = [
  'import { moxfieldPace } from "@/db/schema";\nexport const table = moxfieldPace;',
  'import * as schema from "@/db/schema";\nexport const table = schema.moxfieldPace;',
  'export { moxfieldPace } from "@/db/schema";',
  "export const q = (db: { query: { moxfieldPace: unknown } }) => db.query.moxfieldPace;",
  inSql("UPDATE moxfield_pace SET blocked_until = NULL"),
];
const shownBypass = [
  'import { cardPrinting } from "@/db/schema";\nexport const check = () => cardPrinting.contentWarning;',
  'import { cardPrinting } from "@/db/schema";\nexport const check = () => cardPrinting.missingSince;',
  'import { cardPrinting } from "@/db/schema";\nconst { contentWarning } = cardPrinting;\nexport const check = () => contentWarning;',
  'import { cardPrinting as cp } from "@/db/schema";\nexport const check = () => cp.contentWarning;',
  'import { cardPrinting } from "@/db/schema";\nconst p = cardPrinting;\nexport const check = () => p.contentWarning;',
  'import { cardPrinting } from "@/db/schema";\nexport const check = () => cardPrinting["contentWarning"];',
  'import * as schema from "@/db/schema";\nexport const check = () => schema.cardPrinting.contentWarning;',
  inSql("WHERE content_warning IS NULL"),
  inSql("WHERE missing_since IS NULL"),
];
const shopBypass = [
  'import { shop } from "@/db/schema";\nexport const check = () => shop.listed;',
  'import { shop } from "@/db/schema";\nconst { listed } = shop;\nexport const check = () => listed;',
  'import { shop as s } from "@/db/schema";\nexport const check = () => s.listed;',
  'import * as schema from "@/db/schema";\nexport const check = () => schema.shop.listed;',
  inSql("WHERE listed"),
  inSql("WHERE shop.listed"),
];
const symbolLinkBypass = [
  'import { cardSet } from "@/db/schema";\nexport const symbol = () => cardSet.iconSvgUri;',
  'import { cardSymbol } from "@/db/schema";\nexport const symbol = () => cardSymbol.svgUri;',
  inSql("SELECT icon_svg_uri FROM card_set"),
  inSql("SELECT svg_uri FROM card_symbol"),
];
const cardKeyBypass = [
  'import { cardPrinting } from "@/db/schema";\nexport const key = () => cardPrinting.oracleId;',
  'import { cardPrinting as cp } from "@/db/schema";\nexport const key = () => cp.oracleId;',
  'import * as schema from "@/db/schema";\nexport const key = () => schema.cardPrinting.oracleId;',
  'import { cardPrinting } from "@/db/schema";\nconst { oracleId } = cardPrinting;\nexport const key = () => oracleId;',
  inSql("SELECT DISTINCT oracle_id FROM card_printing"),
];
const cardKeyOwners = [
  "src/db/search/tags.ts",
  "src/db/search/fields.ts",
  "src/db/search/card-printings.ts",
  "src/db/search/joke-printings.ts",
  "src/db/search/sets.ts",
  "src/db/shown-printings.ts",
];

const boundaries: Probe[] = [
  ...probes("src/imports/stock.ts", importRunBypass, [IMPORT_RUN]),
  ...probes("src/db/search/prices.ts", priceBypass, [PRICES]),
  ...probes("src/db/search/stock.ts", stockBypass, [STOCK]),
  ...probes(["src/lib/moxfield/gate.ts", "src/imports/scryfall.ts"], paceBypass, [PACE]),
  ...probes(
    "src/lib/reexport.ts",
    ['export * from "@/db/schema";'],
    [IMPORT_RUN, PRICES, STOCK, PACE],
  ),
  ...probes(["src/db/search/flags.ts", APP_MODULE], shownBypass, [SHOWN]),
  ...probes(["src/db/search/shops.ts", APP_MODULE], shopBypass, [SHOPS]),
  ...probes([APP_MODULE, "src/components/set-symbol.tsx"], symbolLinkBypass, [SYMBOL_LINKS]),
  ...probes("src/db/search/colors.ts", cardKeyBypass, [CARD_KEY]),
  // The owning modules, and the exceptions each boundary names.
  ...probes("src/db/import-run.ts", [importRunBypass[0]!, importRunBypass[5]!]),
  ...probes("src/db/schema.ts", ['export const t = "import_run card_price stock_line";']),
  ...probes("src/lib/moxfield/pace.ts", [paceBypass[0]!, paceBypass[4]!]),
  ...probes("src/db/prices.ts", [priceBypass[0]!, priceBypass[4]!]),
  ...probes("src/db/stock.ts", [stockBypass[0]!, stockBypass[4]!]),
  ...probes("src/db/shown-printings.ts", [shownBypass[0]!]),
  ...probes("src/db/shops.ts", [shopBypass[0]!]),
  ...probes("src/db/search/dev-stock.ts", [shownBypass[1]!, shopBypass[0]!]),
  ...probes("src/db/search/card-printings.ts", [
    'import { cardSet } from "@/db/schema";\nexport const check = () => cardSet.missingSince;',
    inSql("WHERE card_set.missing_since IS NULL"),
    inSql('WHERE "card_set"."missing_since" IS NULL'),
  ]),
  ...probes("src/app/cards/view.ts", [
    "export const read = (props: { stockLine: string }) => props.stockLine;",
  ]),
  ...probes("src/db/search/shops.ts", [
    'import { shop } from "@/db/schema";\nexport const table = shop;\nexport const check = (shop: { listed: boolean }) => shop.listed;',
  ]),
  ...probes("src/db/search/side-by-side.ts", [
    "export const message = (label: string) => `${label} is listed twice`;",
  ]),
  ...probes("src/imports/prices.ts", ["// logged in import_run\nexport const ok = 1;"]),
  ...probes(APP_PROTOTYPE, [shownBypass[0]!, shownBypass[7]!, shopBypass[0]!, shopBypass[4]!]),
  ...probes([APP_PROTOTYPE, "src/imports/symbols.ts"], symbolLinkBypass),
  ...probes(cardKeyOwners, [cardKeyBypass[0]!, cardKeyBypass[4]!]),
  ...probes("src/db/search/colors.ts", [
    'import { tagging } from "@/db/schema";\nexport const key = () => tagging.oracleId;',
    "export const word = { oracleid: (value: string) => value };",
  ]),
  // Where another restricted-syntax option holds the same file.
  ...probes(
    "src/db/prices.ts",
    ['export const make = () => "CREATE TEMP TABLE IF NOT EXISTS staged (key text)";'],
    [STAGING],
  ),
  ...probes(
    "src/app/cards/page.tsx",
    [
      'export const extra = 1;\nexport default function Page() { return "SELECT * FROM stock_line"; }',
    ],
    [PAGE_EXPORTS, STOCK],
  ),
];

const onPage = (element: string) =>
  `import { cn } from "@/lib/cn";\nimport { Button } from "@/components/ui/button";\nimport { Combobox } from "@ui-sdk/react/combobox";\nexport const Probe = (props: { tone: string; wide: boolean; className?: string }) => <>{props.tone}<Button /><Combobox />${element}</>;\n`;
const withCva = (classes: string) =>
  `import { cva } from "class-variance-authority";\nexport const probeVariants = cva("mt-4", { variants: { size: { default: "${classes}" } } });\n`;
const withPart = (part: string, file: string) =>
  `import { ${part} } from "@/components/ui/${file}";\nexport const Probe = () => <${part} />;\n`;
const withIcon = (element: string) =>
  `import { XIcon } from "lucide-react";\nimport { ButtonBase } from "@/components/ui/button";\nexport const Probe = () => ${element};\n`;
const PROTOTYPE_PARTS: [string, string][] = [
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
const DEPRECATED = "design-system(no-deprecated)";
const otherCn = [
  'import { cn } from "cn";\nexport const classes = cn("mt-4");',
  'import { cn } from "@/lib/utils";\nexport const classes = cn("mt-4");',
];

const composing = (element: string) =>
  [
    'import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";',
    'import { Dialog, DialogBackdrop, DialogContent, DialogDescription, DialogPopup, DialogPortal, DialogTitle, DialogTrigger } from "@/components/ui/dialog";',
    'import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";',
    'import { Popover, PopoverContent, PopoverPopup, PopoverPortal, PopoverPositioner, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";',
    'import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";',
    `export const Probe = (props: { open: boolean; children?: React.ReactNode }) => ${element};`,
    "export const parts = [CommandEmpty, CommandInput, CommandItem, CommandList, DialogBackdrop, DialogContent, DialogDescription, DialogPopup, DialogPortal, DialogTitle, DialogTrigger, InputGroupAddon, InputGroupButton, InputGroupInput, PopoverContent, PopoverPopup, PopoverPortal, PopoverPositioner, PopoverTitle, PopoverTrigger, TooltipContent, TooltipTrigger];",
    "",
  ].join("\n");
const composable: [string, string, object][] = [
  ["Command", "command", command],
  ["Dialog", "dialog", dialog],
  ["InputGroup", "input-group", inputGroup],
  ["Popover", "popover", popover],
  ["Tooltip", "tooltip", tooltip],
];
// Each part of a composable primitive, alone under its root.
const loneParts = composable.flatMap(([root, file, exports]) =>
  Object.keys(exports)
    .filter((part) => /^[A-Z]/.test(part) && part !== root)
    .flatMap((part) =>
      probes(
        PROTOTYPE,
        [
          `import { ${root}, ${part} } from "@/components/ui/${file}";\nexport const Probe = () => <${root}><${part} /></${root}>;\n`,
        ],
        ["design-system(complete-composition)", ...(part === "DialogOverlay" ? [DEPRECATED] : [])],
        { only: DESIGN },
      ),
    ),
);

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
const typePartsInConstants = [
  'import { cn } from "@/lib/cn";\nconst meta = "text-xs text-muted-foreground" as const;\nexport const Probe = () => <><p className={meta} /><p className={cn(meta, "tabular-nums")} /></>;\n',
  'export function Probe() {\n  const meta = "text-xs text-muted-foreground";\n  return <p className={meta} />;\n}\n',
  "const styles = { meta: `text-xs text-muted-foreground` } as const;\nexport const Probe = () => <p className={styles.meta} />;\n",
  'const meta = "text-xs" + " text-muted-foreground";\nexport const Probe = () => <p className={meta} />;\n',
  'const weight = "font-[450]";\nexport const Probe = () => <p className={weight} />;\n',
  ...[
    '<p className="[font-size:17px]" />',
    '<p className="text-(length:--custom-size)" />',
    '<p className="font-[450]" />',
    '<p className="font-[weight:450]" />',
    '<p className="font-(weight:--picked)" />',
  ].map(onPage),
];
const typeRoles = [
  '<p className="truncate text-center font-heading text-palette-row text-muted-foreground tabular-nums uppercase" />',
  '<p className="text-palette-body font-mono text-foreground" />',
  '<p className={cn("text-palette-caption", props.wide ? "text-foreground" : "text-muted-foreground")} />',
].map(onPage);

const inPrimitive = (body: string) =>
  `import { cva, type VariantProps } from "class-variance-authority";\nimport { cn } from "@/lib/cn";\nexport const probeVariants = cva("inline-flex", { variants: { size: { default: "h-5", palette: "h-6" } } });\nexport type Size = VariantProps<typeof probeVariants>;\n${body}\n`;
// A probe file in src/components/ui is missing from src/components/INDEX.md.
const OWN_FILE = { only: /^design-(?!system\(index-in-sync\))/, fromItsFolder: true };

const designSystem: Probe[] = [
  ...[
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
    ['<div className="rounded-huge" />', "design-gaps(no-unknown-classes)"],
    ['<div className="hover:rounded-huge" />', "design-gaps(no-unknown-classes)"],
    ['<div className={cn("mt-4", props.wide && "w-huge")} />', "design-gaps(no-unknown-classes)"],
    ['<div className={cn({ "rounded-huge": props.wide })} />', "design-gaps(no-unknown-classes)"],
    ['<style>{".probe { color: red }"}</style>', "design-gaps(no-style-elements)"],
  ].flatMap(([element, found]) => probes(APP, [onPage(element!)], [found!], { only: DESIGN })),
  ...probes(
    APP,
    [
      '<Button className="mt-4 w-full" />',
      '<div className="group peer/row dark data-[state=open]:mt-2 text-sm font-heading bg-primary" />',
      '<Button className={props.wide ? "w-full" : "w-auto"} />',
      '<Button className={cn("mt-4", props.className)} />',
      '<div className="aspect-card rounded-2xl bg-card text-palette-body text-muted-foreground shadow-popover" />',
      '<p className="text-xs leading-4 font-medium tracking-tight" />',
      "<div className=\"data-[label='(']:bg-card\" />",
    ].map(onPage),
    [],
    { only: DESIGN },
  ),
  // A class held outside the className, and cva()'s values, not its variant names.
  ...probes(
    APP,
    [
      'const panel = "w-" + "huge";\nexport const Probe = () => <div className={panel} />;\n',
      'const styles = { card: "rounded-huge" } as const;\nexport const Probe = () => <div className={styles.card} />;\n',
      withCva("w-huge"),
    ],
    ["design-gaps(no-unknown-classes)"],
    { only: DESIGN },
  ),
  ...probes(APP, [withCva("w-full")], [], { only: DESIGN }),
  ...probes(
    APP,
    [
      'import { Command } from "cmdk";\nexport { Command };',
      'import { Dialog } from "@base-ui/react/dialog";\nexport { Dialog };',
    ],
    ["design-system(wrapped-libraries)"],
    { only: DESIGN },
  ),
  ...probes(APP, ['import type { Command } from "cmdk";\nexport type { Command };'], [], {
    only: DESIGN,
  }),
  ...probes(
    [APP, "src/lib/probe.cts", PRIMITIVE, PROTOTYPE, "test/probe.ts"],
    otherCn,
    [/no-deprecated.+Import from @\/lib\/cn\./],
    { only: DESIGN },
  ),
  ...probes(APP, ['import { cn } from "@/lib/cn";\nexport const classes = cn("mt-4");'], [], {
    only: DESIGN,
  }),
  ...probes(
    "src/lib/cn.ts",
    ['import { createCn } from "cn/config";\nexport const cn = createCn({});'],
    [],
    { only: DESIGN },
  ),
  ...probes(
    "src/lib/probe.cjs",
    ['const { cn } = require("cn");\nmodule.exports = cn("mt-4");\n'],
    ["typescript(no-require-imports)"],
    { only: rule("typescript(no-require-imports)") },
  ),
  // The parts with no look of their own belong to the prototypes.
  ...PROTOTYPE_PARTS.flatMap(([part, file]) => [
    ...probes([APP, COMPOSITE, PRIMITIVE], [withPart(part, file)], [DEPRECATED], {
      only: DESIGN,
    }),
    ...probes(PROTOTYPE, [withPart(part, file)], [], { only: DESIGN }),
  ]),
  ...probes(APP, [withPart("ButtonBase", "button")], [/Use Button \(ButtonBase has no look/], {
    only: DESIGN,
  }),
  ...probes(
    PROTOTYPE,
    [withIcon("<ButtonBase><XIcon /></ButtonBase>")],
    ["design-system(icon-button-label)"],
    { only: DESIGN },
  ),
  ...probes(PROTOTYPE, [withIcon('<ButtonBase aria-label="Clear search"><XIcon /></ButtonBase>')]),
  // A composable primitive with a part missing, and with every part.
  ...probes(
    PROTOTYPE,
    [
      '<Dialog open={props.open}><DialogPortal><DialogBackdrop /><DialogPopup aria-label="Search" /></DialogPortal></Dialog>',
      "<Dialog><DialogTrigger>Advanced search</DialogTrigger><DialogContent><DialogDescription>Pick what the bar finds.</DialogDescription></DialogContent></Dialog>",
      "<Dialog><DialogTrigger>Advanced search</DialogTrigger></Dialog>",
      "<Popover><PopoverTrigger>Search area</PopoverTrigger></Popover>",
      "<Popover><PopoverContent><PopoverTitle>Search area</PopoverTitle></PopoverContent></Popover>",
      "<Tooltip><TooltipTrigger>Advanced search</TooltipTrigger></Tooltip>",
      '<Command label="Cards"><CommandList><CommandItem>Sol Ring</CommandItem></CommandList></Command>',
      '<InputGroup><InputGroupInput aria-label="Card name" /></InputGroup>',
    ].map(composing),
    ["design-system(complete-composition)"],
    { only: DESIGN },
  ),
  ...probes(
    PROTOTYPE,
    [
      '<Dialog open={props.open}><DialogPortal><DialogBackdrop /><DialogPopup><DialogTitle className="sr-only">Search</DialogTitle></DialogPopup></DialogPortal></Dialog>',
      "<Dialog><DialogTrigger>Advanced search</DialogTrigger><DialogContent><DialogTitle>Advanced search</DialogTitle></DialogContent></Dialog>",
      "<Popover><PopoverTrigger>Search area</PopoverTrigger><PopoverContent><PopoverTitle>Search area</PopoverTitle></PopoverContent></Popover>",
      "<Popover><PopoverTrigger>Search area</PopoverTrigger><PopoverPortal><PopoverPositioner><PopoverPopup /></PopoverPositioner></PopoverPortal></Popover>",
      "<Tooltip><TooltipTrigger>Advanced search</TooltipTrigger><TooltipContent>Pick colours</TooltipContent></Tooltip>",
      '<Command label="Cards"><CommandInput /><CommandList><CommandEmpty>No cards found</CommandEmpty></CommandList></Command>',
      '<InputGroup><InputGroupInput aria-label="Card name" /><InputGroupAddon><InputGroupButton>Clear</InputGroupButton></InputGroupAddon></InputGroup>',
      "<Dialog open={props.open}>{props.children}</Dialog>",
    ].map(composing),
    [],
    { only: DESIGN },
  ),
  ...loneParts,
  // The search palette's text takes a whole type role, not one part of a type style.
  ...probes(PALETTE, typeParts, [/palette-type-roles.+Use the text-palette-<role> class/], {
    only: DESIGN,
  }),
  ...probes(PALETTE, typePartsInConstants, ["design-gaps(palette-type-roles)"], {
    only: rule("design-gaps(palette-type-roles)"),
  }),
  ...probes(PALETTE, typeRoles, [], { only: DESIGN }),
  ...probes(PROTOTYPE, [typeParts[0]!], [], { only: DESIGN }),
  // A primitive's own file, and the import layers.
  ...[
    [
      'export function Probe({ className, ...props }: React.ComponentProps<"kbd">) { return <kbd {...props} />; }',
      "classname-passthrough",
    ],
    [
      "export function Probe({ size }: { size: string }) { return <kbd data-size={size} />; }",
      "closed-variants",
    ],
    [
      "export function Probe({ large }: { large?: boolean }) { return <kbd data-large={large} />; }",
      "no-boolean-variants",
    ],
  ].flatMap(([body, found]) =>
    probes(PRIMITIVE, [inPrimitive(body!)], [`design-system(${found})`], OWN_FILE),
  ),
  ...probes(
    "src/components/ui/pricing-card.tsx",
    [inPrimitive("export function PricingCard() { return <div />; }")],
    ["design-system(primitive-naming)"],
    OWN_FILE,
  ),
  ...probes(
    PRIMITIVE,
    [
      'import { ShopStock } from "@/components/shop-stock";\nexport const Probe = ShopStock;\n',
      'import HomeScreen from "@/app/page";\nexport const Probe = HomeScreen;\n',
    ],
    ["design-system(one-way-imports)"],
    OWN_FILE,
  ),
  ...probes(
    COMPOSITE,
    ['import HomeScreen from "../app/page";\nexport const Probe = HomeScreen;\n'],
    ["design-system(one-way-imports)"],
    OWN_FILE,
  ),
  ...probes(
    PRIMITIVE,
    [
      inPrimitive(
        'import { Button } from "@/components/ui/button";\nexport function Probe({ className, size, ...props }: React.ComponentProps<"kbd"> & Size) { return <kbd className={cn(probeVariants({ size }), className)} {...props}><Button /></kbd>; }',
      ),
      'export const Probe = () => <div className="text-[0.8rem] rounded-huge origin-(--transform-origin) aspect-(--ratio) bg-(--drawer-bleed-background,var(--color-popover))" />;\n',
    ],
    [],
    OWN_FILE,
  ),
  ...probes(
    COMPOSITE,
    [
      'import { Button } from "@/components/ui/button";\nexport const ShopStock = () => <Button />;\n',
    ],
    [],
    OWN_FILE,
  ),
  ...probes(
    "src/app/shops/page.tsx",
    ['import { ShopStock } from "@/components/shop-stock";\nexport default ShopStock;\n'],
    [],
    OWN_FILE,
  ),
];

const withTooltip = (inside: string) =>
  [
    'import Link from "next/link";',
    'import { Button, ButtonBase } from "@/components/ui/button";',
    'import { Command, CommandInput } from "@/components/ui/command";',
    'import { DialogTrigger } from "@/components/ui/dialog";',
    'import { Input } from "@/components/ui/input";',
    'import { InputGroupButton, InputGroupInput } from "@/components/ui/input-group";',
    'import { Kbd } from "@/components/ui/kbd";',
    'import { PopoverTrigger } from "@/components/ui/popover";',
    'import { Textarea } from "@/components/ui/textarea";',
    'import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";',
    `export const Probe = () => <><Button>Open</Button><Tooltip><TooltipTrigger>Advanced search</TooltipTrigger><TooltipContent>${inside}</TooltipContent></Tooltip></>;`,
    "export const parts = [Link, Button, ButtonBase, Command, CommandInput, DialogTrigger, Input, InputGroupButton, InputGroupInput, Kbd, PopoverTrigger, Textarea];",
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
  ["Command", '<Command label="Cards" />'],
  ["CommandInput", "<CommandInput />"],
  ["InputGroupInput", '<InputGroupInput aria-label="Card name" />'],
  ["InputGroupButton", "<InputGroupButton>Clear</InputGroupButton>"],
  ["DialogTrigger", "<DialogTrigger>Advanced search</DialogTrigger>"],
  ["PopoverTrigger", "<PopoverTrigger>Search area</PopoverTrigger>"],
  ["Link", '<Link href="/help">Help</Link>'],
];
const TOOLTIP = "design-gaps(tooltip-text-only)";
const withOverlay =
  'import { DialogOverlay } from "@/components/ui/dialog";\nexport const Probe = () => <DialogOverlay />;\n';
const handRolledWidgets = [
  ..."listbox menu dialog tablist separator switch slider radiogroup toolbar tree"
    .split(" ")
    .map((role) => `<div role="${role}" />`),
  '<ul role="listbox" aria-label="Cards" />',
  '<div role={"menu"} />',
].map(onPage);
const WIDGETS = "design-gaps(no-hand-rolled-widgets)";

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
  ["Input", "checkbox", '<Input type="checkbox" aria-label="Foil only" />'],
  ["Input", "radio", '<Input type={"radio"} aria-label="Near Mint" />'],
  ["Input", "submit", '<Input type="submit" value="Search" />'],
  ["Input", "hidden", '<Input type="hidden" name="shop" value="board-wipe-owasso" />'],
  ["InputGroupInput", "range", inGroup('<InputGroupInput type="range" aria-label="Distance" />')],
  ["InputGroupInput", "color", inGroup('<InputGroupInput type="color" aria-label="Colour" />')],
];
const GAP_FILES = [APP, COMPOSITE, PROTOTYPE];

const withPicture = (picture: string, before = "") =>
  `import { cn } from "@/lib/cn";\n${before}\nexport const Probe = (props: { card: { imageUris: { display: string } }; image: string; wide: boolean }) => <>${picture}</>;\n`;
const alteredPictures: [string, string][] = [
  [
    "rounded-lg",
    '<img src={props.image} alt="" className="aspect-card rounded-lg object-contain" />',
  ],
  [
    "object-cover",
    '<img src={props.card.imageUris.display} alt="" className="size-full object-cover" />',
  ],
  [
    "blur-sm",
    '<img src="https://cards.scryfall.io/display/front/a/b.webp" alt="" className="blur-sm" />',
  ],
  [
    "rounded-xl",
    '<div data-takeover="card-picture"><span><img src={props.image} alt="" className={cn("size-full object-contain", props.wide && "rounded-xl")} /></span></div>',
  ],
  [
    "object-cover",
    '<img src={props.image} alt="" className={props.wide ? "aspect-card object-contain" : "aspect-card object-cover"} />',
  ],
  [
    "hover:rounded-t-lg",
    '<img src={props.image} alt="" className="aspect-card hover:rounded-t-lg" />',
  ],
  ["rounded-lg", '<img src={props.image} alt="" data-proto="card-art" className="rounded-lg" />'],
  ["blur-sm", '<img src={props.image} alt="" data-proto="card-art" className="blur-sm" />'],
  [
    "object-cover",
    '<div data-pv="card-frame"><img src={props.image} alt="" className="object-cover" /></div>',
  ],
  [
    "rounded-md",
    '<div data-pv="visual-tile-art"><img src={props.image} alt="" className="rounded-md" /></div>',
  ],
];
const CARD_PICTURE = "design-gaps(unaltered-card-image)";

const designGaps: Probe[] = [
  // A tooltip is a short label: no control inside its content.
  ...controlsInTooltip.flatMap(([name, control]) =>
    probes(
      [APP, COMPOSITE],
      [withTooltip(control)],
      [new RegExp(`<${name}> inside <TooltipContent>.+Use a Popover`)],
      {
        only: rule(TOOLTIP),
      },
    ),
  ),
  ...probes([APP, COMPOSITE], [withTooltip("Advanced search <Kbd>A</Kbd>")], [], { only: DESIGN }),
  ...probes(PRIMITIVE, [withTooltip(controlsInTooltip[0]![1])], [], { only: rule(TOOLTIP) }),
  // DialogOverlay belongs inside DialogContent alone.
  ...probes(
    [APP, COMPOSITE, PRIMITIVE, PROTOTYPE],
    [withOverlay],
    [/no-deprecated.+Use DialogContent, which renders its own overlay/],
    { only: DESIGN },
  ),
  ...probes("src/components/ui/dialog.tsx", [withOverlay], [], { only: DESIGN }),
  // A widget built by hand on a page, beside the roles no primitive takes.
  ...probes(
    [APP, COMPOSITE],
    handRolledWidgets,
    [/no-hand-rolled-widgets.+Use one from src\/components\/ui\//],
    { only: DESIGN },
  ),
  ...probes(
    APP,
    ['<div role="group" aria-label="Sort shops" />', '<p role="status" />'].map(onPage),
    [],
    { only: DESIGN },
  ),
  ...probes(PROTOTYPE, [handRolledWidgets[0]!], [], { only: rule(WIDGETS) }),
  // A text field's type.
  ...otherControls.flatMap(([field, type, control]) =>
    probes(
      GAP_FILES,
      [withTextField(control)],
      [
        new RegExp(
          `^design-gaps\\(input-text-only\\) <${field} type="${type}">.+src/components/INDEX\\.md.+npx shadcn add`,
        ),
      ],
      { only: DESIGN },
    ),
  ),
  ...probes(
    GAP_FILES,
    [
      '<Input aria-label="Card name" />',
      '<Input type="search" aria-label="Card name" />',
      '<Input type="number" aria-label="Copies" />',
      '<Input type={props.kind} aria-label="Card name" />',
      inGroup('<InputGroupInput type="email" aria-label="Email" />'),
    ].map(withTextField),
    [],
    { only: DESIGN },
  ),
  ...probes(PRIMITIVE, [withTextField(otherControls[0]![2])], [], {
    only: rule("design-gaps(input-text-only)"),
  }),
  // A card picture is shown whole: never cropped, rounded or blurred.
  ...alteredPictures.flatMap(([token, picture]) =>
    probes(GAP_FILES, [withPicture(picture)], [`${CARD_PICTURE} ${token} on a card picture: `], {
      only: DESIGN,
    }),
  ),
  ...probes(
    GAP_FILES,
    [
      withPicture(
        '<img src={props.image} alt="" className={BLURRED} />',
        'const BLURRED = "aspect-card blur";',
      ),
    ],
    [`${CARD_PICTURE} blur on a card picture`],
    { only: DESIGN },
  ),
  ...probes(
    GAP_FILES,
    [
      '<img src={props.image} alt="" className="aspect-card rounded-none object-contain" />',
      '<img src={props.image} alt="" data-proto="card-art" />',
      '<div data-takeover="card-picture"><img src={props.image} alt="" className="absolute inset-0 size-full object-contain" /></div>',
      '<div data-pv="card-frame"><img src={props.image} alt="" className="size-full object-contain" /></div>',
      '<img src={props.card.imageUris.display} alt="" className="size-full object-contain blur-none" />',
      '<img src={props.image} alt="" className="size-8 rounded-full object-cover" />',
    ].map((picture) => withPicture(picture)),
    [],
    { only: DESIGN },
  ),
  ...probes(PRIMITIVE, [withPicture(alteredPictures[0]![1])], [], { only: rule(CARD_PICTURE) }),
  // React's own rule, on pages and composites.
  ...probes(
    COMPOSITE,
    [
      "export function Items({ items }: { items: string[] }) { return <ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>; }\n",
    ],
    ["react(no-array-index-key)"],
  ),
  ...probes(COMPOSITE, [
    "export function Items({ items }: { items: string[] }) { return <ul>{items.map((x) => <li key={x}>{x}</li>)}</ul>; }\n",
  ]),
];

const PAGE = "src/app/page.tsx";
const SYNTAX = { only: rule("local(restricted-syntax)") };
const TEST_EXPORTS = "A test file exports nothing";

const exportsOf: Probe[] = [
  ...probes(
    PAGE,
    [
      "export default function Page() { return null; }",
      "export const metadata = {};",
      "export async function generateMetadata() { return {}; }",
      "export const revalidate = 60;",
      "const revalidate = 60;\nexport { revalidate };",
    ],
    [],
    SYNTAX,
  ),
  ...probes(
    PAGE,
    [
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
    ],
    [PAGE_EXPORTS],
    SYNTAX,
  ),
  ...probes("src/app/layout.tsx", ["export const probe = 1;"], [PAGE_EXPORTS], SYNTAX),
  ...probes(
    "test/stock.test.ts",
    [
      "export const probe = 1;",
      "export default {};",
      "export type Probe = string;",
      'export * from "./helper";',
    ],
    [TEST_EXPORTS],
    SYNTAX,
  ),
  ...probes("test/db.ts", ["export const probe = 1;"], [], SYNTAX),
];

const HTTP = "Fetch through createHttpClient (src/lib/http-client/index.ts)";
const BARE_FETCH =
  'Browser code, in a module that starts with "use client", calls the bare fetch with one of our own routes';
const NETWORK =
  "Node's network modules stay in the transports, src/lib/http-client/moxfield.ts and scryfall-transport.ts";
const TRANSPORT = "(src/lib/moxfield/deck.ts): it keeps calls more than a second apart";
const COMMAND = "Go through runImportCommand (src/imports/command.ts)";
const USE_CLIENT = '"use client";\n';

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
const localFetch = 'export const get = () => fetch("http://127.0.0.1:3000/");';
const clientModules = ["src/components/name-search.tsx", "src/app/decks/deck-form.tsx"];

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
const ownStaging = [
  "export const make = (name: string) => sql.raw(`CREATE TEMPORARY TABLE IF NOT EXISTS ${name} (key text)`);",
  'export const make = () => sql.raw("CREATE TEMP TABLE IF NOT EXISTS staged (key text)");',
  "export const fill = (client: Sql, name: string) => client`COPY ${client(name)} (key) FROM STDIN`;",
];

const requests: Probe[] = [
  // HTTP from the server code goes through createHttpClient.
  ...probes(
    ["src/lib/mtgjson/files.ts", "src/imports/prices.ts", "src/tools/scryfall-search.ts"],
    globalFetch,
    [HTTP],
  ),
  ...probes(
    [
      "src/app/page.tsx",
      "src/app/layout.tsx",
      "src/app/decks/template.tsx",
      "src/app/decks/default.tsx",
    ],
    ["fetch", "globalThis.fetch"].map(
      (call) =>
        `export default async function Page() {\n  await ${call}("https://api.example.invalid/sets");\n  return null;\n}`,
    ),
    [HTTP],
  ),
  ...probes(
    "src/app/api/search/route.ts",
    ["fetch", "globalThis.fetch"].map(
      (call) => `export const GET = () => ${call}("https://api.example.invalid/sets");`,
    ),
    [HTTP],
  ),
  ...probes(
    "src/app/decks/actions.ts",
    globalFetch.map((code) => `"use server";\n${code}`),
    [HTTP],
  ),
  ...probes(["src/app/decks/read-deck.ts", COMPOSITE], globalFetch, [HTTP]),
  ...probes(
    ["src/lib/mtgjson/files.ts", "src/imports/prices.ts"],
    [...throughGlobalObject, ...otherRequests],
    [HTTP],
  ),
  ...probes(
    clientModules,
    ownRoutes.map((code) => USE_CLIENT + code),
  ),
  ...probes(
    clientModules,
    [...otherAddresses, ...throughGlobalObject, ...otherRequests].map((code) => USE_CLIENT + code),
    [BARE_FETCH],
  ),
  ...probes(COMPOSITE, ownRoutes, [HTTP]),
  ...probes("src/tools/dev-server.ts", [localFetch], [HTTP]),
  ...probes("src/lib/scryfall/search.ts", otherFetch),
  ...probes("src/lib/http-client/index.ts", [localFetch]),
  // Node's network modules and Moxfield's transport stay in the transports.
  ...probes(outsideTransport, networkImports, [NETWORK]),
  ...probes(
    outsideTransport,
    ['const name = ["node", "https"].join(":");\nexport const load = () => import(name);'],
    ["Import a module by its name written out"],
  ),
  ...probes(outsideTransport, transport, [TRANSPORT]),
  ...probes(outsideTransport, [
    'import type { MoxfieldAnswer } from "@/lib/http-client/moxfield";\nexport type Answer = MoxfieldAnswer;',
    'import { readMoxfieldDeck } from "@/lib/moxfield/read-deck";\nexport const read = readMoxfieldDeck;',
  ]),
  ...probes("src/lib/http-client/moxfield.ts", networkImports),
  ...probes("src/lib/moxfield/deck.ts", networkImports, [NETWORK]),
  ...probes("src/lib/moxfield/deck.ts", transport),
  ...probes("src/lib/http-client/scryfall-transport.ts", networkImports),
  ...probes("src/lib/http-client/scryfall-transport.ts", transport, [TRANSPORT]),
  // An import reads its command line through runImportCommand.
  ...probes(
    "src/imports/stock.ts",
    [
      'import { parseArgs } from "node:util";\nparseArgs({ options: {} });',
      'import { connectForImport } from "@/db/client";\nconnectForImport();',
      'import { connectForImport } from "../db/client";\nconnectForImport();',
      'import postgres from "postgres";\npostgres("postgres:///x");',
      "export const path = process.argv[2];",
      'console.error("failed");\nprocess.exit(1);',
      "process.exitCode = 1;",
    ],
    [COMMAND],
  ),
  ...probes("src/imports/command.ts", [
    'import { parseArgs } from "node:util";\nparseArgs({ options: {} });\nprocess.exit(1);',
  ]),
  ...probes("src/imports/prices.ts", [
    'import { styleText } from "node:util";\nconsole.log(styleText("red", "x"));',
  ]),
  // Staging tables and COPY belong to src/db/staging.ts.
  ...probes("src/db/prices.ts", ownStaging, [STAGING]),
  ...probes("src/db/prices.ts", [
    'export const work = sql`\n  CREATE TEMPORARY TABLE price_grouped ON COMMIT DROP AS SELECT 1`;\nexport const note = "a copy of each stock line";',
  ]),
  ...probes("src/db/staging.ts", [ownStaging[2]!]),
];

const PICTURES = "Show a card picture from Scryfall's WebP links, thumb, grid or display";
const PUBLIC_ENV =
  "is written into the JavaScript every browser downloads, as is every NEXT_PUBLIC_ variable";
const UI_SDK = "Import a ui-sdk component from its own React entry, @ui-sdk/react/<name>";
const PIPE = "Join streams with pipeline (node:stream/promises)";
const PIPE_WAY_OUT = "// oxlint-disable-next-line local/no-bare-pipe -- ";
const PIPE_FILES = ["src/lib/mtgjson/files.ts", "src/tools/scryfall-get.ts"];
// The rule reads one file, so another module's export is refused even when it is a schema.
const untracedPipe =
  'import { printingShape } from "./shapes";\nexport const strict = printingShape.pipe(printingShape);';
const ENDPOINT = "src/db/probe-endpoint.ts";
const CACHE_CONTROL = "local(api-response-cache-control)";

const srcFences: Probe[] = [
  // Scryfall's January 2027 image change takes these picture links away.
  ...probes(
    ["src/lib/scryfall/pictures.ts", "src/app/cards/read-picture.ts"],
    [
      inSql("SELECT data->'image_uris'->>'normal' FROM card_printing"),
      inSql("SELECT data->'card_faces'->0->image_uris->'large' FROM card_printing"),
      "export const q = \"SELECT data #>> '{image_uris,art_crop}' FROM card_printing\";",
      "export const q = \"SELECT jsonb_path_query(data, '$.image_uris.png') FROM card_printing\";",
      "export const picture = (card: { image_uris: Record<string, string> }) => card.image_uris.normal;",
      "export const picture = (card: { image_uris?: Record<string, string> }) => card.image_uris?.border_crop;",
      'export const picture = (imageUris: Record<string, string>) => imageUris["small"];',
      "export const picture = (card: { imageUris: Record<string, string> }) => {\n  const { large } = card.imageUris;\n  return large;\n};",
    ],
    [PICTURES],
  ),
  ...probes(
    ["src/lib/scryfall/pictures.ts", "src/app/cards/read-picture.ts"],
    [
      inSql("SELECT data->'image_uris'->>'grid', data->'image_uris'->>'thumb' FROM card_printing"),
      "export const q = \"SELECT data #>> '{image_uris,display}' FROM card_printing\";",
      "export const picture = (card: { image_uris: { grid: string } }) => card.image_uris.grid;",
      "export const size = (sizes: { normal: number; large: number }) => sizes.normal + sizes.large;",
      "export const layout = \"WHERE layout = 'normal'\";",
    ],
  ),
  // A NEXT_PUBLIC_ variable reaches every browser, so it holds no credential.
  ...probes(
    ["src/lib/maps.ts", "src/app/decks/deck-form.tsx"],
    [
      "export const key = process.env.NEXT_PUBLIC_MAPS_API_KEY;",
      'export const secret = process.env["NEXT_PUBLIC_SESSION_SECRET"];',
      "export const { NEXT_PUBLIC_GITHUB_TOKEN } = process.env;",
      "export const address = process.env.NEXT_PUBLIC_DATABASE_URL;",
      "export const password = process.env.NEXT_PUBLIC_ADMIN_PASSWORD;",
    ],
    [PUBLIC_ENV],
  ),
  ...probes(
    ["src/lib/maps.ts", "src/app/decks/deck-form.tsx"],
    [
      "export const site = process.env.NEXT_PUBLIC_SITE_URL;",
      "export const key = process.env.SCRYFALL_API_KEY;",
    ],
  ),
  // #787: a download joined to its file with .pipe() crashed the run when the source failed.
  ...probes(
    PIPE_FILES,
    [
      'import { createReadStream, createWriteStream } from "node:fs";\nexport const copy = (from: string, to: string) => createReadStream(from).pipe(createWriteStream(to));',
      'import type { Readable, Writable } from "node:stream";\nexport const save = (body: Readable | undefined, file: Writable) => body?.pipe(file);',
      'import type { Writable } from "node:stream";\nexport const save = (body: unknown, file: Writable) => (body as NodeJS.ReadableStream)["pipe"](file);',
      'import { createReadStream, createWriteStream } from "node:fs";\nexport function copy(from: string, to: string) {\n  const z = createReadStream(from);\n  return z.pipe(createWriteStream(to));\n}',
    ],
    [PIPE],
  ),
  ...probes(
    PIPE_FILES,
    [
      'import { createGunzip } from "node:zlib";\nimport type { Readable, Writable } from "node:stream";\nexport const unzip = (from: Readable, to: Writable) => from.pipe(createGunzip()).pipe(to);',
    ],
    [PIPE, PIPE],
  ),
  ...probes(PIPE_FILES, [untracedPipe], [PIPE_WAY_OUT]),
  ...probes(PIPE_FILES, [
    untracedPipe.replace("export", `${PIPE_WAY_OUT}a zod schema\nexport`),
    'import { pipeline } from "node:stream/promises";\nimport { createGunzip } from "node:zlib";\nimport type { Readable, Writable } from "node:stream";\nexport const unzip = (from: Readable, to: Writable) => pipeline(from, createGunzip(), to);',
    'import { z } from "zod";\nexport const count = z.string().trim().pipe(z.coerce.number());',
    'import { z } from "zod";\nconst text = z.string();\nconst trimmed = text.trim();\nexport const count = trimmed.pipe(z.coerce.number());',
    'import { z as zod } from "zod";\nexport const count = zod.string().pipe(zod.coerce.number());',
    'import * as z from "zod";\nexport const count = z.string().pipe(z.coerce.number());',
  ]),
  ...probes("test/moxfield-server.ts", [
    'import type { Socket } from "node:net";\nexport function join(client: Socket, upstream: Socket) {\n  client.pipe(upstream);\n  upstream.pipe(client);\n}',
  ]),
  // A ui-sdk component comes from its own React entry.
  ...probes(
    [
      APP,
      COMPOSITE,
      "src/imports/stock.ts",
      "src/lib/http-client/moxfield.ts",
      "src/lib/http-client/scryfall-transport.ts",
      "src/lib/moxfield/deck.ts",
    ],
    [
      'import { Combobox } from "@ui-sdk/react";\nexport { Combobox };',
      'export { Tree } from "@ui-sdk/react";',
      'import { createListbox } from "@ui-sdk/core/internal/listbox";\nexport { createListbox };',
      'import { Select } from "@ui-sdk/vue/select";\nexport { Select };',
      'import { Select } from "@ui-sdk/svelte";\nexport { Select };',
      'import { Slider } from "@ui-sdk/solid/slider";\nexport { Slider };',
      'import "@ui-sdk/web";',
    ],
    [UI_SDK],
  ),
  ...probes(
    [
      APP,
      COMPOSITE,
      "src/imports/stock.ts",
      "src/lib/http-client/moxfield.ts",
      "src/lib/http-client/scryfall-transport.ts",
      "src/lib/moxfield/deck.ts",
    ],
    [
      'import { Combobox } from "@ui-sdk/react/combobox";\nexport { Combobox };',
      'import { createListbox } from "@ui-sdk/core";\nexport { createListbox };',
    ],
  ),
  // An API response names its Cache-Control, where the file shows its options.
  ...probes(
    [ENDPOINT, "src/app/api/probe/route.ts"],
    [
      'export const bad = () => Response.json({ error: "bad" }, { status: 400 });\n',
      "export const badNoInit = () => Response.json({ ok: true });\n",
      'export const badHeader = () => new Response("nope", { status: 400, headers: { "Content-Type": "text/plain" } });\n',
      "const headers = {};\nexport const bad = () => Response.json({ ok: true }, { headers });\n",
      'const init = { status: 400 };\nexport const bad = () => Response.json({ error: "bad" }, init);\n',
      'const init = { headers: { "Content-Type": "text/plain" } };\nexport const bad = () => new Response("nope", init);\n',
      'const headers = new Headers({ "Content-Type": "text/plain" });\nexport const bad = () => new Response("nope", { headers });\n',
      'export const bad = () => new Response("nope", { headers: new Headers() });\n',
      'const JSON_TYPE = { "Content-Type": "application/json" };\nexport const bad = () => Response.json({ ok: true }, { headers: { ...JSON_TYPE } });\n',
      'const base = { status: 400 };\nexport const bad = () => Response.json({ error: "bad" }, { ...base });\n',
    ],
    [`${CACHE_CONTROL} API responses must set an explicit Cache-Control header`],
    { only: rule(CACHE_CONTROL) },
  ),
  ...probes(
    ENDPOINT,
    [
      'export const good = () => Response.json({ error: "bad" }, { status: 400, headers: { "Cache-Control": "no-store" } });\n',
      'const headers = { "Cache-Control": "no-store" };\nexport const good = () => Response.json({ ok: true }, { headers });\n',
      'const init = { status: 400, headers: { "cache-control": "no-store" } };\nexport const good = () => Response.json({ error: "bad" }, init);\n',
      'const NO_STORE = { "Cache-Control": "no-store" };\nexport const good = () => Response.json({ ok: true }, { headers: { ...NO_STORE, "Content-Type": "application/json" } });\n',
      'const headers = new Headers({ "Cache-Control": "no-store" });\nexport const good = () => new Response("ok", { headers });\n',
      'const headers = new Headers();\nheaders.set("Cache-Control", "no-store");\nexport const good = () => new Response("ok", { headers });\n',
      "export const good = (init: ResponseInit) => Response.json({ ok: true }, init);\n",
    ],
    [],
    { only: rule(CACHE_CONTROL) },
  ),
  ...probes("src/db/helper.ts", ["export const helper = () => Response.json({ ok: true });\n"]),
];

// Name a piece before putting it in a query, everywhere lint reads.
const QUERY_FILES = [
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
const namedPieces: Probe[] = [
  ...probes(
    QUERY_FILES,
    [
      "const ids = [1, 2];\nconsole.log(sql`SELECT name FROM card WHERE id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);",
    ],
    ["Name a piece before putting it inside a query"],
  ),
  ...probes(
    QUERY_FILES,
    [
      'const columns = ["name", "set"];\nconsole.log(`SELECT ${[columns[0], columns[1]].join(", ")} FROM card`);\nconsole.log(`SELECT ${columns.map((column) => column.trim()).join(", ")} FROM card`);',
    ],
    ["Name the list before joining it", "Name the list before joining it"],
  ),
  ...probes(QUERY_FILES, [
    'const columns = ["name", "set"];\nconst point = { x: 1, y: 2 };\nconsole.log(`SELECT ${columns.join(", ")} FROM card`);\nconsole.log(sql`SELECT name FROM shop WHERE ${pointSql(point)}`);',
  ]),
];

const groups = {
  "single-owner database boundaries": boundaries,
  "the design-system rules on the site's code": designSystem,
  "the design rules outtrue lacks": designGaps,
  "exports from a page, a layout or a test file": exportsOf,
  "requests, transports, commands and staging": requests,
  "src's other fences": srcFences,
  "naming a piece before putting it in a query": namedPieces,
};
const all = Object.values(groups).flat();
const results = await lintAs(all);
const found = new Map(all.map((probe, n) => [probe, results[n]!]));

for (const [name, group] of Object.entries(groups)) {
  describe(name, () => {
    it.each(group)("$verdict $path: $code", (probe) => {
      const findings = found
        .get(probe)!
        .filter(({ rule }) => probe.only?.test(rule) ?? true)
        .map(({ rule, text }) => `${rule} ${text}`);
      expect(findings).toEqual(
        probe.finds.map((piece) =>
          typeof piece === "string" ? expect.stringContaining(piece) : expect.stringMatching(piece),
        ),
      );
    });
  });
}

it("names in its tooltip probes only controls that src/components/ui exports", () => {
  const exported = [button, command, dialog, input, inputGroup, popover, textarea];
  for (const [name] of controlsInTooltip.filter(([name]) => /^[A-Z]/.test(name) && name !== "Link"))
    expect(
      exported.some((parts) => name in parts),
      name,
    ).toBe(true);
});
