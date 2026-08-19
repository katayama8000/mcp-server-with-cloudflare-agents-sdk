// 承認画面 (consent screen) まわりのユーティリティ。
//
// 「このクライアントは承認済み」という情報は、HMAC 署名付き Cookie に
// クライアント ID の配列として保存する。KV を使わないので、ブラウザを
// 変えれば再度承認画面が出る（それで十分な用途を想定）。

import type { AuthRequest, ClientInfo } from "@cloudflare/workers-oauth-provider";

const COOKIE_NAME = "mcp-approved-clients";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 日

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sign(payload: string, secret: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(payload));
  return toHex(sig);
}

async function verify(payload: string, signature: string, secret: string): Promise<boolean> {
  const expected = await sign(payload, secret);
  // 長さが違う時点で不一致だが、比較自体は定数時間で行う
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

/** state をラウンドトリップさせるための base64url エンコード。 */
export function encodeState(value: unknown): string {
  const json = new TextEncoder().encode(JSON.stringify(value));
  return btoa(String.fromCharCode(...json)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeState<T>(encoded: string): T {
  const b64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

async function readApprovedClients(request: Request, secret: string): Promise<string[]> {
  const cookie = request.headers
    .get("Cookie")
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${COOKIE_NAME}=`));
  if (!cookie) return [];

  const [payload, signature] = cookie.slice(COOKIE_NAME.length + 1).split(".");
  if (!payload || !signature) return [];
  if (!(await verify(payload, signature, secret))) return [];

  try {
    const list = decodeState<unknown>(payload);
    return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** このクライアントが既にこのブラウザで承認済みかどうか。 */
export async function isClientApproved(request: Request, clientId: string, secret: string): Promise<boolean> {
  return (await readApprovedClients(request, secret)).includes(clientId);
}

/** 承認済みクライアント一覧に clientId を足した Set-Cookie ヘッダ値を作る。 */
export async function approvedClientsCookie(request: Request, clientId: string, secret: string): Promise<string> {
  const approved = new Set(await readApprovedClients(request, secret));
  approved.add(clientId);
  const payload = encodeState([...approved]);
  const signature = await sign(payload, secret);
  return `${COOKIE_NAME}=${payload}.${signature}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE}`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

/**
 * 承認画面の HTML。POST /authorize に state を投げ返すだけのフォーム。
 */
export function renderApprovalDialog(options: {
  client: ClientInfo | null;
  server: { name: string; description: string; upstreamName: string };
  authRequest: AuthRequest;
}): Response {
  const clientName = options.client?.clientName || options.client?.clientId || "不明なクライアント";
  const state = encodeState(options.authRequest);
  const scopes = options.authRequest.scope.length > 0 ? options.authRequest.scope.join(", ") : "(なし)";

  const html = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(options.server.name)} へのアクセスを許可</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, -apple-system, "Hiragino Sans", sans-serif; margin: 0;
         min-height: 100vh; display: grid; place-items: center; background: #f5f5f7; }
  @media (prefers-color-scheme: dark) { body { background: #16161a; color: #eee; } }
  .card { background: canvas; border-radius: 12px; padding: 2rem; max-width: 30rem; width: calc(100% - 2rem);
          box-shadow: 0 1px 3px rgba(0,0,0,.12), 0 8px 24px rgba(0,0,0,.08); }
  h1 { font-size: 1.25rem; margin: 0 0 .5rem; }
  p { line-height: 1.7; color: color-mix(in srgb, canvastext 70%, transparent); }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: .5rem 1rem; margin: 1.5rem 0;
       font-size: .875rem; }
  dt { color: color-mix(in srgb, canvastext 55%, transparent); }
  dd { margin: 0; word-break: break-all; }
  .actions { display: flex; gap: .75rem; justify-content: flex-end; margin-top: 1.5rem; }
  button { font: inherit; padding: .55rem 1.25rem; border-radius: 8px; border: 1px solid transparent; cursor: pointer; }
  .approve { background: #1f6feb; color: #fff; }
  .deny { background: transparent; border-color: color-mix(in srgb, canvastext 25%, transparent); color: inherit; }
</style>
</head>
<body>
  <main class="card">
    <h1>${escapeHtml(clientName)} からのアクセス要求</h1>
    <p>${escapeHtml(options.server.description)}</p>
    <dl>
      <dt>クライアント</dt><dd>${escapeHtml(clientName)}</dd>
      <dt>リダイレクト先</dt><dd>${escapeHtml(options.authRequest.redirectUri)}</dd>
      <dt>スコープ</dt><dd>${escapeHtml(scopes)}</dd>
    </dl>
    <p>許可すると ${escapeHtml(options.server.upstreamName)} のログイン画面に進みます。</p>
    <form method="post" action="/authorize">
      <input type="hidden" name="state" value="${escapeHtml(state)}">
      <div class="actions">
        <button class="deny" type="submit" name="action" value="deny">拒否</button>
        <button class="approve" type="submit" name="action" value="approve">許可して ${escapeHtml(options.server.upstreamName)} でログイン</button>
      </div>
    </form>
  </main>
</body>
</html>`;

  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}
