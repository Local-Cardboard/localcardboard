import { basename } from "node:path";

const MAX_ODD_RECORDS = 10;

export interface OddRecord {
  file: string;
  line: number;
  id?: string;
  problem: string;
}

export class OddRecordList {
  private readonly list: OddRecord[] = [];

  get records(): readonly OddRecord[] {
    return this.list;
  }

  add(record: OddRecord): void {
    this.list.push(record);
    if (this.list.length <= MAX_ODD_RECORDS) return;
    const examples = this.list.slice(0, 3).map(describeOdd).join("; ");
    throw new Error(
      `more than ${MAX_ODD_RECORDS} odd records, so the format may have changed; ` +
        `nothing was changed. First problems: ${examples}`,
    );
  }
}

export function describeOdd(odd: OddRecord): string {
  return `${odd.file} line ${odd.line}${odd.id ? ` (${odd.id})` : ""}: ${odd.problem}`;
}

export function fileName(path: string): string {
  return basename(path).replace(/\.gz$/, "");
}
