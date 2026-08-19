// OAuthProvider の defaultHandler。
// /authorize と /callback を実装し、実際のユーザー認証は GitHub に委譲する。
//
//   MCP クライアント → /authorize → (承認画面) → GitHub → /callback → completeAuthorization
//
// GitHub から取得したユーザー情報は props として grant に暗号化保存され、
// 以降 MCP ツール側から this.props で参照できる。

import type { AuthRequest, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { Octokit } from "octokit";
import type { Props } from "./index";
import {
  approvedClientsCookie,
  decodeState,
  encodeState,
  isClientApproved,
  renderApprovalDialog,
} from "./oauth-approval";

const GITHUB_SCOPE = "read:user";

type Bindings = Env & { OAUTH_PROVIDER: OAuthHelpers };

const app = new Hono<{ Bindings: Bindings }>();

/** GitHub の認可エンドポイントへのリダイレクト。元の認可リクエストは state に載せて往復させる。 */
function redirectToGitHub(request: Request, env: Env, authRequest: AuthRequest, headers: HeadersInit = {}): Response {
  const upstream = new URL("https://github.com/login/oauth/authorize");
  upstream.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  upstream.searchParams.set("redirect_uri", new URL("/callback", request.url).href);
  upstream.searchParams.set("scope", GITHUB_SCOPE);
  upstream.searchParams.set("state", encodeState(authRequest));

  return new Response(null, {
    status: 302,
    headers: { ...headers, Location: upstream.href },
  });
}

app.get("/authorize", async (c) => {
  const authRequest = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
  const client = await c.env.OAUTH_PROVIDER.lookupClient(authRequest.clientId);

  // 一度承認したクライアントは承認画面を挟まずそのまま GitHub へ
  if (await isClientApproved(c.req.raw, authRequest.clientId, c.env.COOKIE_ENCRYPTION_KEY)) {
    return redirectToGitHub(c.req.raw, c.env, authRequest);
  }

  return renderApprovalDialog({
    authRequest,
    client,
    server: {
      name: "mcp-server-with-cloudflare-agents-sdk",
      description: "この MCP サーバーがあなたの GitHub アカウント情報 (ユーザー名・表示名) を参照します。",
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
  return redirectToGitHub(c.req.raw, c.env, authRequest, { "Set-Cookie": cookie });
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

  // 認可コードを GitHub のアクセストークンに交換
  const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_id: c.env.GITHUB_CLIENT_ID,
      client_secret: c.env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: new URL("/callback", c.req.url).href,
    }),
  });

  if (!tokenResponse.ok) {
    return c.text("GitHub のトークン交換に失敗しました", 502);
  }

  const token = (await tokenResponse.json()) as { access_token?: string; error_description?: string };
  if (!token.access_token) {
    return c.text(`GitHub のトークン交換に失敗しました: ${token.error_description ?? "unknown error"}`, 502);
  }

  const { data: user } = await new Octokit({ auth: token.access_token }).rest.users.getAuthenticated();

  // grant を作成し、MCP クライアントに認可コードを返す
  const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
    request: authRequest,
    userId: user.login,
    scope: authRequest.scope,
    metadata: { label: user.name ?? user.login },
    // props は暗号化されてトークンに載り、MCP ツール側で this.props として読める
    props: {
      login: user.login,
      name: user.name ?? user.login,
      email: user.email ?? null,
      accessToken: token.access_token,
    } satisfies Props,
  });

  return Response.redirect(redirectTo, 302);
});

export { app as GitHubHandler };
