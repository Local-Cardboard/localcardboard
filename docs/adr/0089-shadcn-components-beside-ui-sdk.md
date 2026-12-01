# Use one theme across shadcn and ui-sdk

The site takes components from shadcn first and uses ui-sdk for components shadcn lacks. Both libraries style parts with the same slot names, so ui-sdk components start unstyled and use the shadcn theme. Importing both default styles changed the size and appearance of shadcn controls.
