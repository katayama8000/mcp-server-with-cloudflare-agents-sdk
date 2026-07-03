# mcp-server-with-cloudflare-agents-sdk

Cloudflare Agents SDK (`agents`) を使った authless な MCP サーバー。
Cloudflare Workers 上で Durable Object として動作する。

## 必要なもの

- Node.js (Wrangler 実行用)
- pnpm

## セットアップ

```bash
pnpm install
```

## ローカル開発（無料・課金なし）

```bash
pnpm dev
```

`http://localhost:8787/mcp` で Streamable HTTP transport の MCP サーバーが立ち上がる。
（`/sse` は後方互換用の SSE transport）

### 動作確認

```bash
# initialize してセッションIDを取得
curl -s -D - -o /dev/null -X POST http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}' \
  | grep -i "^mcp-session-id:"
```

取得した `mcp-session-id` を後続リクエストの `mcp-session-id` ヘッダに付けて `tools/list` や `tools/call` を呼ぶ。

## デプロイ（無料プランで可）

SQLite-backed Durable Objects を使っているため、Workers 無料プランでもデプロイできる。

```bash
# 1. 初回のみ: Cloudflare にログイン（ブラウザが開く）
pnpm exec wrangler login

# 2. ログイン確認（アカウント名・メールが表示される）
pnpm exec wrangler whoami

# 3. デプロイ
pnpm deploy
```

デプロイに成功すると、以下のような本番 URL が払い出される:

```
https://mcp-server-with-cloudflare-agents-sdk.<your-subdomain>.workers.dev
```

MCP エンドポイントは `<本番URL>/mcp`。

### デプロイ後の動作確認

```bash
BASE=https://mcp-server-with-cloudflare-agents-sdk.<your-subdomain>.workers.dev/mcp
SID=$(curl -s -D - -o /dev/null -X POST $BASE \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}' \
  | grep -i "^mcp-session-id:" | awk '{print $2}' | tr -d '\r')
curl -s -X POST $BASE -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "mcp-session-id: $SID" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"add","arguments":{"a":40,"b":2}}}'
# => data: {"result":{"content":[{"type":"text","text":"42"}]},...}
```

### MCP クライアントへの登録

Claude Code に HTTP transport で追加する例:

```bash
claude mcp add --transport http cloudflare-agents-demo \
  https://mcp-server-with-cloudflare-agents-sdk.<your-subdomain>.workers.dev/mcp
```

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

> ⚠️ このサーバーは authless（認証なし）。URL を知っていれば誰でも叩けるため、
> 公開・本格運用する場合は OAuth 認証付き構成への切り替えを推奨。

### デプロイの削除

```bash
pnpm exec wrangler delete --name mcp-server-with-cloudflare-agents-sdk
```

## ツール

| 名前 | 説明 |
|------|------|
| `add`  | 2 つの数値を足す |
| `echo` | 受け取った文字列をそのまま返す |

ツールは `src/index.ts` の `MyMCP#init()` に追加していく。

## 構成

- `src/index.ts` — Worker のエントリポイント & `McpAgent` 実装
- `wrangler.jsonc` — Workers / Durable Objects 設定
- `worker-configuration.d.ts` — `wrangler types` で生成される型（`Env` など）
