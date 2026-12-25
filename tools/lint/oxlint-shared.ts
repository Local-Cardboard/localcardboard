// Shared helpers and AST rules for root oxlint.config.ts and apps/web/oxlint.config.ts.

export type Selector = { selector: string; message: string };

export type ImportBans = {
  paths: { name: string; importNames?: string[]; message: string }[];
  patterns: { group: string[]; allowTypeImports?: boolean; message: string }[];
};

// Each rule named in a list, at one level.
export const at = (level: "error" | "warn", rules: string) =>
  Object.fromEntries(
    rules
      .trim()
      .split(/\s+/)
      .map((rule) => [rule, level]),
  );

const nestedSql: Selector = {
  selector:
    "TaggedTemplateExpression[tag.name='sql'] > TemplateLiteral > CallExpression CallExpression",
  message:
    "Name a piece before putting it inside a query: build the value list or condition as a const first.",
};

const joinedInPlace: Selector = {
  selector:
    "TemplateLiteral > CallExpression[callee.property.name='join'][callee.object.type!='Identifier'][callee.object.type!='MemberExpression']",
  message: "Name the list before joining it inside a template literal: build it as a const first.",
};

export const computedImport: Selector = {
  selector: "ImportExpression[source.type!='Literal']",
  message: "Import a module by its name written out, so lint can check what it is.",
};

// local/restricted-syntax's option for a file, as an override's option replaces the
// option of an override before it.
export const syntax = (...more: Selector[]): ["error", ...Selector[]] => [
  "error",
  nestedSql,
  joinedInPlace,
  ...more,
];

// One no-restricted-imports rule from several bans, as an override's option replaces the
// option of an override before it.
export const restrictedImports = (...bans: ImportBans[]): ["error", ImportBans] => [
  "error",
  {
    paths: bans.flatMap((ban) => ban.paths),
    patterns: bans.flatMap((ban) => ban.patterns),
  },
];

// What Next reads from a page or layout besides its default export
// (node_modules/next/dist/docs/01-app/03-api-reference: metadata, generate-viewport,
// generate-static-params, route-segment-config). Knip leaves those files' exports
// alone, so anything else exported there is unused and stays unreported.
const NEXT_EXPORTS =
  "metadata|generateMetadata|viewport|generateViewport|generateStaticParams|dynamic|dynamicParams|revalidate|fetchCache|runtime|preferredRegion|maxDuration|ensureStatic|prefetch|instant";

export const pageExports: Selector[] = [
  "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator > Identifier.id",
  "ExportNamedDeclaration > :matches(FunctionDeclaration, ClassDeclaration, TSTypeAliasDeclaration, TSInterfaceDeclaration, TSEnumDeclaration) > Identifier.id",
  "ExportNamedDeclaration > ExportSpecifier > Identifier.exported",
]
  .map((path) => `${path}[name!=/^(default|${NEXT_EXPORTS})$/]`)
  .concat(
    "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator > :matches(ObjectPattern, ArrayPattern).id",
    "ExportAllDeclaration",
  )
  .map((selector) => ({
    selector,
    message:
      "A page or layout exports only what Next reads; move anything else to a module of its own.",
  }));

// Knip leaves a test file's exports alone too: a shared helper goes in a module the
// tests import, where Knip checks it.
export const testExports: Selector = {
  selector: "ExportNamedDeclaration, ExportDefaultDeclaration, ExportAllDeclaration",
  message: "A test file exports nothing; put a shared helper in a module of its own.",
};
