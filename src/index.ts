import { McpAgent } from "agents/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { z } from "zod";
import { GitHubHandler } from "./github-handler";

/** 認可時に GitHub から取得し、アクセストークンに暗号化して載せるユーザー情報。 */
export type Props = {
  login: string;
  name: string;
  email: string | null;
  accessToken: string;
};

// Cloudflare Agents SDK を使った、GitHub OAuth 認証付きの MCP サーバー。
// McpAgent は内部で Durable Object として動作し、状態を保持できる。
export class MyMCP extends McpAgent<Env, unknown, Props> {
  server = new McpServer({
    name: "mcp-server-with-cloudflare-agents-sdk",
    version: "0.0.0",
  });

  async init() {
    // 動作確認用のシンプルなツール: 2 つの数値を足す
    this.server.tool(
      "add",
      { a: z.number(), b: z.number() },
      async ({ a, b }) => ({
        content: [{ type: "text", text: String(a + b) }],
      }),
    );

    // もう一つの例: 文字列をそのまま返す echo ツール
    this.server.tool(
      "echo",
      { message: z.string() },
      async ({ message }) => ({
        content: [{ type: "text", text: message }],
      }),
    );

    // 認証されたユーザー情報を返す。props は OAuth の grant 由来。
    this.server.tool("whoami", {}, async () => ({
      content: [
        {
          type: "text",
          text: JSON.stringify(
            { login: this.props?.login, name: this.props?.name, email: this.props?.email },
            null,
            2,
          ),
        },
      ],
    }));
  }
}

// OAuthProvider が OAuth 2.1 の認可サーバーとして振る舞い、
// /mcp と /sse は有効なアクセストークンが無いと通さない。
export default new OAuthProvider({
  apiHandlers: {
    // Streamable HTTP transport (推奨)
    "/mcp": MyMCP.serve("/mcp"),
    // SSE transport (後方互換用)
    "/sse": MyMCP.serveSSE("/sse"),
  },
  defaultHandler: GitHubHandler,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/token",
  // MCP クライアントが自分自身を動的に登録できるようにする (RFC 7591)
  clientRegistrationEndpoint: "/register",
});
