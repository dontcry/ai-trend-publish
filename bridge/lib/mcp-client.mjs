// MCP 客户端：按实测契约调用 AiToEarn /api/unified/mcp，零外部依赖。
// 实测要点：POST；Bearer INTERNAL_TOKEN；必须带 Accept: application/json, text/event-stream；缺 Accept 返回 406。
import { McpError } from "./errors.mjs";

export function parseMcpResponse(text) {
  if (typeof text !== "string" || !text.trim()) {
    throw new McpError("MCP 返回空响应");
  }
  const trimmed = text.trim();
  // 优先按纯 JSON 解析（application/json）。
  if (trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // 落到 SSE 解析。
    }
  }
  // MCP Streamable HTTP 也可能返回 SSE：取最后一条 data: 的 JSON。
  const dataLines = trimmed
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim());
  if (!dataLines.length) {
    throw new McpError("MCP 响应既不是 JSON 也不是 SSE", { raw: trimmed.slice(0, 200) });
  }
  let last = null;
  for (const line of dataLines) {
    if (line === "[DONE]") continue;
    try {
      last = JSON.parse(line);
    } catch {
      // 忽略非 JSON 的 data 片段。
    }
  }
  if (!last) throw new McpError("MCP SSE 中无有效 JSON 载荷");
  return last;
}

export class McpClient {
  constructor({
    baseUrl = "http://aitoearn-server:3002",
    token,
    fetchImpl = globalThis.fetch,
    timeoutMs = 10000,
  } = {}) {
    if (!token) throw new McpError("MCP token（INTERNAL_TOKEN）必填，JWT_SECRET 不能当 token 用");
    this.endpoint = `${String(baseUrl).replace(/\/$/, "")}/api/unified/mcp`;
    this.token = token;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this._id = 0;
  }

  async rpc(method, params = {}) {
    const payload = { jsonrpc: "2.0", method, id: ++this._id };
    if (params && Object.keys(params).length) payload.params = params;

    let res;
    try {
      res = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${this.token}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new McpError("MCP 请求失败（网络/超时）", { message: String(error?.message ?? error) });
    }

    if (res.status === 401) throw new McpError("MCP 401：缺少或无效的 Bearer token");
    if (res.status === 406) throw new McpError("MCP 406：缺少 Accept: application/json, text/event-stream");
    if (!res.ok) {
      throw new McpError(`MCP HTTP ${res.status}`, { status: res.status });
    }

    const body = await res.text();
    let parsed;
    try {
      parsed = parseMcpResponse(body);
    } catch (error) {
      throw new McpError("MCP 响应解析失败", { message: error.message, raw: body.slice(0, 200) });
    }
    if (parsed.error) {
      throw new McpError("MCP RPC 错误", { code: parsed.error.code, message: parsed.error.message });
    }
    return parsed.result;
  }

  async listTools() {
    const result = await this.rpc("tools/list");
    return Array.isArray(result?.tools) ? result.tools : [];
  }

  async callTool(name, args = {}) {
    const result = await this.rpc("tools/call", { name, arguments: args });
    // MCP 工具结果可能包在 content[0].text 里（JSON 字符串）。
    if (result?.content && Array.isArray(result.content)) {
      const textItem = result.content.find((item) => item.type === "text" && typeof item.text === "string");
      if (textItem) {
        try {
          return { ...JSON.parse(textItem.text), _raw: result };
        } catch {
          return { text: textItem.text, _raw: result };
        }
      }
    }
    return result ?? {};
  }
}
