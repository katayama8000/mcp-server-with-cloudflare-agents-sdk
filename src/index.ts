import { McpAgent } from "agents/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

// Cloudflare Agents SDK を使った authless (認証なし) の MCP サーバー。
// McpAgent は内部で Durable Object として動作し、状態を保持できる。
export class MyMCP extends McpAgent {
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
  }
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);

    // Streamable HTTP transport (推奨)
    if (url.pathname === "/mcp") {
      return MyMCP.serve("/mcp").fetch(request, env, ctx);
    }

    // SSE transport (後方互換用)
    if (url.pathname === "/sse" || url.pathname === "/sse/message") {
      return MyMCP.serveSSE("/sse").fetch(request, env, ctx);
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
