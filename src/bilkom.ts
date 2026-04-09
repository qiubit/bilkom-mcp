import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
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

export type SearchConnectionsInput = {
  from: string;
  to: string;
  date: string;
  time?: string;
  passengers?: number;
};

export type PreparePurchaseInput = {
  from: string;
  to: string;
  date: string;
  time?: string;
  connectionIndex?: number;
  connectionId?: string;
};

export type CreatePurchaseHandoffInput = PreparePurchaseInput;

export type ConnectionResult = {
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

export type BilkomSearchResult = {
  mode: "stub" | "live";
  query: {
    from: string;
    to: string;
    date: string;
    time: string | null;
    passengers: number | null;
  };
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

export type PythonPreparePurchaseSuccess = {
  mode: "purchase_ready";
  provider: "bilkom";
  searchUrl: string;
  resolvedStations: {
    from: { name: string; id: string; extId: string | null };
    to: { name: string; id: string; extId: string | null };
  };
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

export type PurchaseHandoffSuccess = PythonPreparePurchaseSuccess & {
  handoff: {
    token: string;
    url: string;
    expiresAt: string;
  };
};

const handoffStore = new Map<string, PurchaseHandoffRecord>();
let handoffServerReady: Promise<void> | null = null;
let activeHandoffBaseUrl = configuredHandoffBaseUrl;
let handoffServer: Server | null = null;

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
      font-family: "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Palatino, serif;
    }
    body {
      margin: 0;
      background:
        radial-gradient(circle at top left, rgba(22, 66, 116, 0.18), transparent 30rem),
        linear-gradient(180deg, #f4f7fb 0%, #ebf0f7 100%);
      color: #16324f;
    }
    main {
      max-width: 42rem;
      margin: 8vh auto;
      padding: 2rem;
      background: rgba(255, 255, 255, 0.96);
      border: 1px solid rgba(22, 66, 116, 0.12);
      border-radius: 1rem;
      box-shadow: 0 1rem 3rem rgba(16, 42, 67, 0.12);
    }
    h1 {
      margin-top: 0;
      font-size: 2rem;
    }
    p {
      line-height: 1.55;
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

async function runPython<T>(args: string[]): Promise<T | PythonSearchError> {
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

function mapConnections(connections: PythonSearchSuccess["connections"]): ConnectionResult[] {
  return connections.map((connection) => ({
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
  }));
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

export async function searchConnections(input: SearchConnectionsInput): Promise<BilkomSearchResult> {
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

  const parsed = await runPython<PythonSearchSuccess>(args);

  if (parsed.mode === "error") {
    throw new Error(`${parsed.error}: ${parsed.message}`);
  }

  return {
    mode: "live",
    query: {
      from: input.from,
      to: input.to,
      date: input.date,
      time: input.time ?? null,
      passengers: input.passengers ?? null
    },
    warnings: parsed.warnings,
    debug: {
      reverseEngineeringReady: true,
      missingPieces: [
        "purchase flow hardening",
        "refund flow",
        "passenger-specific pricing and discounts",
        "hardening HTML parser against Bilkom markup changes"
      ]
    },
    connections: mapConnections(parsed.connections)
  };
}

export async function preparePurchase(input: PreparePurchaseInput): Promise<PythonPreparePurchaseSuccess> {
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

  const parsed = await runPython<PythonPreparePurchaseSuccess>(args);

  if (parsed.mode === "error") {
    throw new Error(`${parsed.error}: ${parsed.message}`);
  }

  return parsed;
}

export async function createPurchaseHandoff(input: CreatePurchaseHandoffInput): Promise<PurchaseHandoffSuccess> {
  const prepared = await preparePurchase(input);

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
    ...prepared,
    handoff: {
      token,
      url: `${activeHandoffBaseUrl}/handoff/${token}`,
      expiresAt: new Date(expiresAt).toISOString()
    }
  };
}

export function getRepoRoot(): string {
  return repoRoot;
}

export function getHandoffServerUrl(): string | null {
  return activeHandoffBaseUrl;
}

export async function stopHandoffServer(): Promise<void> {
  if (!handoffServer) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    handoffServer?.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });

  handoffServer = null;
  handoffServerReady = null;
}
