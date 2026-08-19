# mcp-server-with-cloudflare-agents-sdk

Cloudflare Agents SDK (`agents`) + `@cloudflare/workers-oauth-provider` を使った、
**Backlog OAuth 認証付き**の MCP サーバー。Cloudflare Workers 上で Durable Object として動作する。

Worker 自身が OAuth 2.1 の認可サーバーとして振る舞い、実際のユーザー認証は Backlog に委譲する。

```
MCP クライアント ──/authorize──▶ 承認画面 ──▶ Backlog ログイン
                                                  │
                 ◀──認可コード── /callback ◀──────┘
                 ──/token──▶ アクセストークン
                 ──/mcp (Bearer トークン)──▶ ツール実行
```

シーケンス図つきの詳しい解説は [OAuth.md](./OAuth.md) を参照。

## 必要なもの

- Node.js (Wrangler 実行用)
- pnpm
- Backlog スペースの管理者権限（アプリケーション登録用）
- Cloudflare アカウント（デプロイする場合）

## セットアップ

```bash
pnpm install
```

### 1. Backlog アプリケーションを登録する（ローカル用）

Backlog スペースの **スペース設定 → アプリケーション連携 → 新しいアプリケーション**

| 項目 | 値 |
|------|-----|
| アプリケーション名 | 任意 |
| リダイレクト URL | `http://localhost:8787/callback` |

作成後、Client ID と Client Secret を控える。

> Backlog の OAuth には認可リクエスト時の `scope` が無い。
> アプリケーション登録時に選んだ権限がそのまま使われる。

### 2. `.dev.vars` を用意する

```bash
cp .dev.vars.example .dev.vars
```

`.dev.vars` を編集して埋める（`.dev.vars` は gitignore 済み）:

```
BACKLOG_SPACE_URL=https://<your-space>.backlog.com
BACKLOG_CLIENT_ID=<Client ID>
BACKLOG_CLIENT_SECRET=<Client Secret>
COOKIE_ENCRYPTION_KEY=<openssl rand -hex 32 の出力>
```

`BACKLOG_SPACE_URL` はスペースの URL（`.backlog.jp` のスペースならそちら）。末尾スラッシュは不要。

`COOKIE_ENCRYPTION_KEY` は「このクライアントは承認済み」Cookie の HMAC 署名鍵。

## ローカル開発

```bash
pnpm dev
```

`http://localhost:8787/mcp` に Streamable HTTP transport の MCP サーバーが立ち上がる。
（`/sse` は後方互換用の SSE transport）

ローカルの KV はミニフレア内でエミュレートされるので、KV namespace を作らなくても動く。

### 動作確認

トークン無しでは 401 が返り、`WWW-Authenticate` で認可サーバーの場所が示される:

```bash
curl -s -i -X POST http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'
# => HTTP/1.1 401 Unauthorized
#    WWW-Authenticate: Bearer realm="OAuth", resource_metadata=".../.well-known/oauth-protected-resource/mcp"
```

メタデータ / 動的クライアント登録:

```bash
curl -s http://localhost:8787/.well-known/oauth-authorization-server
```

ブラウザで実際のフローを試すなら、MCP Inspector が手軽:

```bash
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP / URL: http://localhost:8787/mcp
# → Connect で承認画面 → Backlog ログイン → ツールが見える
```

## デプロイ

### 1. Cloudflare にログイン

```bash
pnpm exec wrangler login
pnpm exec wrangler whoami
```

### 2. KV namespace を作る

OAuth のクライアント・グラント・トークンは KV に保存する。

```bash
pnpm exec wrangler kv namespace create OAUTH_KV
```

出力された `id` を `wrangler.jsonc` の `kv_namespaces[0].id`
(`REPLACE_WITH_YOUR_KV_NAMESPACE_ID`) に貼る。

### 3. 本番用の Backlog アプリケーションを登録する

リダイレクト URL が違うので、ローカル用とは**別のアプリケーション**を登録するのが安全。

| 項目 | 値 |
|------|-----|
| リダイレクト URL | `https://mcp-server-with-cloudflare-agents-sdk.<your-subdomain>.workers.dev/callback` |

### 4. secret を登録する

```bash
pnpm exec wrangler secret put BACKLOG_SPACE_URL
pnpm exec wrangler secret put BACKLOG_CLIENT_ID
pnpm exec wrangler secret put BACKLOG_CLIENT_SECRET
pnpm exec wrangler secret put COOKIE_ENCRYPTION_KEY   # openssl rand -hex 32
```

### 5. デプロイ

```bash
pnpm deploy
```

> Workers 無料プランでも動く（SQLite-backed Durable Objects + KV 無料枠）。
> ただし Workers URL は初回デプロイ時に決まるので、3 のリダイレクト URL は
> 一度デプロイして URL を確定させてから登録してもよい。

### MCP クライアントへの登録

Claude Code:

```bash
claude mcp add --transport http cloudflare-agents-demo \
  https://mcp-server-with-cloudflare-agents-sdk.<your-subdomain>.workers.dev/mcp
```

初回接続時にブラウザが開き、承認画面 → Backlog ログインを経てトークンが払い出される。
クライアント登録は動的クライアント登録 (RFC 7591) で自動的に行われる。

Claude Desktop など `mcp-remote` 経由の場合:

```json
{
  "mcpServers": {
    "cloudflare-agents-demo": {
      "command": "npx",
      "args": [
        "mcp-remote",
        "https://mcp-server-with-cloudflare-agents-sdk.<your-subdomain>.workers.dev/mcp"
      ]
    }
  }
}
```

### デプロイの削除

```bash
pnpm exec wrangler delete --name mcp-server-with-cloudflare-agents-sdk
```

## ツール

| 名前 | 説明 |
|------|------|
| `add`               | 2 つの数値を足す |
| `echo`              | 受け取った文字列をそのまま返す |
| `whoami`            | 認証中の Backlog ユーザー情報を返す |
| `list_my_projects`  | ログインユーザーが参加している Backlog プロジェクト一覧 |

ツールは `src/index.ts` の `MyMCP#init()` に追加していく。
認証済みユーザーの情報は `this.props`（`id` / `userId` / `name` / `mailAddress` / `spaceUrl` / `accessToken`）
で参照できる。`accessToken` は Backlog API 用のトークンなので、`list_my_projects` のように
ログインユーザーとして Backlog を叩くツールが書ける。

特定のユーザーだけにツールを見せたい場合は `init()` 内で `this.props.userId` を見て
`this.server.tool(...)` の登録を分岐させればよい。

## エンドポイント

| パス | 役割 |
|------|------|
| `/mcp` | MCP (Streamable HTTP)。Bearer トークン必須 |
| `/sse` | MCP (SSE, 後方互換)。Bearer トークン必須 |
| `/authorize` | 承認画面 → Backlog へリダイレクト |
| `/callback` | Backlog からの戻り。grant を作って認可コードを返す |
| `/token` | トークン発行・更新・失効 |
| `/register` | 動的クライアント登録 (RFC 7591) |
| `/.well-known/oauth-authorization-server` | 認可サーバーメタデータ |
| `/.well-known/oauth-protected-resource/*` | 保護リソースメタデータ (RFC 9728) |

## 構成

- `OAuth.md` — OAuth フローの解説（mermaid 図つき）
- `src/index.ts` — `OAuthProvider` の組み立て & `McpAgent` 実装
- `src/backlog-handler.ts` — `/authorize` `/callback`（Backlog 連携）
- `src/oauth-approval.ts` — 承認画面と、承認済みクライアントの署名付き Cookie
- `src/env.d.ts` — secret の型
- `wrangler.jsonc` — Workers / Durable Objects / KV 設定
- `worker-configuration.d.ts` — `wrangler types` で生成される型（`Env` など）
