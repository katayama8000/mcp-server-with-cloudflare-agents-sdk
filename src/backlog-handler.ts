// OAuthProvider の defaultHandler。
// /authorize と /callback を実装し、実際のユーザー認証は Backlog に委譲する。
//
//   MCP クライアント → /authorize → (承認画面) → Backlog → /callback → completeAuthorization
//
// Backlog から取得したユーザー情報は props として grant に暗号化保存され、
// 以降 MCP ツール側から this.props で参照できる。
//
// 参考: https://developer.nulab.com/docs/backlog/auth/

import type { AuthRequest, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import type { BacklogUser, Props } from "./index";
import {
  approvedClientsCookie,
  decodeState,
  encodeState,
  isClientApproved,
  renderApprovalDialog,
} from "./oauth-approval";

type Bindings = Env & { OAUTH_PROVIDER: OAuthHelpers };

const app = new Hono<{ Bindings: Bindings }>();

/** スペース URL の末尾スラッシュを落として正規化する。 */
function spaceUrl(env: Env): string {
  return env.BACKLOG_SPACE_URL.replace(/\/+$/, "");
}

/**
 * Backlog の認可エンドポイントへのリダイレクト。元の認可リクエストは state に載せて往復させる。
 * Backlog の認可リクエストに scope は無い（アプリ登録時の権限がそのまま使われる）。
 */
function redirectToBacklog(request: Request, env: Env, authRequest: AuthRequest, headers: HeadersInit = {}): Response {
  const upstream = new URL(`${spaceUrl(env)}/OAuth2AccessRequest.action`);
  upstream.searchParams.set("response_type", "code");
  upstream.searchParams.set("client_id", env.BACKLOG_CLIENT_ID);
  upstream.searchParams.set("redirect_uri", new URL("/callback", request.url).href);
  upstream.searchParams.set("state", encodeState(authRequest));

  return new Response(null, {
    status: 302,
    headers: { ...headers, Location: upstream.href },
  });
}

app.get("/authorize", async (c) => {
  const authRequest = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
  const client = await c.env.OAUTH_PROVIDER.lookupClient(authRequest.clientId);

  // 一度承認したクライアントは承認画面を挟まずそのまま Backlog へ
  if (await isClientApproved(c.req.raw, authRequest.clientId, c.env.COOKIE_ENCRYPTION_KEY)) {
    return redirectToBacklog(c.req.raw, c.env, authRequest);
  }

  return renderApprovalDialog({
    authRequest,
    client,
    server: {
      name: "mcp-server-with-cloudflare-agents-sdk",
      description: `この MCP サーバーが ${spaceUrl(c.env)} のあなたのアカウント情報を参照します。`,
      upstreamName: "Backlog",
    },
  });
});

app.post("/authorize", async (c) => {
  const form = await c.req.formData();
  const state = form.get("state");

  if (form.get("action") !== "approve") {
    return c.text("認可を拒否しました。このタブを閉じてください。", 400);
  }
  if (typeof state !== "string") {
    return c.text("state がありません", 400);
  }

  let authRequest: AuthRequest;
  try {
    authRequest = decodeState<AuthRequest>(state);
  } catch {
    return c.text("state が不正です", 400);
  }

  const cookie = await approvedClientsCookie(c.req.raw, authRequest.clientId, c.env.COOKIE_ENCRYPTION_KEY);
  return redirectToBacklog(c.req.raw, c.env, authRequest, { "Set-Cookie": cookie });
});

app.get("/callback", async (c) => {
  const code = c.req.query("code");
  const state = c.req.query("state");
  if (!code || !state) {
    return c.text("code / state がありません", 400);
  }

  let authRequest: AuthRequest;
  try {
    authRequest = decodeState<AuthRequest>(state);
  } catch {
    return c.text("state が不正です", 400);
  }

  // 認可コードを Backlog のアクセストークンに交換（form-urlencoded で送る）
  const tokenResponse = await fetch(`${spaceUrl(c.env)}/api/v2/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: new URL("/callback", c.req.url).href,
      client_id: c.env.BACKLOG_CLIENT_ID,
      client_secret: c.env.BACKLOG_CLIENT_SECRET,
    }),
  });

  if (!tokenResponse.ok) {
    return c.text(`Backlog のトークン交換に失敗しました (${tokenResponse.status})`, 502);
  }

  const token = (await tokenResponse.json()) as { access_token?: string; refresh_token?: string };
  if (!token.access_token) {
    return c.text("Backlog のトークン交換に失敗しました: access_token がありません", 502);
  }

  const userResponse = await fetch(`${spaceUrl(c.env)}/api/v2/users/myself`, {
    headers: { Authorization: `Bearer ${token.access_token}` },
  });
  if (!userResponse.ok) {
    return c.text(`Backlog のユーザー情報取得に失敗しました (${userResponse.status})`, 502);
  }
  const user = (await userResponse.json()) as BacklogUser;

  // grant を作成し、MCP クライアントに認可コードを返す。
  // userId に ":" が入るとトークン形式を壊すため、コロンを含まない数値 id を使う。
  const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
    request: authRequest,
    userId: `backlog-${user.id}`,
    scope: authRequest.scope,
    metadata: { label: user.name },
    // props は暗号化されてトークンに載り、MCP ツール側で this.props として読める
    props: {
      id: user.id,
      userId: user.userId,
      name: user.name,
      mailAddress: user.mailAddress ?? null,
      spaceUrl: spaceUrl(c.env),
      accessToken: token.access_token,
    } satisfies Props,
  });

  return Response.redirect(redirectTo, 302);
});

export { app as BacklogHandler };
