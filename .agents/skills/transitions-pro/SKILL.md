---
name: transitions-pro
description: Premium transitions.dev recipes — production-ready UI transitions with CSS, React, and TypeScript variants. Use when building modals, panels, cards, image viewers, confetti bursts, and other polished motion.
---

# Transitions Pro

Premium transitions from transitions.dev. Each folder under `recipes/` holds a
transition's variants (`css.md`, `react.md`, `typescript.md`).

## Available transitions
- **card-stack-hover** — `recipes/card-stack-hover/` (css, react, typescript)
- **confetti-burst** — `recipes/confetti-burst/` (css, react, typescript)
- **drag-drop-physics** — `recipes/drag-drop-physics/` (css, react, typescript)
- **get-pro-button** — `recipes/get-pro-button/` (css, react, typescript)
- **gooey-plus-menu** — `recipes/gooey-plus-menu/` (css, react, typescript)
- **icon-morph** — `recipes/icon-morph/` (css, react, typescript)
- **image-gen-placeholder** — `recipes/image-gen-placeholder/` (css, react, typescript)
- **image-open-tilt** — `recipes/image-open-tilt/` (css, react, typescript)
- **organic-shimmer** — `recipes/organic-shimmer/` (css, react, typescript)
- **pro-gradient-text** — `recipes/pro-gradient-text/` (css, react, typescript)
- **smoky-dissolve** — `recipes/smoky-dissolve/` (css, react, typescript)
- **spinner-check-morph** — `recipes/spinner-check-morph/` (css, react, typescript)

## How to apply one
1. Pick the transition that matches the effect the user wants.
2. Open `recipes/<id>/<variant>.md` for the target framework.
3. Paste the snippet and set the documented `--<name>-*` custom properties / hook props.
4. Every recipe already guards `prefers-reduced-motion` — keep that intact.

Run `npx transitions-dev skill` again to refresh these recipes after updates.
