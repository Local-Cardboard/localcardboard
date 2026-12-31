import { Button } from "../../components/ui/button";
import { buttonMeta } from "../../components/ui/button.meta";
import { Cell, Component } from "./cell";

const variants = ["primary", "secondary", "quiet"] as const;

export function Buttons() {
  return (
    <Component meta={buttonMeta}>
      <div className="grid gap-6 md:grid-cols-2">
        {variants.map((variant) => (
          <Cell key={variant} label={`${variant}: short, at its longest, disabled`}>
            <div className="flex flex-wrap gap-3">
              <Button variant={variant}>Close</Button>
              <Button variant={variant}>Search the shops nearby</Button>
              <Button variant={variant} disabled>
                Search
              </Button>
            </div>
          </Cell>
        ))}
      </div>
    </Component>
  );
}
