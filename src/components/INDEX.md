# Components

Every component in the design system, by what it is for. Read this list before you decide that a component doesn't exist, and change a component's row in the same change as the component. Each file in `src/components/ui/` has one row, ending with its import path.

Every component here is a shadcn primitive, copied into `src/components/ui/` with `npx shadcn add <name>`. There are no composites yet. The rules for choosing and using them are in the `design-system` skill (`.claude/skills/design-system/SKILL.md`).

Some files also export parts with no look of their own, such as `ButtonBase` in `src/components/ui/button.tsx`. Only the prototypes in `src/app/prototypes/` use them, styled from `src/app/prototypes/prototype.css`.

## Actions

- Button: runs an action. `@/components/ui/button`

## Text entry

- Input: one line of text. Use InputGroup when the field holds an icon, text or a button inside its border, and Textarea for several lines. `@/components/ui/input`
- Textarea: several lines of text, such as a deck list. Use Input for one line. `@/components/ui/textarea`
- InputGroup: a field with an icon, text or a button inside its border. Use Input for a field with nothing inside it. `@/components/ui/input-group`
- Combobox: a field that sets a value the player picks from a list they filter by typing. Use it whenever the player is picking a value, even when picking is the screen's whole task. Use Command for a list of results or actions the player moves through by keyboard. `@/components/ui/combobox`

## Lists

- Command: a search field over a list of results or actions that it filters, moved through by keyboard. The search palette is built on it. Use Combobox when the player is picking a value for a field. `@/components/ui/command`
- Item: one row of a list, with media, a title, a description and actions. `@/components/ui/item`

## Overlays

- Dialog: a modal window over a scrim that keeps focus until the player closes it. Use Drawer for a panel that slides in from an edge, and Popover for a panel that stays beside its trigger. Give every dialog a `DialogTitle`, hidden with `sr-only` when it shouldn't show. `@/components/ui/dialog`
- Drawer: a panel that slides in from an edge of the screen and closes with a swipe. Use Dialog for a centred window. `@/components/ui/drawer`
- Popover: a panel anchored to its trigger that can hold controls. Use Tooltip for a short label, and Dialog when the task needs the player's whole attention. `@/components/ui/popover`
- Tooltip: a short label shown on hover or keyboard focus. Use Popover when the player clicks something inside the panel. `@/components/ui/tooltip`

## States

- Empty: what a screen or a list shows when it has nothing, with an icon, a title, a description and actions. `@/components/ui/empty`
- Skeleton: a placeholder block in the place of content that is loading. `@/components/ui/skeleton`

## Layout and text

- AspectRatio: keeps what it holds at a width-to-height ratio, such as a 16 / 9 photo of a shop. `@/components/ui/aspect-ratio`
- Separator: a horizontal or vertical hairline between groups. `@/components/ui/separator`
- Kbd: a keyboard key in text, such as a shortcut hint, drawn as a keycap. `KbdGroup` joins the keys of one shortcut. `@/components/ui/kbd`
