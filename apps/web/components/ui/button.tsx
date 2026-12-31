import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";

const buttonClasses = cva(
  "inline-flex h-11 shrink-0 items-center justify-center whitespace-nowrap transition duration-feedback ease-feedback select-none motion-safe:active:not-disabled:scale-98",
  {
    variants: {
      variant: {
        primary:
          "bg-surface-inverse px-4 font-semibold text-content-inverse hover:not-disabled:bg-surface-inverse-hover disabled:bg-surface-sunken disabled:text-content-tertiary",
        secondary:
          "border border-border-strong bg-surface-raised px-4 font-semibold text-content-primary hover:not-disabled:bg-surface-raised-hover disabled:border-border disabled:bg-surface-sunken disabled:text-content-tertiary",
        // Pull it out by 3 where its label should line up with the text around it.
        quiet:
          "gap-1.5 px-3 text-content-primary hover:not-disabled:bg-surface-raised-hover active:not-disabled:bg-surface-raised-hover disabled:text-content-tertiary/50 data-popup-open:bg-surface-raised-hover",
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
  return <ButtonPrimitive className={buttonClasses({ variant, inField, className })} {...props} />;
}
