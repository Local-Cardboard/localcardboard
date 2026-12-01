# Components

Every component in the design system, by what it is for. Read this list before you decide that a component doesn't exist. Change a component's line in the same change as the component. Lint (`design-system/index-in-sync`) fails when a file in `src/components/ui/` has no line here, or when a line names a file that is gone.

Every component here is a primitive: one of shadcn's components, copied into `src/components/ui/` with `npx shadcn add <name>`. There are no composites yet. The rules for using them are in the `design-system` skill (`.claude/skills/design-system/SKILL.md`). One complete assembly of each component is its entry in `COMPONENTS` in `test/server-render.test.tsx`.

## Actions

- Button: runs an action. Its `variant` is `default`, `outline`, `secondary`, `ghost`, `destructive` or `link`, and its `size` is `default`, `xs`, `sm`, `lg` or one of the `icon` sizes. `@/components/ui/button`

## Text entry

- Input: one line of text. Use InputGroup when the field holds an icon, text or a button inside its border, and Textarea for several lines. `@/components/ui/input`
- Textarea: several lines of text, such as a deck list. Use Input for one line. `@/components/ui/textarea`
- InputGroup: a field with an icon, text or a button inside its border, built from `InputGroupInput` or `InputGroupTextarea` and `InputGroupAddon`. Use Input for a field with nothing inside it. `@/components/ui/input-group`
- Combobox: a field that picks a value from a list the player filters by typing, shown in a popup under the field. Use Command when finding something is the screen's whole task. `@/components/ui/combobox`

## Lists

- Command: a search field over the list it filters, built on cmdk, for finding by keyboard. The search palette is built on it. `CommandDialog` opens one in a dialog. Use Combobox to pick a value for a form field. `@/components/ui/command`
- Item: one row of a list that doesn't filter, with media, a title, a description and actions, grouped by `ItemGroup`. Inside a Combobox or a Command, use `ComboboxItem` or `CommandItem`. `@/components/ui/item`

## Overlays

- Dialog: a window over a scrim that keeps focus until the player closes it. Use Drawer for a panel that slides in from an edge, and Popover for a panel that stays beside its trigger. `@/components/ui/dialog`
- Drawer: a panel that slides in from an edge of the screen and closes with a swipe. Use Dialog for a centred window. `@/components/ui/drawer`
- Popover: a panel anchored to its trigger, opened by a click, that can hold controls. Use Tooltip for a short label, and Dialog when the task needs the player's whole attention. `@/components/ui/popover`
- Tooltip: a short label shown on hover or keyboard focus, with no controls inside. One `TooltipProvider` wraps the screen. Use Popover when the player clicks something inside the panel. `@/components/ui/tooltip`

## States

- Empty: what a screen or a list shows when it has nothing, with an icon, a title, a description and actions. Inside a Combobox or a Command, use `ComboboxEmpty` or `CommandEmpty`. `@/components/ui/empty`
- Skeleton: a placeholder block in the place of content that is loading. `@/components/ui/skeleton`

## Layout and text

- AspectRatio: keeps what it holds at one width-to-height ratio, such as a card's image. `@/components/ui/aspect-ratio`
- Separator: a horizontal or vertical hairline between groups. `@/components/ui/separator`
- Kbd: a keyboard key in text, such as a shortcut hint. `KbdGroup` joins the keys of one shortcut. `@/components/ui/kbd`

## Unstyled parts, for prototypes only

The Home screen prototype in `src/app/prototypes/` draws its own look from `src/app/prototypes/prototype.css`. So four files export unstyled Base UI or cmdk parts beside their styled ones:

- `ButtonBase` in `src/components/ui/button.tsx`, beside `Button`.
- `CommandRoot`, `CommandField`, `CommandItems`, `CommandSection` and `CommandRow` in `src/components/ui/command.tsx`, beside `Command`, `CommandInput`, `CommandList`, `CommandGroup` and `CommandItem`.
- `DialogBackdrop` and `DialogPopup` in `src/components/ui/dialog.tsx`, beside `DialogOverlay` and `DialogContent`.
- `PopoverPortal`, `PopoverPositioner` and `PopoverPopup` in `src/components/ui/popover.tsx`, beside `PopoverContent`.

Every screen outside `src/app/prototypes/` uses the styled parts.
