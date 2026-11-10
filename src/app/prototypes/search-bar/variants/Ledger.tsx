import type { Expr, FilterGroup } from "../filters";
import styles from "./panel.module.css";

const NBSP = "\u00a0";

// The ledger (Ronny's pick, round 5): field names down the left, values on the
// right, and AND / OR / NOT as small capital keywords.

/**
 * A filter's values with their keywords. A group inside another gets
 * parentheses. A keyword never ends a line: it's tied to the value after it.
 */
export function ExprText({ expr, nested }: { expr: Expr; nested?: boolean }) {
  if (typeof expr === "string") return expr;
  if ("not" in expr) {
    return (
      <>
        <span className={styles.keyword}>not</span>
        {NBSP}
        <ExprText expr={expr.not} nested />
      </>
    );
  }
  return (
    <>
      {nested && "("}
      {expr.items.map((item, i) => (
        <span key={i}>
          {i > 0 && (
            <>
              {" "}
              <span className={styles.keyword}>{expr.joiner}</span>
              {NBSP}
            </>
          )}
          <ExprText expr={item} nested />
        </span>
      ))}
      {nested && ")"}
    </>
  );
}

/** The panel's body: every filter, one row each. */
export function Ledger({ filters }: { filters: FilterGroup[] }) {
  return (
    <dl className={styles.ledger}>
      {filters.map((group) => (
        <div key={group.syntax} className={styles.ledgerRow}>
          <dt>{group.field}</dt>
          <dd>
            <ExprText expr={group.expr} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
