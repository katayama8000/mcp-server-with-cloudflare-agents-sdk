// wrangler.jsonc に書かない秘密情報の型。
// ローカルは .dev.vars、本番は `wrangler secret put` で与える。
// （バインディングの型は wrangler types が worker-configuration.d.ts に生成する）
interface Env {
  /** Backlog スペースの URL 例: https://example.backlog.com */
  BACKLOG_SPACE_URL: string;
  /** Backlog アプリケーションの Client ID */
  BACKLOG_CLIENT_ID: string;
  /** Backlog アプリケーションの Client Secret */
  BACKLOG_CLIENT_SECRET: string;
  /** 承認済みクライアント Cookie の HMAC 署名鍵 */
  COOKIE_ENCRYPTION_KEY: string;
}
