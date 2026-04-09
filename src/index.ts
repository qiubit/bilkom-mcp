import { createInterface } from "node:readline";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const currentFilePath = fileURLToPath(import.meta.url);
const repoRoot = join(dirname(currentFilePath), "..");
const pythonBin = process.env.PYTHON_BIN ?? "python3";
const handoffHost = process.env.HANDOFF_HOST ?? "127.0.0.1";
const preferredHandoffPort = Number(process.env.HANDOFF_PORT ?? "43123");
const configuredHandoffBaseUrl = process.env.HANDOFF_BASE_URL ?? null;
const handoffTtlMs = Number(process.env.HANDOFF_TTL_MS ?? `${15 * 60 * 1000}`);

type JsonRpcId = string | number | null;

type JsonRpcRequest = {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
};

type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
};

type SearchConnectionsInput = {
  from: string;
  to: string;
  date: string;
  time?: string;
  passengers?: number;
};

type PreparePurchaseInput = {
  from: string;
  to: string;
  date: string;
  time?: string;
  connectionIndex?: number;
  connectionId?: string;
};

type CreatePurchaseHandoffInput = PreparePurchaseInput;

type ConnectionResult = {
  id: string;
  provider: "bilkom";
  departureStation: string;
  arrivalStation: string;
  departureTime: string;
  arrivalTime: string;
  price: {
    amount: string | null;
    currency: "PLN";
    source: "mock" | "html";
  };
  purchase?: {
    action: string;
    method: "POST";
    fields: Record<string, string>;
  };
  segments?: Array<{
    from: string;
    to: string;
    departureTime: string;
    arrivalTime: string;
    train: string;
  }>;
  sellUntilEpochMs?: number;
  notes: string[];
};

type BilkomSearchResult = {
  mode: "stub" | "live";
  connections: ConnectionResult[];
  warnings: string[];
  debug: {
    reverseEngineeringReady: boolean;
    missingPieces: string[];
  };
};

type PythonSearchSuccess = {
  mode: "live";
  provider: "bilkom";
  searchUrl: string;
  resolvedStations: {
    from: { name: string; id: string; extId: string | null };
    to: { name: string; id: string; extId: string | null };
  };
  warnings: string[];
  connections: Array<{
    id: string;
    departureStation: string;
    arrivalStation: string;
    departureTime: string;
    arrivalTime: string;
    price: {
      amount: string | null;
      currency: "PLN";
      source: "html";
    };
    purchase?: {
      action: string;
      method: "POST";
      fields: Record<string, string>;
    };
    segments?: Array<{
      from: string;
      to: string;
      departureTime: string;
      arrivalTime: string;
      train: string;
    }>;
    sellUntilEpochMs?: number;
    notes: string[];
  }>;
};

type PythonSearchError = {
  mode: "error";
  error: string;
  message: string;
};

type PythonPreparePurchaseSuccess = {
  mode: "purchase_ready";
  provider: "bilkom";
  searchUrl: string;
  warnings: string[];
  selectedConnectionIndex: number;
  selectedConnection: ConnectionResult;
  purchase: {
    action: string;
    method: "POST";
    fields: Record<string, string>;
  };
  cartPreview: {
    url: string;
    status: number;
    title: string | null;
    containsCartKeyword: boolean;
    containsPassengerKeyword: boolean;
    containsLoginKeyword: boolean;
    containsPaymentKeyword: boolean;
    snippet: string;
  };
};

type PurchaseHandoffRecord = {
  token: string;
  createdAt: number;
  expiresAt: number;
  purchase: PythonPreparePurchaseSuccess["purchase"];
  selectedConnection: PythonPreparePurchaseSuccess["selectedConnection"];
};

type PurchaseHandoffSuccess = PythonPreparePurchaseSuccess & {
  handoff: {
    token: string;
    url: string;
    expiresAt: string;
  };
};

const handoffStore = new Map<string, PurchaseHandoffRecord>();
let handoffServerReady: Promise<void> | null = null;
let handoffServer: Server | null = null;
let activeHandoffBaseUrl = configuredHandoffBaseUrl;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function cleanupExpiredHandoffs(): void {
  const now = Date.now();

  for (const [token, record] of handoffStore.entries()) {
    if (record.expiresAt <= now) {
      handoffStore.delete(token);
    }
  }
}

function renderHandoffPage(record: PurchaseHandoffRecord): string {
  const inputs = Object.entries(record.purchase.fields)
    .map(([name, value]) => `      <input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
    .join("\n");

  return `<!DOCTYPE html>
<html lang="pl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Przekierowanie do Bilkom</title>
  <style>
    :root {
      color-scheme: light;
      font-family: ui-sans-serif, system-ui, sans-serif;
    }
    body {
      margin: 0;
      background: #f4f7fb;
      color: #123;
    }
    main {
      max-width: 42rem;
      margin: 8vh auto;
      padding: 2rem;
      background: white;
      border-radius: 1rem;
      box-shadow: 0 1rem 3rem rgba(16, 42, 67, 0.12);
    }
    h1 {
      margin-top: 0;
    }
    p, li {
      line-height: 1.5;
    }
    .meta {
      padding: 1rem;
      background: #eef4fb;
      border-radius: 0.75rem;
      margin: 1rem 0 1.5rem;
    }
    button {
      background: #164274;
      color: white;
      border: 0;
      border-radius: 999px;
      padding: 0.9rem 1.25rem;
      font: inherit;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <main>
    <h1>Przekierowanie do Bilkom</h1>
    <p>Za chwilę otworzy się oficjalny koszyk Bilkom dla wybranego połączenia.</p>
    <div class="meta">
      <strong>${escapeHtml(record.selectedConnection.departureStation)} -> ${escapeHtml(record.selectedConnection.arrivalStation)}</strong><br>
      Odjazd: ${escapeHtml(record.selectedConnection.departureTime)}<br>
      Przyjazd: ${escapeHtml(record.selectedConnection.arrivalTime)}
    </div>
    <form id="handoff-form" method="${escapeHtml(record.purchase.method)}" action="${escapeHtml(record.purchase.action)}">
${inputs}
      <button type="submit">Kontynuuj zakup w Bilkom</button>
    </form>
    <p>Jeśli nic się nie stanie automatycznie, kliknij przycisk powyżej.</p>
  </main>
  <script>
    window.addEventListener("load", function () {
      document.getElementById("handoff-form")?.submit();
    });
  </script>
</body>
</html>`;
}

function ensureHandoffServer(): Promise<void> {
  if (handoffServerReady) {
    return handoffServerReady;
  }

  handoffServerReady = new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      cleanupExpiredHandoffs();

      const baseUrl = activeHandoffBaseUrl ?? `http://${handoffHost}:${preferredHandoffPort}`;
      const requestUrl = new URL(request.url ?? "/", baseUrl);

      if (requestUrl.pathname === "/health") {
        response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        response.end("ok");
        return;
      }

      const match = /^\/handoff\/([a-z0-9-]+)$/i.exec(requestUrl.pathname);

      if (!match) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("Not found.");
        return;
      }

      const token = match[1];
      const record = handoffStore.get(token);

      if (!record) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("Handoff token not found.");
        return;
      }

      if (record.expiresAt <= Date.now()) {
        handoffStore.delete(token);
        response.writeHead(410, { "content-type": "text/plain; charset=utf-8" });
        response.end("Handoff token expired.");
        return;
      }

      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(renderHandoffPage(record));
    });

    const startListening = (port: number): void => {
      server.listen(port, handoffHost, () => {
        const address = server.address();

        if (!configuredHandoffBaseUrl && address && typeof address === "object") {
          activeHandoffBaseUrl = `http://${handoffHost}:${address.port}`;
        } else if (configuredHandoffBaseUrl) {
          activeHandoffBaseUrl = configuredHandoffBaseUrl;
        }

        handoffServer = server;
        process.stderr.write(`[bilkom-mcp] handoff server listening on ${activeHandoffBaseUrl}\n`);
        resolve();
      });
    };

    server.once("error", (error) => {
      if ((error as NodeJS.ErrnoException).code === "EADDRINUSE" && !configuredHandoffBaseUrl) {
        server.removeAllListeners("error");
        startListening(0);
        return;
      }

      handoffServerReady = null;
      reject(error);
    });

    startListening(preferredHandoffPort);
  });

  return handoffServerReady;
}

async function createPurchaseHandoff(prepared: PythonPreparePurchaseSuccess): Promise<PurchaseHandoffSuccess["handoff"]> {
  await ensureHandoffServer();
  cleanupExpiredHandoffs();

  const token = randomUUID();
  const now = Date.now();
  const expiresAt = now + handoffTtlMs;

  handoffStore.set(token, {
    token,
    createdAt: now,
    expiresAt,
    purchase: prepared.purchase,
    selectedConnection: prepared.selectedConnection
  });

  return {
    token,
    url: `${activeHandoffBaseUrl}/handoff/${token}`,
    expiresAt: new Date(expiresAt).toISOString()
  };
}

class BilkomAdapter {
  private async runPython<T>(args: string[]): Promise<T | PythonSearchError> {
    try {
      const { stdout } = await execFileAsync(pythonBin, args, {
        cwd: repoRoot,
        maxBuffer: 5 * 1024 * 1024
      });

      return JSON.parse(stdout) as T | PythonSearchError;
    } catch (error) {
      const stdout = typeof (error as { stdout?: unknown }).stdout === "string"
        ? (error as { stdout: string }).stdout
        : "";

      if (stdout) {
        return JSON.parse(stdout) as T | PythonSearchError;
      }

      throw error;
    }
  }

  async searchConnections(input: SearchConnectionsInput): Promise<BilkomSearchResult> {
    const pythonScript = join(repoRoot, "python", "bilkom_search.py");
    const args = [
      pythonScript,
      "--from",
      input.from,
      "--to",
      input.to,
      "--date",
      input.date,
      "--limit",
      "5"
    ];

    if (input.time) {
      args.push("--time", input.time);
    }

    const parsed = await this.runPython<PythonSearchSuccess>(args);

    if (parsed.mode === "error") {
      throw new Error(`${parsed.error}: ${parsed.message}`);
    }

    return {
      mode: "live",
      warnings: parsed.warnings,
      debug: {
        reverseEngineeringReady: true,
        missingPieces: [
          "purchase flow",
          "refund flow",
          "passenger-specific pricing and discounts",
          "hardening HTML parser against Bilkom markup changes"
        ]
      },
      connections: parsed.connections.map((connection) => ({
        id: connection.id,
        provider: "bilkom",
        departureStation: connection.departureStation,
        arrivalStation: connection.arrivalStation,
        departureTime: connection.departureTime,
        arrivalTime: connection.arrivalTime,
        price: connection.price,
        purchase: connection.purchase,
        segments: connection.segments,
        sellUntilEpochMs: connection.sellUntilEpochMs,
        notes: connection.notes
      }))
    };
  }

  async preparePurchase(input: PreparePurchaseInput): Promise<PythonPreparePurchaseSuccess> {
    const pythonScript = join(repoRoot, "python", "bilkom_search.py");
    const args = [
      pythonScript,
      "--from",
      input.from,
      "--to",
      input.to,
      "--date",
      input.date,
      "--limit",
      "10",
      "--prepare-purchase",
      "--connection-index",
      String(input.connectionIndex ?? 0)
    ];

    if (input.time) {
      args.push("--time", input.time);
    }

    if (input.connectionId) {
      args.push("--connection-id", input.connectionId);
    }

    const parsed = await this.runPython<PythonPreparePurchaseSuccess>(args);

    if (parsed.mode === "error") {
      throw new Error(`${parsed.error}: ${parsed.message}`);
    }

    return parsed;
  }

  async createPurchaseHandoff(input: CreatePurchaseHandoffInput): Promise<PurchaseHandoffSuccess> {
    const prepared = await this.preparePurchase(input);
    const handoff = await createPurchaseHandoff(prepared);

    return {
      ...prepared,
      handoff
    };
  }
}

const serverInfo = {
  name: "bilkom-mcp",
  version: "0.1.0"
};

const adapter = new BilkomAdapter();

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

function isSearchConnectionsInput(value: unknown): value is SearchConnectionsInput {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  const passengers = candidate.passengers;
  const time = candidate.time;

  return typeof candidate.from === "string" &&
    typeof candidate.to === "string" &&
    typeof candidate.date === "string" &&
    (time === undefined || typeof time === "string") &&
    (passengers === undefined || typeof passengers === "number");
}

function isPreparePurchaseInput(value: unknown): value is PreparePurchaseInput {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  const connectionIndex = candidate.connectionIndex;
  const connectionId = candidate.connectionId;
  const time = candidate.time;

  return typeof candidate.from === "string" &&
    typeof candidate.to === "string" &&
    typeof candidate.date === "string" &&
    (time === undefined || typeof time === "string") &&
    (connectionIndex === undefined || typeof connectionIndex === "number") &&
    (connectionId === undefined || typeof connectionId === "string");
}

function isCreatePurchaseHandoffInput(value: unknown): value is CreatePurchaseHandoffInput {
  return isPreparePurchaseInput(value);
}

function success(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    result
  };
}

function failure(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code,
      message,
      data
    }
  };
}

async function handleRequest(request: JsonRpcRequest): Promise<JsonRpcResponse | null> {
  const id = request.id ?? null;

  switch (request.method) {
    case "initialize":
      return success(id, {
        protocolVersion: "2024-11-05",
        serverInfo,
        capabilities: {
          tools: {}
        }
      });
    case "notifications/initialized":
      return null;
    case "tools/list":
      return success(id, {
        tools: [
          {
            name: "search_connections",
            description: "Step 1 of the Bilkom flow. Searches train connections and returns candidate results with IDs. After the user picks one option, call create_purchase_handoff with the chosen connectionId or connectionIndex.",
            inputSchema: {
              type: "object",
              properties: {
                from: { type: "string", description: "Departure station name." },
                to: { type: "string", description: "Arrival station name." },
                date: { type: "string", description: "Departure date in YYYY-MM-DD format." },
                time: { type: "string", description: "Departure time in HH:MM format. Defaults to 08:00." },
                passengers: { type: "number", description: "Number of passengers." }
              },
              required: ["from", "to", "date"],
              additionalProperties: false
            }
          },
          {
            name: "prepare_purchase",
            description: "Step 2 of the Bilkom flow. Re-runs the search in one session, selects the chosen connection, posts it to Bilkom /koszyk, and verifies that the official cart page opens. Prefer passing connectionId from search_connections for a stable match, and reuse the exact same from/to/date/time values as in the original search.",
            inputSchema: {
              type: "object",
              properties: {
                from: { type: "string", description: "Departure station name." },
                to: { type: "string", description: "Arrival station name." },
                date: { type: "string", description: "Departure date in YYYY-MM-DD format." },
                time: { type: "string", description: "Departure time in HH:MM format. Defaults to 08:00." },
                connectionIndex: { type: "number", description: "Zero-based index of the connection to prepare for purchase." },
                connectionId: { type: "string", description: "Preferred stable ID of the chosen connection from search_connections." }
              },
              required: ["from", "to", "date"],
              additionalProperties: false
            }
          },
          {
            name: "create_purchase_handoff",
            description: "Step 3 of the Bilkom flow. Creates a temporary handoff URL that auto-submits the chosen Bilkom purchase form, so the user can continue in the official Bilkom checkout. Prefer passing connectionId from search_connections for a stable match, and reuse the exact same from/to/date/time values as in the original search.",
            inputSchema: {
              type: "object",
              properties: {
                from: { type: "string", description: "Departure station name." },
                to: { type: "string", description: "Arrival station name." },
                date: { type: "string", description: "Departure date in YYYY-MM-DD format." },
                time: { type: "string", description: "Departure time in HH:MM format. Defaults to 08:00." },
                connectionIndex: { type: "number", description: "Zero-based index of the connection to prepare for purchase." },
                connectionId: { type: "string", description: "Preferred stable ID of the chosen connection from search_connections." }
              },
              required: ["from", "to", "date"],
              additionalProperties: false
            }
          }
        ]
      });
    case "tools/call": {
      const toolName = request.params?.name;
      const args = request.params?.arguments;

      if (toolName === "search_connections") {
        if (!isSearchConnectionsInput(args)) {
          return failure(id, -32602, "Invalid arguments for search_connections.", {
            expected: {
              from: "string",
              to: "string",
              date: "YYYY-MM-DD",
              time: "HH:MM?",
              passengers: "number?"
            }
          });
        }

        const result = await adapter.searchConnections(args);

        return success(id, {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2)
            }
          ],
          structuredContent: result
        });
      }

      if (toolName === "prepare_purchase") {
        if (!isPreparePurchaseInput(args)) {
          return failure(id, -32602, "Invalid arguments for prepare_purchase.", {
            expected: {
              from: "string",
              to: "string",
              date: "YYYY-MM-DD",
              time: "HH:MM?",
              connectionIndex: "number?",
              connectionId: "string?"
            }
          });
        }

        const result = await adapter.preparePurchase(args);

        return success(id, {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2)
            }
          ],
          structuredContent: result
        });
      }

      if (toolName === "create_purchase_handoff") {
        if (!isCreatePurchaseHandoffInput(args)) {
          return failure(id, -32602, "Invalid arguments for create_purchase_handoff.", {
            expected: {
              from: "string",
              to: "string",
              date: "YYYY-MM-DD",
              time: "HH:MM?",
              connectionIndex: "number?",
              connectionId: "string?"
            }
          });
        }

        const result = await adapter.createPurchaseHandoff(args);

        return success(id, {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2)
            }
          ],
          structuredContent: result
        });
      }

      {
        return failure(id, -32601, "Unknown tool.", { toolName });
      }
    }
    default:
      return failure(id, -32601, "Method not found.", { method: request.method });
  }
}

function writeMessage(message: JsonRpcResponse): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const rl = createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

rl.on("line", async (line) => {
  if (!line.trim()) {
    return;
  }

  let request: JsonRpcRequest;

  try {
    request = JSON.parse(line) as JsonRpcRequest;
  } catch (error) {
    writeMessage(failure(null, -32700, "Parse error.", {
      detail: error instanceof Error ? error.message : String(error)
    }));
    return;
  }

  try {
    const response = await handleRequest(request);

    if (response) {
      writeMessage(response);
    }
  } catch (error) {
    writeMessage(failure(request.id ?? null, -32000, "Unhandled server error.", {
      detail: error instanceof Error ? error.message : String(error)
    }));
  }
});

process.stderr.write("[bilkom-mcp] listening on stdio\n");
