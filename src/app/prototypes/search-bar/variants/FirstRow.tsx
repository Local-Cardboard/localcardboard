import type { VariantProps } from "../shared";
import { ExprText, Ledger } from "./Ledger";
import { More, Shell } from "./Shell";
import styles from "./panel.module.css";

// "First row": the line is the ledger's first row, written the same way
// ("Type: Creature AND Legendary"), then how many more there are.
export function FirstRow(props: VariantProps) {
  const { filters } = props;
  const [first] = filters;
  return (
    <Shell
      props={props}
      line={
        <>
          <span className={styles.lineWords}>
            {first && (
              <>
                <span className={styles.quiet}>{first.field}: </span>
                <ExprText expr={first.expr} />
              </>
            )}
          </span>
          <More count={filters.length - 1} />
        </>
      }
    >
      <Ledger filters={filters} />
    </Shell>
  );
}
