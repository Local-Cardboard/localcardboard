# Components

Every component in the design system, by what it is for. Read this list before you decide that a component doesn't exist. Change a component's row in the same change as the component. Each file in `src/components/ui/` has exactly one row, which ends with its import path. `test/server-render.test.tsx` fails when a file has no row of its own or a row's path names no file, and lint (`design-system/index-in-sync`) reports the same at lint time.

Every component here is a primitive: one of shadcn's components, copied into `src/components/ui/` with `npx shadcn add <name>`. There are no composites yet. The rules for using them are in the `design-system` skill (`.claude/skills/design-system/SKILL.md`). One complete assembly of each component is its entry in `COMPONENTS` in `test/server-render.test.tsx`.

Four rows also name parts with no look of their own, which only the prototypes use: the Home screen prototype (`/prototypes/landing`) and the search palette variants beside it (`/prototypes/palette-variants`). They draw their look from `src/app/prototypes/prototype.css` (which only those two pages load) and `src/app/prototypes/palette-variants/variants.css` (LCB-270). Every screen outside `src/app/prototypes/` uses the styled parts, and lint (`design-system/no-deprecated`) refuses the others there.

## Actions

- Button: runs an action. Its `variant` is `default`, `outline`, `secondary`, `ghost`, `destructive` or `link`, and its `size` is `default`, `xs`, `sm`, `lg` or one of the `icon` sizes. The `default` look carries the `shadow-primary-action` edge. For the prototypes only, `ButtonBase` in `src/components/ui/button.tsx` is the same button with no look. `@/components/ui/button`

## Text entry

- Input: one line of text. Use InputGroup when the field holds an icon, text or a button inside its border, and Textarea for several lines. `@/components/ui/input`
- Textarea: several lines of text, such as a deck list. Use Input for one line. `@/components/ui/textarea`
- InputGroup: a field with an icon, text or a button inside its border, built from `InputGroupInput` or `InputGroupTextarea` and `InputGroupAddon`. Use Input for a field with nothing inside it. `@/components/ui/input-group`
- Combobox: a field that sets a value the player picks from a list they filter by typing, shown in a popup under the field. Use it whenever the player is picking a value, even when picking is the screen's whole task. Use Command for a list of results or actions the player moves through by keyboard. `@/components/ui/combobox`

## Lists

- Command: a search field over a list of results or actions that it filters, built on cmdk and moved through by keyboard. The search palette is built on it. `CommandDialog` opens one in a dialog. Use Combobox when the player is picking a value for a field. For the prototypes only, `CommandRoot`, `CommandField`, `CommandItems`, `CommandSection` and `CommandRow` in `src/components/ui/command.tsx` are the cmdk parts with no look, in place of `Command`, `CommandInput`, `CommandList`, `CommandGroup` and `CommandItem`. `@/components/ui/command`
- Item: one row of a list, with media, a title, a description and actions, grouped by `ItemGroup`. Inside a Combobox or a Command, use `ComboboxItem` or `CommandItem`. `@/components/ui/item`

## Overlays

- Dialog: a window over a scrim. It is modal by default, so it keeps focus until the player closes it. Use Drawer for a panel that slides in from an edge, and Popover for a panel that stays beside its trigger. Give every dialog a `DialogTitle`, with `className="sr-only"` when it shouldn't show. For the prototypes only, `DialogBackdrop` and `DialogPopup` in `src/components/ui/dialog.tsx` are the Base UI parts with no look. Their styled replacement is one `DialogContent`, which renders its own portal and `DialogOverlay`, so never add a backdrop beside it. `@/components/ui/dialog`
- Drawer: a panel that slides in from an edge of the screen and closes with a swipe. Use Dialog for a centred window. `@/components/ui/drawer`
- Popover: a panel anchored to its trigger that can hold controls. It opens on a click, or on hover with `openOnHover` on `PopoverTrigger`. Use Tooltip for a short label, and Dialog when the task needs the player's whole attention. For the prototypes only, `PopoverPortal`, `PopoverPositioner` and `PopoverPopup` in `src/components/ui/popover.tsx` are the Base UI parts with no look. Their styled replacement is one `PopoverContent`, which renders its own portal and positioner. `@/components/ui/popover`
- Tooltip: a short label shown on hover or keyboard focus, with no controls inside. `TooltipProvider` around a group of tooltips gives them one opening delay, 0 by default here. Use Popover when the player clicks something inside the panel. `@/components/ui/tooltip`

## States

- Empty: what a screen or a list shows when it has nothing, with an icon, a title, a description and actions. Inside a Combobox or a Command, use `ComboboxEmpty` or `CommandEmpty`. `@/components/ui/empty`
- Skeleton: a placeholder block in the place of content that is loading. `@/components/ui/skeleton`

## Layout and text

- AspectRatio: keeps what it holds at the width-to-height ratio the page passes as `ratio`, such as a 16 / 9 photo of a shop. Never for a card image: the box that holds one takes the `aspect-card` class, or `aspect-ratio: var(--card-aspect-ratio)` in CSS, so the card's shape is never typed in. `@/components/ui/aspect-ratio`
- Separator: a horizontal or vertical hairline between groups. `@/components/ui/separator`
- Kbd: a keyboard key in text, such as a shortcut hint, drawn as a keycap (`shadow-kbd`) that lies flat inside a tooltip. Its `size` is `default`, a 12 px placeholder (`tracking-kbd`), or `palette`, the search palette's `label-sm` type role (13 / 16 px), for a key inside the search palette. `KbdGroup` joins the keys of one shortcut. `@/components/ui/kbd`
