// wrangler.jsonc に書かない秘密情報の型。
// ローカルは .dev.vars、本番は `wrangler secret put` で与える。
// （バインディングの型は wrangler types が worker-configuration.d.ts に生成する）
interface Env {
  /** GitHub OAuth App の Client ID */
  GITHUB_CLIENT_ID: string;
  /** GitHub OAuth App の Client Secret */
  GITHUB_CLIENT_SECRET: string;
  /** 承認済みクライアント Cookie の HMAC 署名鍵 */
  COOKIE_ENCRYPTION_KEY: string;
}
