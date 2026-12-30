import { isModeV2 } from './v2.js';
/** 検証済みmanifestからカタログ用情報を作る。入力を共有しない複製を返す。 */
export function pluginInfoFromManifest(m) {
    return {
        pluginId: m.pluginId,
        version: m.version,
        contractVersion: m.contractVersion,
        capabilities: { modes: m.capabilities.modes.map((x) => (isModeV2(x) ? { ...x, output: { ...x.output } } : { ...x })), resume: m.capabilities.resume },
        targets: m.targets.map((t) => ({ ...t })),
        models: m.models.map((x) => ({ ...x })),
        settings: Object.fromEntries(Object.entries(m.settings).map(([k, d]) => [k, d.values ? { ...d, values: [...d.values] } : { ...d }])),
    };
}
