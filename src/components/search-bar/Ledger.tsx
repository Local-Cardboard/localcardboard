import type { Expr, FilterGroup } from "./filters";
import styles from "./search-bar.module.css";

const NBSP = " ";

/**
 * A filter's values with their keywords (and / or / not, shown as small
 * capitals). A group inside another gets parentheses. A keyword never ends a
 * line: it's tied to the value after it.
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

/** Every filter, one row each: field names down the left, values on the right. */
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
