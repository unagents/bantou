import { type AssistantBlockBody, type AttachmentRef, type ContextBody, type Message, type NoticeBody, type ResultBody, type StatusBody, type TaskBody, type ToolCallBody, type ToolResultBody, type UserMessageBody } from './messages.js';
/** 型付きの入力ブロック。image は base64 の実データと media type を持つ。Framework は中身を作らず・変えない。 */
export type PromptBlock = {
    type: 'text';
    text: string;
} | {
    type: 'image';
    mediaType: string;
    data: string;
};
/** 継続入力の 1 件。文字列だけの形か、型付きブロックの列。 */
export type PromptInput = {
    text: string;
    blocks?: undefined;
    attachments?: AttachmentRef[];
} | {
    blocks: PromptBlock[];
    text?: undefined;
    attachments?: AttachmentRef[];
};
/**
 * 単発の入力（文字列か型付きブロックの列）か、開いたままの入力 stream。入力 stream を閉じるとセッションの終了になる。
 * image を扱えない plugin は、その入力を明示して拒否する（notice か失敗）。黙って落とさず、代わりの画像を作らない。
 */
export type Prompt = string | PromptBlock[] | AsyncIterable<PromptInput>;
export type PermissionResult = {
    behavior: 'allow';
    updatedInput?: Record<string, unknown>;
    updatedPermissions?: unknown[];
} | {
    behavior: 'deny';
    message: string;
};
/**
 * Tool の承認・質問の窓口。判断は利用側が行い、plugin が実際の実行先へ接合する。
 * 「今後も許可」は、実行先が示した許可の更新の候補（request.suggestions）を、allow の updatedPermissions へ入れて返す。
 * Framework は suggestions・updatedPermissions の中身を見ず、変えない。扱えない plugin は明示する（notice か失敗）。
 * 中断の signal は持たない（中断は abort だけ）。
 */
export type CanUseTool = (toolName: string, input: Record<string, unknown>, request: {
    toolUseId?: string;
    title?: string;
    suggestions?: unknown[];
}) => Promise<PermissionResult>;
/** 共通 options。未対応の項目は各 plugin が明示する（notice か失敗）。モデルの指定はここに入れない。 */
export interface Options {
    resume?: string;
    sessionId?: string;
    systemPrompt?: string | {
        type: 'preset';
        preset: string;
        append?: string;
    };
    permissionMode?: string;
    mcpServers?: Record<string, unknown>;
    cwd?: string;
    env?: Record<string, string | undefined>;
    allowedTools?: string[];
    disallowedTools?: string[];
    sandbox?: unknown;
    outputFormat?: unknown;
    canUseTool?: CanUseTool;
}
export declare const OPTION_KEYS: readonly ["resume", "sessionId", "systemPrompt", "permissionMode", "mcpServers", "cwd", "env", "allowedTools", "disallowedTools", "sandbox", "outputFormat", "canUseTool"];
export interface Model {
    /** 実行を始める。kind=result はターンの結果、stream の終端はセッションの終了。 */
    query(input: {
        prompt: Prompt;
    }): AsyncIterable<Message>;
    /** 現在のターンを止める。継続入力の stream は終了させない。 */
    abort(): Promise<void>;
}
export type Payload<T> = Omit<T, 'kind' | 'sessionId'>;
export interface MessageWriter {
    user_message(body: Payload<UserMessageBody>): Promise<void>;
    assistant_block(body: Payload<AssistantBlockBody>): Promise<void>;
    tool_call(body: Payload<ToolCallBody>): Promise<void>;
    tool_result(body: Payload<ToolResultBody>): Promise<void>;
    task(body: Payload<TaskBody>): Promise<void>;
    status(body: Payload<StatusBody>): Promise<void>;
    context(body: Payload<ContextBody>): Promise<void>;
    result(body: Payload<ResultBody>): Promise<void>;
    notice(body: Payload<NoticeBody>): Promise<void>;
}
export interface QueryContext {
    /** 実行先から得た実際の sessionId を渡す。Framework は sessionId を作らない。 */
    messages(sessionId: string): MessageWriter;
}
export interface PluginImplementation {
    /** 戻り値の Promise の解決がセッションの終了（出力 stream の終端）。拒否は stream の失敗になる。 */
    query(input: {
        prompt: Prompt;
    }, context: QueryContext): Promise<void>;
    abort(): Promise<void>;
}
export type ModelExport = (options: Options) => Model;
export declare const FRAMEWORK_VERSION: 1;
/** defineModel（作者用 Framework の実行時 import）で作られた export か。型だけの準拠は通さない。 */
export declare function isModelExport(v: unknown): v is ModelExport;
/** options の形を検査し、深く複製して凍結した値を返す（呼び出し側の後からの変更・別の生成との共有を、入れ子の env・mcpServers 等まで断つ）。 */
export declare function checkOptions(options: unknown): Options;
/**
 * 作者用の入口。named export を `export const x = defineModel((options) => ({ query, abort }))` の形で作る。
 * 共通 Model の生成、出力 stream の構築、順序と終端、message の形式検査を Framework が持つ。
 * create は利用側がモデルを選んだ時点で呼ばれる。実行は query で始まる。
 */
export declare function defineModel(create: (options: Options) => PluginImplementation): ModelExport;
