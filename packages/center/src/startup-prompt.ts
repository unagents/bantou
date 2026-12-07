/**
 * 起動の指示（引数 `-- "指示文"` で渡す、起動直後の最初の指示）の、引数で渡せる長さの検査（OS の上限）。
 * 渡った事の検知（claude の記録の照合）は agents/claude/transcript.ts。
 */

/** Linux の 1 引数の上限（MAX_ARG_STRLEN = 131072。末尾の NUL を含む）。 */
export const MAX_ARG_BYTES_LINUX = 131_072;
/** macOS は argv と env の合計で約 1MB。env と他の引数の分を残した、指示文 1 つの上限。 */
export const MAX_PROMPT_BYTES_DARWIN = 800_000;

/** この長さ（byte。UTF-8）の指示文を、1 つの引数として渡せるか。 */
export function canPassPromptAsArg(prompt: string, platform: NodeJS.Platform = process.platform): boolean {
  const bytes = Buffer.byteLength(prompt, "utf8");
  return platform === "darwin" ? bytes <= MAX_PROMPT_BYTES_DARWIN : bytes < MAX_ARG_BYTES_LINUX;
}

