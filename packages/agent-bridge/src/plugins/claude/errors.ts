/** 認証切れの判定（対話・worker 共通の 1 か所）。利用の上限・model の拒否の文には当たらない。 */
export const AUTH_RE = /authentication_failed|not logged in|please run \/login|invalid api key/i;
