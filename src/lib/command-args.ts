// A command's arguments, for parseArgs, with each search that starts with a minus
// (`-is:digital`, `-t:goblin`) given a leading space, so parseArgs reads it as a
// search and not as an unknown option. Long options (`--names`) are left alone.
// Trim each positional after parsing.
export function commandArgs(args: string[] = process.argv.slice(2)): string[] {
  return args.map((arg) => (/^-[^-]/.test(arg) ? ` ${arg}` : arg));
}
