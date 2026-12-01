/**
 * codegen-proxy —— 第 2 层平台网关：把 7 个 codegen_* 工具的调用
 * 以 MCP Streamable HTTP 协议转发到自部署平台（CODEGEN_URL/mcp）。
 * V9.37: 新增 codegen_workbench_run / codegen_workbench_status（8 阶段编排 + AI 卡点建议）。
 *
 * 最小客户端实现：initialize → notifications/initialized → tools/call，
 * 兼容 JSON 与 SSE 两种响应形态，透传 mcp-session-id。
 */

export interface GatewayOptions {
  url: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export class CodegenGateway {
  private readonly url: string;
  private readonly token?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private sessionId: string | null = null;
  private nextId = 1;

  constructor(opts: GatewayOptions) {
    this.url = opts.url.replace(/\/+$/, "") + "/mcp";
    this.token = opts.token;
    this.timeoutMs = opts.timeoutMs ?? 120_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async post(body: unknown): Promise<{ json?: JsonRpcResponse; sessionId?: string; sse?: JsonRpcResponse[] }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`平台 ${res.status} ${res.statusText}: ${(await res.text()).slice(0, 200)}`);
      }
      const sid = res.headers.get("mcp-session-id") ?? undefined;
      const contentType = res.headers.get("content-type") ?? "";
      const text = await res.text();
      // notifications（如 initialized）返回 202 空体，直接跳过
      if (!text.trim()) return { sessionId: sid };
      if (contentType.includes("text/event-stream")) {
        const messages: JsonRpcResponse[] = [];
        for (const line of text.split("\n")) {
          if (line.startsWith("data:")) {
            const payload = line.slice(5).trim();
            if (payload) messages.push(JSON.parse(payload) as JsonRpcResponse);
          }
        }
        return { sse: messages, sessionId: sid };
      }
      return { json: JSON.parse(text) as JsonRpcResponse, sessionId: sid };
    } finally {
      clearTimeout(timer);
    }
  }

  private async request(method: string, params?: unknown): Promise<unknown> {
    const id = this.nextId++;
    const res = await this.post({ jsonrpc: "2.0", id, method, params });
    const candidates = res.sse ?? (res.json ? [res.json] : []);
    const matched = candidates.find((m) => m.id === id);
    if (!matched) throw new Error(`平台响应缺少 id=${id} 的结果（收到 ${candidates.length} 条消息）`);
    if (matched.error) throw new Error(`平台返回错误: ${matched.error.message}`);
    return matched.result;
  }

  private async notify(method: string): Promise<void> {
    await this.post({ jsonrpc: "2.0", method, params: {} });
  }

  /** 惰性会话：首次工具调用时握手 */
  private async ensureSession(): Promise<void> {
    if (this.sessionId) return;
    const res = await this.post({
      jsonrpc: "2.0",
      id: this.nextId++,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "majiang-codegen-mcp-gateway", version: "0.2.0" },
      },
    });
    if (res.sessionId) this.sessionId = res.sessionId;
    await this.notify("notifications/initialized");
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    await this.ensureSession();
    const result = (await this.request("tools/call", { name, arguments: args })) as {
      content?: Array<{ type: string; text?: string }>;
      isError?: boolean;
    };
    const text = (result.content ?? [])
      .map((c) => (c.type === "text" ? c.text : JSON.stringify(c)))
      .join("\n");
    return result.isError ? `工具返回错误:\n${text}` : text;
  }
}

/** 平台侧 7 个业务工具清单（与 GenMcpServiceImpl.TOOLS 对齐） */
export const PLATFORM_TOOLS = [
  {
    name: "codegen_spec_save",
    description: "保存 SDD 规格工件新版本（转发到自部署 Majiang CodeGen 平台）",
    argsSchema: {
      type: "object",
      properties: {
        projectId: { type: "integer", description: "项目ID" },
        artifactKey: { type: "string", description: "工件键（如 requirements/design/tasks）" },
        yamlMeta: { type: "string", description: "结构化元数据JSON字符串" },
        contentMd: { type: "string", description: "Markdown正文" },
      },
      required: ["projectId", "artifactKey", "contentMd"],
    },
  },
  {
    name: "codegen_spec_confirm",
    description: "确认 SDD 规格工件（必须显式 confirmed=true）",
    argsSchema: {
      type: "object",
      properties: {
        artifactId: { type: "integer", description: "工件ID" },
        confirmed: { type: "boolean", const: true, description: "必须显式确认为true" },
      },
      required: ["artifactId", "confirmed"],
    },
  },
  {
    name: "codegen_converge_run",
    description: "执行 Converge 规格对账（必须显式 confirmed=true）",
    argsSchema: {
      type: "object",
      properties: {
        projectId: { type: "integer", description: "项目ID" },
        confirmed: { type: "boolean", const: true, description: "必须显式确认为true" },
      },
      required: ["projectId", "confirmed"],
    },
  },
  {
    name: "codegen_pipeline_run",
    description: "启动已确认的生成流水线（必须显式 confirmed=true）",
    argsSchema: {
      type: "object",
      properties: {
        pipelineId: { type: "integer", description: "流水线任务ID" },
        confirmed: { type: "boolean", const: true, description: "必须显式确认为true" },
      },
      required: ["pipelineId", "confirmed"],
    },
  },
  {
    name: "codegen_pipeline_status",
    description: "查询生成流水线任务状态与步骤",
    argsSchema: {
      type: "object",
      properties: { pipelineId: { type: "integer", description: "流水线任务ID" } },
      required: ["pipelineId"],
    },
  },
  {
    name: "codegen_workbench_run",
    description: "启动并自动推进工作台 8 阶段编排（遇 GUARDRAIL/GATE 卡点可自动批准，需 confirmed=true）",
    argsSchema: {
      type: "object",
      properties: {
        runId: { type: "integer", description: "工作台运行ID" },
        confirmGuardrail: { type: "boolean", description: "GUARDRAIL 卡点是否自动批准（默认 true）" },
        confirmGate: { type: "boolean", description: "GATE 卡点是否自动批准（默认 true）" },
        confirmed: { type: "boolean", const: true, description: "必须显式确认为true" },
      },
      required: ["runId", "confirmed"],
    },
  },
  {
    name: "codegen_workbench_status",
    description: "查询工作台 8 阶段运行详情（含卡点 AI 建议）",
    argsSchema: {
      type: "object",
      properties: { runId: { type: "integer", description: "工作台运行ID" } },
      required: ["runId"],
    },
  },
] as const;
