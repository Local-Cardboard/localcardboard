// Whether this run can test a script that needs Linux. If not, says which file skips tests.
export function onLinux(file: string, script: string): boolean {
  if (process.platform === "linux") return true;
  process.stderr.write(`test/${file} skips its tests of ${script}, which needs Linux.\n`);
  return false;
}
