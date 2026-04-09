import { createInterface } from "node:readline";
import process from "node:process";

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
    amount: string;
    currency: "PLN";
    source: "mock";
  };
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

class BilkomAdapter {
  async searchConnections(input: SearchConnectionsInput): Promise<BilkomSearchResult> {
    return {
      mode: "stub",
      warnings: [
        "Bilkom adapter is running in stub mode.",
        "Live search is intentionally disabled until request shape, anti-bot behavior, and TOS risk are understood."
      ],
      debug: {
        reverseEngineeringReady: false,
        missingPieces: [
          "search request endpoint and payload contract",
          "session and anti-bot requirements",
          "station identifiers and normalization rules",
          "fare and seat availability parsing"
        ]
      },
      connections: [
        {
          id: `stub:${slugify(input.from)}:${slugify(input.to)}:${input.date}:1`,
          provider: "bilkom",
          departureStation: input.from,
          arrivalStation: input.to,
          departureTime: `${input.date}T08:00:00+02:00`,
          arrivalTime: `${input.date}T10:41:00+02:00`,
          price: {
            amount: "79.00",
            currency: "PLN",
            source: "mock"
          },
          notes: [
            "Synthetic response for MCP contract testing.",
            `Passenger count requested: ${input.passengers ?? 1}.`
          ]
        }
      ]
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

  return typeof candidate.from === "string" &&
    typeof candidate.to === "string" &&
    typeof candidate.date === "string" &&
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
