# Enforce component boundaries with design-system lint

The design system uses primitives, composites and a component index that agents must follow. Outtrue can check that structure without a separate contract for each component, and a few local rules cover gaps found in the comparison. Running it beside the former shadcn linter would report the same violation twice.
