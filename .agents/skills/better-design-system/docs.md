# Doc templates

Adapt the paths and names to the project. Keep each file short enough to read in full.

## AGENTS.md index

```md
## Design system

Primitives live in `src/design-system/components`. Composites live in `src/components/<surface>`.
Read `src/design-system/INDEX.md` before building or choosing a component.
Read the `design-system` skill before building any UI.

- Primitives never import composites.
- `className` on a primitive is for placement only.
- No raw hex values. Use a variable from `tokens.css`.
- No arbitrary lengths. Use the spacing scale, 200px is `w-50`.
- Exceptions: `bg-white` and `bg-black`.
```

## Component index

```md
## Actions

- Button: runs an action. `ui/button`
- LinkButton: navigates. `ui/link-button`

## Layout

- Card: groups content on a surface. `ui/card`
- Stat: one number with a label. `ui/stat`

## Forms

- Select: picks one option from a short fixed list. Use Combobox once the list needs search. `ui/select`
- Combobox: picks one option from a long list with search. Use Select for a short fixed list. `ui/combobox`
```
