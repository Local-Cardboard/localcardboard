import { readdirSync, readFileSync } from "node:fs";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import HomeScreen from "@/app/page";
import { AspectRatio } from "@/components/ui/aspect-ratio";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ariaProblems } from "./aria-rules";

type Drawn = { tag: string; text: string } & Record<string, string>;

// React's server markup quotes every attribute value and escapes text, so one pattern reads
// each opening tag and the text after it.
const OPENING_TAG = /<([a-z][a-z0-9]*)((?:\s[^\s=/>]+(?:="[^"]*")?)*)\s*\/?>([^<]*)/g;
const ATTRIBUTE = /\s([^\s=/>]+)(?:="([^"]*)")?/g;

function draw(scene: ReactElement): Drawn[] {
  const html = renderToStaticMarkup(scene);
  // Four of axe's rules (test/aria-rules.ts), on every scene drawn here. They only warn for
  // now: ci.yml's ARIA rules step sets ARIA_RULES, and its failure leaves the job green.
  if (process.env.ARIA_RULES) expect(ariaProblems(html)).toEqual([]);
  return [...html.matchAll(OPENING_TAG)].map(([, tag = "", attributes = "", text = ""]) => {
    const pairs = [...attributes.matchAll(ATTRIBUTE)].map(([, name = "", value = ""]) => [
      name,
      value,
    ]);
    return { ...Object.fromEntries(pairs), tag, text };
  });
}

function only(page: Drawn[], wanted: Record<string, string | undefined>): Drawn {
  const matches = page.filter((element) =>
    Object.entries(wanted).every(([name, value]) => element[name] === value),
  );
  expect(matches, JSON.stringify(wanted)).toHaveLength(1);
  return matches[0] as Drawn;
}

describe("the home screen", () => {
  it("draws a main landmark and the site's name as its one heading", () => {
    const page = draw(<HomeScreen />);
    expect(page.filter(({ tag }) => tag === "main")).toHaveLength(1);
    expect(page.filter(({ tag }) => /^h[1-6]$/.test(tag))).toEqual([
      expect.objectContaining({ tag: "h1", text: "Local Cardboard" }),
    ]);
  });
});

const COMPONENTS: Record<
  string,
  { draws: string; scene: ReactElement; check: (page: Drawn[]) => void }
> = {
  "aspect-ratio": {
    draws: "a box that keeps a wide shape around what it holds",
    scene: (
      <AspectRatio ratio={16 / 9}>
        <span>Shop front</span>
      </AspectRatio>
    ),
    check: (page) => {
      expect(page).toEqual([
        expect.objectContaining({ tag: "div", style: `--ratio:${16 / 9}` }),
        expect.objectContaining({ tag: "span", text: "Shop front" }),
      ]);
    },
  },
  button: {
    draws: "buttons that submit only when asked to, and a disabled one",
    scene: (
      <>
        <Button>Search</Button>
        <Button type="submit">Check deck</Button>
        <Button disabled>Clear</Button>
      </>
    ),
    check: (page) => {
      expect(page).toEqual([
        expect.objectContaining({ tag: "button", type: "button", text: "Search" }),
        expect.objectContaining({ tag: "button", type: "submit", text: "Check deck" }),
        expect.objectContaining({ tag: "button", disabled: "", text: "Clear" }),
      ]);
      expect(page[0]).not.toHaveProperty("disabled");
    },
  },
  combobox: {
    draws: "one named combobox input and a separate button for its list",
    scene: (
      <Combobox items={["Sol Ring", "Arcane Signet"]}>
        <ComboboxInput aria-label="Card name" placeholder="Sol Ring" />
        <ComboboxContent>
          <ComboboxEmpty>No cards found</ComboboxEmpty>
          <ComboboxList>
            {(name: string) => (
              <ComboboxItem key={name} value={name}>
                {name}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    ),
    check: (page) => {
      const input = only(page, { role: "combobox" });
      expect(input).toMatchObject({
        tag: "input",
        "aria-label": "Card name",
        role: "combobox",
        "aria-haspopup": "listbox",
        "aria-autocomplete": "list",
        "aria-expanded": "false",
      });
      expect(input.id).toBeTruthy();
      expect(only(page, { id: input.id })).toBe(input);
      expect(only(page, { tag: "button" })).toMatchObject({
        "aria-label": "Toggle options",
        "aria-haspopup": "listbox",
        "aria-expanded": "false",
        tabindex: "-1",
      });
    },
  },
  command: {
    draws: "a named text box that controls a list of options under a group heading",
    scene: (
      <Command label="Cards">
        <CommandInput placeholder="Card name" />
        <CommandList>
          <CommandEmpty>No cards found</CommandEmpty>
          <CommandGroup heading="Recently viewed">
            <CommandItem>Sol Ring</CommandItem>
            <CommandItem disabled>Arcane Signet</CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    ),
    check: (page) => {
      const input = only(page, { tag: "input", role: "combobox" });
      expect(only(page, { id: input["aria-labelledby"] }).text).toBe("Cards");
      expect(only(page, { id: input["aria-controls"] })).toMatchObject({ role: "listbox" });
      const group = page.find((element) => element.role === "group" && element["aria-labelledby"]);
      expect(only(page, { id: group?.["aria-labelledby"] }).text).toBe("Recently viewed");
      expect(page.filter(({ role }) => role === "option")).toEqual([
        expect.objectContaining({ text: "Sol Ring", "aria-disabled": "false" }),
        expect.objectContaining({ text: "Arcane Signet", "aria-disabled": "true" }),
      ]);
    },
  },
  dialog: {
    draws: "only the button that opens it while closed",
    scene: (
      <Dialog>
        <DialogTrigger render={<Button />}>Advanced search</DialogTrigger>
        <DialogContent>
          <DialogTitle>Advanced search</DialogTitle>
          <DialogDescription>Pick what the search bar finds.</DialogDescription>
        </DialogContent>
      </Dialog>
    ),
    check: (page) => {
      expect(page).toEqual([
        expect.objectContaining({
          tag: "button",
          "aria-haspopup": "dialog",
          "aria-expanded": "false",
          text: "Advanced search",
        }),
      ]);
    },
  },
  drawer: {
    draws: "only the button that opens it while closed",
    scene: (
      <Drawer>
        <DrawerTrigger render={<Button />}>Search area</DrawerTrigger>
        <DrawerContent>
          <DrawerTitle>Search area</DrawerTitle>
          <DrawerDescription>Only shops inside it count.</DrawerDescription>
        </DrawerContent>
      </Drawer>
    ),
    check: (page) => {
      expect(page).toEqual([
        expect.objectContaining({
          tag: "button",
          "aria-haspopup": "dialog",
          "aria-expanded": "false",
          text: "Search area",
        }),
      ]);
    },
  },
  empty: {
    draws: "its title, description and action in reading order",
    scene: (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No shop has this card in stock</EmptyTitle>
          <EmptyDescription>Try a larger search area.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button>Change the search area</Button>
        </EmptyContent>
      </Empty>
    ),
    check: (page) => {
      expect(page.map(({ text }) => text).filter(Boolean)).toEqual([
        "No shop has this card in stock",
        "Try a larger search area.",
        "Change the search area",
      ]);
    },
  },
  "input-group": {
    draws: "a group holding a named text box and a button that never submits the form",
    scene: (
      <InputGroup>
        <InputGroupInput aria-label="Card name" />
        <InputGroupAddon align="inline-end">
          <InputGroupButton>Clear</InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    ),
    check: (page) => {
      expect(page[0]).toMatchObject({ role: "group" });
      expect(only(page, { tag: "input" })).toMatchObject({ "aria-label": "Card name" });
      expect(only(page, { tag: "button" })).toMatchObject({ type: "button", text: "Clear" });
    },
  },
  input: {
    draws: "a text box with the type, name, value and invalid state it is given",
    scene: <Input type="search" aria-label="Card name" aria-invalid defaultValue="Sol Ring" />,
    check: (page) => {
      expect(page).toEqual([
        expect.objectContaining({
          tag: "input",
          type: "search",
          "aria-label": "Card name",
          "aria-invalid": "true",
          value: "Sol Ring",
        }),
      ]);
    },
  },
  item: {
    draws: "a list item containing a link to a shop",
    scene: (
      <ItemGroup>
        <Item render={<a href="/shops/test-downtown-games" />}>
          <ItemContent>
            <ItemTitle>Test Downtown Games</ItemTitle>
            <ItemDescription>3 copies in stock</ItemDescription>
          </ItemContent>
        </Item>
        <ItemSeparator />
        <Item>Test Midtown Games</Item>
      </ItemGroup>
    ),
    check: (page) => {
      expect(page[0]).toMatchObject({ role: "list" });
      const entries = page.filter(({ role }) => role === "listitem");
      expect(entries).toHaveLength(2);
      const link = only(page, { tag: "a" });
      expect(page[page.indexOf(link) - 1]).toBe(entries[0]);
      expect(link).toMatchObject({ href: "/shops/test-downtown-games" });
      expect(link).not.toHaveProperty("role");
      expect(only(page, { role: "separator" })).toHaveProperty("aria-hidden", "true");
      expect(page.map(({ text }) => text).filter(Boolean)).toEqual([
        "Test Downtown Games",
        "3 copies in stock",
        "Test Midtown Games",
      ]);
    },
  },
  kbd: {
    draws: "each key of a shortcut as a key, and a search palette key in its type role",
    scene: (
      <>
        <KbdGroup>
          <Kbd>Ctrl</Kbd>
          <Kbd>K</Kbd>
        </KbdGroup>
        <Kbd size="palette">Esc</Kbd>
      </>
    ),
    check: (page) => {
      const keys = page.filter(({ text }) => text);
      expect(keys).toEqual([
        expect.objectContaining({ tag: "kbd", text: "Ctrl", "data-size": "default" }),
        expect.objectContaining({ tag: "kbd", text: "K", "data-size": "default" }),
        expect.objectContaining({ tag: "kbd", text: "Esc", "data-size": "palette" }),
      ]);
      const type = (key: Drawn | undefined) =>
        key?.class
          ?.split(" ")
          .filter((name) =>
            /^(text-(xs|sm|base|palette-.+)|leading-|font-medium|tracking-)/.test(name),
          );
      expect(type(keys[0])).toEqual(["text-xs", "leading-4", "font-medium", "tracking-kbd"]);
      expect(type(keys[2])).toEqual(["text-palette-label-sm"]);
    },
  },
  popover: {
    draws: "only the button that opens it while closed",
    scene: (
      <Popover>
        <PopoverTrigger render={<Button />}>Search area</PopoverTrigger>
        <PopoverContent>
          <PopoverTitle>Search area</PopoverTitle>
          <PopoverDescription>Only shops inside it count.</PopoverDescription>
        </PopoverContent>
      </Popover>
    ),
    check: (page) => {
      expect(page).toEqual([
        expect.objectContaining({
          tag: "button",
          "aria-haspopup": "dialog",
          "aria-expanded": "false",
          text: "Search area",
        }),
      ]);
    },
  },
  separator: {
    draws: "separators that say which way they run",
    scene: (
      <>
        <Separator />
        <Separator orientation="vertical" />
      </>
    ),
    check: (page) => {
      expect(page).toEqual([
        expect.objectContaining({ role: "separator", "aria-orientation": "horizontal" }),
        expect.objectContaining({ role: "separator", "aria-orientation": "vertical" }),
      ]);
    },
  },
  skeleton: {
    draws:
      "an empty placeholder at the size the page gives it, pulsing only when motion is allowed",
    scene: <Skeleton className="h-4 w-24" />,
    check: (page) => {
      expect(page).toEqual([expect.objectContaining({ text: "" })]);
      const classes = only(page, {}).class?.split(" ");
      expect(classes).toEqual(expect.arrayContaining(["h-4", "w-24", "motion-safe:animate-pulse"]));
      expect(classes).not.toContain("animate-pulse");
    },
  },
  textarea: {
    draws: "a named text area holding the text it starts with",
    scene: <Textarea aria-label="Deck list" defaultValue="1 Sol Ring" />,
    check: (page) => {
      expect(page).toEqual([
        expect.objectContaining({ tag: "textarea", "aria-label": "Deck list", text: "1 Sol Ring" }),
      ]);
    },
  },
  tooltip: {
    draws: "only the button that opens it while closed",
    scene: (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger render={<Button />}>Advanced search</TooltipTrigger>
          <TooltipContent>Pick colours, format or price</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    ),
    check: (page) => {
      expect(page).toEqual([
        expect.objectContaining({
          tag: "button",
          type: "button",
          text: "Advanced search",
        }),
      ]);
    },
  },
};

describe("each ready-made component", () => {
  const files = readdirSync(new URL("../src/components/ui", import.meta.url)).map((file) =>
    file.replace(/\.tsx$/, ""),
  );

  it("has a drawing here for every file in src/components/ui", () => {
    expect(Object.keys(COMPONENTS).sort()).toEqual(files.toSorted());
  });

  it("names each file in kebab case, and each component it exports in PascalCase", async () => {
    const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
    const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
    const NOT_COMPONENT = /^use[A-Z][A-Za-z0-9]*$|^[a-z][A-Za-z0-9]*Variants$/;
    expect(files.filter((file) => !KEBAB.test(file))).toEqual([]);
    const misnamed: string[] = [];
    for (const file of files) {
      const exported = Object.keys(await import(`../src/components/ui/${file}.tsx`));
      expect(exported.length, file).toBeGreaterThan(0);
      misnamed.push(
        ...exported
          .filter((name) => !PASCAL.test(name) && !NOT_COMPONENT.test(name))
          .map((name) => `${file}: ${name}`),
      );
    }
    expect(misnamed).toEqual([]);
    expect(["input-group", "inputGroup", "Input_Group"].filter((name) => KEBAB.test(name))).toEqual(
      ["input-group"],
    );
    expect(
      ["Button", "buttonVariants", "useButton", "button", "Button_Base", "draw"].filter(
        (name) => PASCAL.test(name) || NOT_COMPONENT.test(name),
      ),
    ).toEqual(["Button", "buttonVariants", "useButton"]);
  });

  // outtrue's index-in-sync counts a file named anywhere in the index, and checks only
  // the last part of a row's path, so a row can go or name a wrong folder unseen.
  it("has a row of its own in src/components/INDEX.md, ending with its import path", () => {
    const index = readFileSync(new URL("../src/components/INDEX.md", import.meta.url), "utf8");
    const rows = index.split("\n").filter((line) => /^- \w+: /.test(line));
    expect(rows.map((row) => /`([^`]+)`$/.exec(row)?.[1]).sort()).toEqual(
      files.map((file) => `@/components/ui/${file}`).sort(),
    );
  });

  const drawings = Object.entries(COMPONENTS).map(([file, drawing]) => ({ file, ...drawing }));
  it.each(drawings)("$file draws $draws", ({ scene, check }) => {
    check(draw(scene));
  });
});

it("keeps the closed command dialog out of the page", () => {
  const page = draw(
    <CommandDialog>
      <Command label="Card actions">
        <CommandInput />
        <CommandList>
          <CommandItem>Find Sol Ring</CommandItem>
        </CommandList>
      </Command>
    </CommandDialog>,
  );
  expect(page).toEqual([]);
});

it("gives Input and InputGroupInput field types alone", () => {
  const search = <Input type="search" aria-label="Card name" />;
  expect(only(draw(search), { tag: "input" }).type).toBe("search");
  const rejected = () => [
    // @ts-expect-error A checkbox is a control of its own, not a field input.
    <Input key="foil" type="checkbox" aria-label="Foil only" />,
    // @ts-expect-error A slider is a control of its own, not a field input.
    <InputGroupInput key="distance" type="range" aria-label="Distance" />,
  ];
  expect(typeof rejected).toBe("function");
});
