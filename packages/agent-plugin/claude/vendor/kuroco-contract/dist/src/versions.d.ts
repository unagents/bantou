import { SCHEMA_VERSION } from './version.js';
import { type Validation } from './result.js';
import { type Target } from './target.js';
export interface VersionEntry {
    version: string;
    target: Target;
    /** `https://` の絶対URL、または版一覧からの相対参照。いずれも `.tar.gz`。 */
    archive: string;
    /** アーカイブのSHA-256（小文字16進64桁）。 */
    sha256: string;
    pluginIds: string[];
}
/** 許可済みHTTPS版一覧JSON。 */
export interface VersionList {
    schemaVersion: typeof SCHEMA_VERSION;
    versions: VersionEntry[];
}
export declare function validateVersionList(input: unknown): Validation<VersionList>;
