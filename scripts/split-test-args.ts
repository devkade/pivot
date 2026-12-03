export function splitTestArgs(argv: readonly string[]): { args: readonly string[]; passthrough: readonly string[] } {
  const sep = argv.indexOf("--");
  return sep < 0 ? { args: argv, passthrough: [] } : { args: argv.slice(0, sep), passthrough: argv.slice(sep + 1) };
}
