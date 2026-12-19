import { z } from "zod";
import { RESPONSES } from "@/lib/contract";

type Route = keyof typeof RESPONSES;
type Issue = z.core.$ZodIssue;

const isOtherKind = (issues: Issue[]) =>
  issues.some(({ path }) => path.length === 1 && path[0] === "ok");

// A reply is one of several shapes. Name the problems of the shape it comes closest to:
// one with its `ok`, then the one with the fewest problems.
function problems(issues: Issue[], within: PropertyKey[] = []): string[] {
  return issues.flatMap((issue) => {
    const path = [...within, ...issue.path];
    if (issue.code === "invalid_union" && issue.errors.length > 0) {
      const [closest] = issue.errors.toSorted(
        (a, b) => Number(isOtherKind(a)) - Number(isOtherKind(b)) || a.length - b.length,
      );
      return problems(closest!, path);
    }
    return [`${path.join(".") || "reply"}: ${issue.message}`];
  });
}

export function inContract<Body>(route: Route, status: number, body: Body): Body {
  const replies: Record<number, z.ZodType> = RESPONSES[route];
  const schema = replies[status];
  if (!schema) throw new Error(`The contract has no ${status} reply for ${route}`);
  const read = schema.safeParse(body);
  if (read.success) return body;
  const found = problems(read.error.issues).join("\n");
  throw new Error(`${route} sent a ${status} outside the contract:\n${found}`);
}
