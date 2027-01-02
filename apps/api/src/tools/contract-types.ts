import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { deckRequest, deckSubmissionHeaders, placesRequest, RESPONSES } from "@/lib/contract";

export const PUBLISHED = fileURLToPath(
  new URL("../../../../docs/api/contract.ts", import.meta.url),
);

interface JsonSchema {
  $ref?: string;
  $defs?: Record<string, JsonSchema>;
  description?: string;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  const?: unknown;
  enum?: unknown[];
  type?: string | string[];
  items?: JsonSchema;
  prefixItems?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  propertyNames?: JsonSchema;
  additionalProperties?: JsonSchema | boolean;
}

const nameOf = (ref: string) => ref.replace("#/$defs/", "");
const grouped = (type: string) => (type.includes(" | ") ? `(${type})` : type);
const comment = (text: string | undefined, pad: string) => (text ? `${pad}/** ${text} */\n` : "");

function typeOf(schema: JsonSchema, depth: number): string {
  const pad = "  ".repeat(depth + 1);
  if (schema.$ref) return nameOf(schema.$ref);
  const members = schema.anyOf ?? schema.oneOf;
  if (members) return members.map((member) => typeOf(member, depth)).join(" | ");
  if ("const" in schema) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  if (Array.isArray(schema.type)) {
    return schema.type.map((type) => typeOf({ ...schema, type }, depth)).join(" | ");
  }
  if (schema.type === "null") return "null";
  if (schema.type === "string" || schema.type === "boolean") return schema.type;
  if (schema.type === "integer" || schema.type === "number") return "number";
  if (schema.type === "array") {
    if (!schema.prefixItems) return `${grouped(typeOf(schema.items!, depth))}[]`;
    const fixed = schema.prefixItems.map((item) => typeOf(item, depth));
    const rest = schema.items ? [`...${grouped(typeOf(schema.items, depth))}[]`] : [];
    const items = [...fixed, ...rest].join(", ");
    return `[${items}]`;
  }
  if (schema.type !== "object") throw new Error(`no TypeScript for ${JSON.stringify(schema)}`);
  const { additionalProperties: values, properties } = schema;
  if (!properties) {
    const value = typeof values === "object" ? typeOf(values, depth) : "unknown";
    const keys = schema.propertyNames;
    return keys ? `Partial<Record<${typeOf(keys, depth)}, ${value}>>` : `Record<string, ${value}>`;
  }
  const required = new Set(schema.required);
  // Without quotes, a name that starts with a digit is unreadable (1a) or another name (1e3).
  const fields = Object.entries(properties).map(
    ([key, value]) =>
      `${comment(value.description, pad)}${pad}${/^[A-Za-z_]\w*$/.test(key) ? key : JSON.stringify(key)}${required.has(key) ? "" : "?"}: ${typeOf(value, depth + 1)};`,
  );
  return `{\n${fields.join("\n")}\n${"  ".repeat(depth)}}`;
}

function declaration(id: string, schema: JsonSchema): string {
  const type = typeOf(schema, 0);
  const isInterface = type.startsWith("{") && !type.includes("\n} | ");
  const body = isInterface ? `export interface ${id} ${type}` : `export type ${id} = ${type};`;
  return `${comment(schema.description, "")}${body}`;
}

const ROUTE_SUMMARIES: Record<keyof typeof RESPONSES, string> = {
  "GET /api/suggest": "Suggest card names as the player types.",
  "GET /api/search": "Search for cards and the shops that have them.",
  "GET /api/cards/{cardKey}": "Get a card, or check a shop's price for it.",
  "GET /api/cards/{cardKey}/printings": "List a card's printings, one page at a time.",
  "GET /api/printings/{printingId}": "Get one printing of a card.",
  "GET /api/shops": "List shops with their hours and events.",
  "POST /api/places": "Look up a city or ZIP code.",
  "GET /api/go": "Redirect to a shop's website. Only its refusals have a JSON body.",
  "POST /api/deck": "Check which shops have the cards in a deck.",
};

/** Returns the source of docs/api/contract.ts, generated from the response schemas. */
export function contractTypes(): string {
  const defs: Record<string, JsonSchema> = {};
  const named = (schema: z.ZodType): string => {
    const json = z.toJSONSchema(schema) as JsonSchema;
    // Keep StockCoverage in its published position beside PrintingSummary on the card route.
    if (json.$defs?.SearchFound) delete json.$defs.StockCoverage;
    Object.assign(defs, json.$defs);
    if (!json.$ref) throw new Error("every published reply needs a name");
    return nameOf(json.$ref);
  };
  const routes = Object.entries(RESPONSES).map(([route, replies]) => {
    const statuses = Object.entries(replies).map(
      ([status, schema]) => `    ${status}: ${named(schema)};`,
    );
    const summary = comment(ROUTE_SUMMARIES[route as keyof typeof RESPONSES], "  ");
    return `${summary}  ${JSON.stringify(route)}: {\n${statuses.join("\n")}\n  };`;
  });
  named(deckRequest);
  named(deckSubmissionHeaders);
  named(placesRequest);
  const types = Object.entries(defs).map(([id, schema]) => declaration(id, schema));
  return `// Generated by \`npm run contract:types\` from src/lib/contract.ts. Do not edit.
// Types for the Local Cardboard player API. This file has no imports, so you can copy it into
// your project as it is. See README.md in this folder for the API guide.

${types.join("\n\n")}

/** Every JSON response, by route and HTTP status. */
export interface Responses {
${routes.join("\n")}
}

/** Any response a route can return, such as Reply<"GET /api/search">. Check \`ok\` first. */
export type Reply<Route extends keyof Responses> = Route extends unknown
  ? Responses[Route][keyof Responses[Route]]
  : never;
`;
}

function refusalsIn(schema: unknown): string[] {
  if (typeof schema !== "object" || schema === null) return [];
  const { properties } = schema as {
    properties?: { refusal?: { const?: string; enum?: string[] } };
  };
  const { const: one, enum: several = [] } = properties?.refusal ?? {};
  return [...(one ? [one] : []), ...several, ...Object.values(schema).flatMap(refusalsIn)];
}

export function apiReference(): string {
  const rows = new Map<string, Set<string>>();
  for (const [route, replies] of Object.entries(RESPONSES)) {
    for (const [status, schema] of Object.entries<z.ZodType>(replies)) {
      for (const refusal of refusalsIn(z.toJSONSchema(schema))) {
        const key = `| ${status} | \`${refusal}\` |`;
        const routes = rows.get(key) ?? new Set<string>();
        routes.add(`\`${route}\``);
        rows.set(key, routes);
      }
    }
  }
  const paths = Object.entries(ROUTE_SUMMARIES).map(
    ([route, summary]) => `| \`${route}\` | ${summary} |`,
  );
  const refusals = [...rows.keys()].sort().map((key) => {
    const routes = [...rows.get(key)!].join(", ");
    return `${key} ${routes} |`;
  });
  const retry = RESPONSES["POST /api/deck"][503].description;
  if (!retry) throw new Error("Missing deck retry policy");
  return `<!-- Generated by npm run contract:types -->
# Local Cardboard player API

[Types](contract.ts) · [Example client](card-trip.ts)

| Route | Purpose |
| --- | --- |
${paths.join("\n")}

## Refusals

| HTTP | Refusal | Routes |
| --- | --- | --- |
${refusals.join("\n")}

## DeckNotNow

${retry}
`;
}

if (import.meta.main) {
  for (const [file, text] of [
    [PUBLISHED, contractTypes()],
    [fileURLToPath(new URL("../../../../docs/api/README.md", import.meta.url)), apiReference()],
  ] as const) {
    if (process.argv.includes("--check")) {
      if (readFileSync(file, "utf8") !== text) {
        console.error(`${file} is out of date. Run npm run contract:types`);
        process.exitCode = 1;
      }
    } else {
      writeFileSync(file, text);
    }
  }
}
