/** Options that take a value: the value must not be read as a file name. */
const VALUE_FLAGS = new Set(["--anachronism"]);

export function splitArgs(args: string[]): { files: string[]; flags: Record<string, string | true> } {
  const files: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) files.push(a);
    else if (VALUE_FLAGS.has(a)) flags[a] = args[++i] ?? "";
    else flags[a] = true;
  }
  return { files, flags };
}
