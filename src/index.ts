import { createInterface } from "node:readline";
import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const currentFilePath = fileURLToPath(import.meta.url);
const repoRoot = join(dirname(currentFilePath), "..");
const pythonBin = process.env.PYTHON_BIN ?? "python3";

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

class BilkomAdapter {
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

    const { stdout } = await execFileAsync(pythonBin, args, {
      cwd: repoRoot,
      maxBuffer: 5 * 1024 * 1024
    });

    const parsed = JSON.parse(stdout) as PythonSearchSuccess | PythonSearchError;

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
        segments: connection.segments,
        sellUntilEpochMs: connection.sellUntilEpochMs,
        notes: connection.notes
      }))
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
            description: "Searches train connections through the experimental Bilkom adapter boundary.",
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
          }
        ]
      });
    case "tools/call": {
      const toolName = request.params?.name;
      const args = request.params?.arguments;

      if (toolName !== "search_connections") {
        return failure(id, -32601, "Unknown tool.", { toolName });
      }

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
