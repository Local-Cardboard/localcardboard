import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/utils";

const buttonClasses = cva(
  "inline-flex h-11 shrink-0 items-center justify-center px-4 font-semibold whitespace-nowrap transition duration-feedback ease-feedback select-none disabled:bg-surface-sunken disabled:text-content-tertiary motion-safe:active:not-disabled:scale-98",
  {
    variants: {
      variant: {
        primary:
          "bg-surface-inverse text-content-inverse hover:not-disabled:bg-surface-inverse-hover",
        secondary:
          "border border-border-strong bg-surface-raised text-content-primary hover:not-disabled:bg-surface-raised-hover disabled:border-border",
      },
      // Inside a field, the focus ring moves into the button so it can't touch the outline.
      inField: { true: "rounded-inner focus-visible:-outline-offset-4", false: "rounded-control" },
    },
    compoundVariants: [
      { variant: "primary", inField: true, className: "focus-visible:outline-content-inverse" },
    ],
  },
);

type ButtonProps = Omit<ButtonPrimitive.Props, "className" | "style"> &
  VariantProps<typeof buttonClasses> & {
    /** Layout only, such as width or alignment. */
    className?: string;
  };

export function Button({ variant = "primary", inField = false, className, ...props }: ButtonProps) {
  return (
    <ButtonPrimitive className={cn(buttonClasses({ variant, inField }), className)} {...props} />
  );
}
