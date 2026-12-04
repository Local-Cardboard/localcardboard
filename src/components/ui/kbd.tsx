import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/cn";

const kbdVariants = cva(
  "pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center gap-1 rounded-sm bg-muted px-1 font-sans text-muted-foreground shadow-kbd select-none in-data-[slot=tooltip-content]:bg-background/20 in-data-[slot=tooltip-content]:text-background in-data-[slot=tooltip-content]:shadow-none dark:in-data-[slot=tooltip-content]:bg-background/10 [&_svg:not([class*='size-'])]:size-3",
  {
    variants: {
      size: {
        // A placeholder: type sizes outside the search palette are Not decided (DESIGN.md).
        default: "text-xs leading-4 font-medium tracking-kbd",
        // A keycap in the search palette, in its label-sm type role (13 / 16 px).
        palette: "text-palette-label-sm",
      },
    },
    defaultVariants: {
      size: "default",
    },
  },
);

function Kbd({
  className,
  size = "default",
  ...props
}: React.ComponentProps<"kbd"> & VariantProps<typeof kbdVariants>) {
  return (
    <kbd
      data-slot="kbd"
      data-size={size}
      className={cn(kbdVariants({ size }), className)}
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <kbd
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  );
}

export { Kbd, KbdGroup };
