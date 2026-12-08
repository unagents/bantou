import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** test の一時 dir の親。packages/center/.test-tmp/（.gitignore 済み）。 */
export function testTmp(): string {
  const d = join(process.cwd(), ".test-tmp");
  mkdirSync(d, { recursive: true });
  return d;
}
