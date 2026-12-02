/**
 * center の入口を 1 つの実行 file に固める `bun build --compile` の引数（scripts/build-bin.ts と desktop の scripts/build-sidecar.ts が使う）。
 * - `--conditions=node --conditions=production`: package の exports を node 向け・本番向けで解く。
 * - env NODE_ENV=production: bun は既定で exports の `development` の条件を足す。.output/server/node_modules は Nitro が本番の条件で
 *   追跡して写した物なので、graphql の `__dev__` の様な development の側の file が無い（足すと解けない）。
 */
export const BUN_COMPILE_ENV = { NODE_ENV: "production" } as const;

export function bunCompileArgs(o: { entry: string; outfile: string; target?: string; extra?: string[] }): string[] {
  return [
    "build",
    "--compile",
    o.entry,
    "--conditions=node",
    "--conditions=production",
    ...(o.target ? ["--target", o.target] : []),
    ...(o.extra ?? []),
    "--outfile",
    o.outfile,
  ];
}
