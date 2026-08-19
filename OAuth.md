# OAuth フロー

このサーバーは `@cloudflare/workers-oauth-provider` によって **OAuth 2.1 の認可サーバー**として振る舞い、
実際のユーザー認証は **Backlog に委譲**する。つまり 2 段の OAuth が入れ子になっている。

- **外側**: MCP クライアント ↔ この Worker（この Worker が認可サーバー / 保護リソース）
- **内側**: この Worker ↔ Backlog（この Worker が Backlog アプリケーションの OAuth クライアント）

## 登場人物

```mermaid
flowchart LR
  subgraph client["MCP クライアント"]
    CC["Claude Code /<br/>MCP Inspector など"]
  end

  subgraph worker["Cloudflare Worker"]
    OP["OAuthProvider<br/>/authorize /token /register"]
    GH["BacklogHandler<br/>src/backlog-handler.ts"]
    MCP["MyMCP (Durable Object)<br/>/mcp /sse"]
    KV[("OAUTH_KV<br/>client / grant / token")]
  end

  UP["Backlog<br/>(上流 IdP)"]
  BR["ブラウザ"]

  CC -->|"1. 動的クライアント登録"| OP
  CC -->|"2. ブラウザを開く"| BR
  BR -->|"3. 認可リクエスト"| OP
  OP --> GH
  GH -->|"4. ユーザー認証を委譲"| UP
  CC -->|"5. トークン交換"| OP
  CC -->|"6. Bearer トークンで MCP 呼び出し"| MCP
  OP <--> KV
  GH -.->|"props を grant に保存"| KV
  KV -.->|"props を復号して渡す"| MCP
```

## 全体シーケンス（初回接続）

```mermaid
sequenceDiagram
  autonumber
  participant C as MCP クライアント
  participant B as ブラウザ
  participant P as OAuthProvider<br/>(Worker)
  participant H as BacklogHandler<br/>(Worker)
  participant G as Backlog
  participant M as MyMCP<br/>(Durable Object)

  Note over C,P: 事前確認 — トークンを持たずに叩くと 401 が返り、<br/>認可サーバーの場所が示される
  C->>P: POST /mcp （トークンなし）
  P-->>C: 401 + WWW-Authenticate: Bearer<br/>resource_metadata=...

  C->>P: GET /.well-known/oauth-authorization-server
  P-->>C: authorization_endpoint / token_endpoint /<br/>registration_endpoint など

  Note over C,P: 動的クライアント登録 (RFC 7591)
  C->>P: POST /register （client_name, redirect_uris）
  P-->>C: client_id

  Note over C,B: 認可リクエスト（PKCE 付き）
  C->>B: ブラウザを開く<br/>/authorize?client_id=…&code_challenge=…（S256）
  B->>P: GET /authorize
  P->>H: defaultHandler へ委譲
  H->>H: parseAuthRequest / lookupClient
  H-->>B: 承認画面 HTML<br/>（state に認可リクエストを埋め込む）

  B->>H: POST /authorize （action=approve, state）
  H-->>B: 302 → Backlog<br/>Set-Cookie: 承認済みクライアント（HMAC 署名付き）

  Note over B,G: 内側の OAuth — ユーザー認証は Backlog が行う
  B->>G: GET /OAuth2AccessRequest.action<br/>（response_type=code, client_id, state）
  G-->>B: ログイン & 権限確認
  B->>H: 302 → GET /callback?code=…&state=…

  H->>G: POST /api/v2/oauth2/token<br/>（form-urlencoded, client_secret で交換）
  G-->>H: Backlog アクセストークン + refresh_token
  H->>G: GET /api/v2/users/myself<br/>（Authorization: Bearer …）
  G-->>H: id / userId / name / mailAddress

  Note over H,P: grant を作成。props は暗号化して保存される
  H->>P: completeAuthorization({ userId, scope, props })
  P-->>H: redirectTo（認可コード付き）
  H-->>B: 302 → クライアントの redirect_uri
  B->>C: 認可コード

  Note over C,P: トークン交換（code_verifier を提示）
  C->>P: POST /token （code, code_verifier）
  P-->>C: access_token / refresh_token

  Note over C,M: 以降は Bearer トークンで MCP を呼ぶ
  C->>P: POST /mcp （Authorization: Bearer …）
  P->>P: トークン検証 → props を復号
  P->>M: props 付きで転送
  M-->>C: ツール実行結果（this.props でユーザー情報を参照可能）
```

## `/authorize` の分岐（承認画面のスキップ）

一度承認したクライアントは、HMAC 署名付き Cookie に `client_id` が記録され、
次回以降は承認画面を挟まずそのまま Backlog へ飛ぶ。Cookie は署名検証に失敗すると無視される。

```mermaid
flowchart TD
  A["GET /authorize"] --> B["parseAuthRequest<br/>lookupClient"]
  B --> C{"Cookie に<br/>この client_id が<br/>あるか？"}
  C -->|"署名 OK かつ<br/>登録済み"| G["302 → Backlog"]
  C -->|"無い / 署名不一致 /<br/>壊れている"| D["承認画面を表示"]
  D --> E["POST /authorize"]
  E --> F{"action"}
  F -->|"approve"| H["Set-Cookie で<br/>client_id を追記"]
  H --> G
  F -->|"deny"| I["400 拒否"]
```

## props がツールに届くまで

Backlog から取得したユーザー情報は `props` として grant に**暗号化**して保存され、
アクセストークンに紐づいて MCP ツールまで運ばれる。Backlog を毎回叩き直す必要はない。

```mermaid
flowchart LR
  A["Backlog /api/v2/users/myself<br/>id, userId, name, mailAddress"] --> B["completeAuthorization<br/>userId: backlog-{id}<br/>props: { …, accessToken }"]
  B --> C[("OAUTH_KV<br/>grant.encryptedProps")]
  C --> D["POST /mcp<br/>Bearer トークン"]
  D --> E["OAuthProvider が<br/>トークン検証 → props 復号"]
  E --> F["MyMCP#init()<br/>this.props.userId"]
```

`src/index.ts` の `Props` 型がこの中身を定義している:

```ts
export type Props = {
  id: number;
  userId: string;
  name: string;
  mailAddress: string | null;
  spaceUrl: string;
  accessToken: string; // Backlog API 用。ユーザーとして Backlog を叩ける
};
```

## トークンの更新・失効

```mermaid
sequenceDiagram
  autonumber
  participant C as MCP クライアント
  participant P as OAuthProvider

  C->>P: POST /mcp （期限切れの access_token）
  P-->>C: 401
  C->>P: POST /token<br/>grant_type=refresh_token
  P-->>C: 新しい access_token（+ refresh_token）
  Note over C,P: 失効させるときは同じ /token に<br/>revocation リクエストを送る
```

- アクセストークンの既定 TTL は 1 時間
- リフレッシュトークンの既定 TTL は 30 日
- `completeAuthorization` は既定で同じ user + client の既存 grant を失効させる
  （props が変わったときに古いトークンが残って再認可ループになるのを防ぐため）

## エンドポイント対応表

| パス | 実装 | 役割 |
|------|------|------|
| `/mcp` | `MyMCP.serve` | MCP (Streamable HTTP)。Bearer トークン必須 |
| `/sse` | `MyMCP.serveSSE` | MCP (SSE, 後方互換)。Bearer トークン必須 |
| `/authorize` | `BacklogHandler` | 承認画面 → Backlog へリダイレクト |
| `/callback` | `BacklogHandler` | Backlog からの戻り。grant 作成 → 認可コード発行 |
| `/token` | `OAuthProvider` | トークン発行・更新・失効 |
| `/register` | `OAuthProvider` | 動的クライアント登録 (RFC 7591) |
| `/.well-known/oauth-authorization-server` | `OAuthProvider` | 認可サーバーメタデータ (RFC 8414) |
| `/.well-known/oauth-protected-resource/*` | `OAuthProvider` | 保護リソースメタデータ (RFC 9728) |

## Backlog 固有の注意点

- **認可リクエストに `scope` が無い** — Backlog はアプリケーション登録時の権限がそのまま使われる。
  外側 (MCP クライアント → この Worker) の scope とは無関係
- **スペースごとに URL が違う** — `BACKLOG_SPACE_URL`（`https://example.backlog.com` など）を
  secret で与え、認可・トークン・API の全 URL をそこから組み立てる
- **トークンエンドポイントは form-urlencoded** — JSON ボディでは受け付けない
- **`userId` に数値 id を使う** — `completeAuthorization` の `userId` に `:` が入ると
  トークン形式 (`userId:grantId:secret`) が壊れるため、`backlog-${user.id}` を使っている
- **Backlog 側のトークンも失効する** — `props.accessToken` の有効期限は 1 時間。
  長時間動くツールで使うなら `refresh_token` の保存とリフレッシュを別途実装する必要がある

## セキュリティ上のポイント

- **PKCE 必須**: `code_challenge_method` は `S256` のみ（`allowPlainPKCE` は既定 false）
- **`client_secret` は Worker の外に出ない**: Backlog のトークン交換はサーバー側で行う
- **props は暗号化されて KV に入る**: MCP クライアントからは見えない
- **承認 Cookie は HMAC 署名付き**: `COOKIE_ENCRYPTION_KEY` で署名し、比較は定数時間
- **Cookie は `HttpOnly` / `Secure` / `SameSite=Lax`**
