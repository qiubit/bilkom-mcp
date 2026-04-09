import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod/v4";

import {
  createPurchaseHandoff,
  getRepoRoot,
  preparePurchase,
  searchConnections,
  stopHandoffServer
} from "./bilkom.ts";

const currentFilePath = fileURLToPath(import.meta.url);
const repoRoot = getRepoRoot();
const appDistDir = join(repoRoot, "src", "apps", "dist");

const searchInputSchema = {
  from: z.string().describe("Departure station name."),
  to: z.string().describe("Arrival station name."),
  date: z.string().describe("Departure date in YYYY-MM-DD format."),
  time: z.string().optional().describe("Departure time in HH:MM format. Defaults to 08:00."),
  passengers: z.number().optional().describe("Number of passengers.")
};

const purchaseInputSchema = {
  from: z.string().describe("Departure station name."),
  to: z.string().describe("Arrival station name."),
  date: z.string().describe("Departure date in YYYY-MM-DD format."),
  time: z.string().optional().describe("Departure time in HH:MM format. Must match the original search when reusing connectionId."),
  connectionIndex: z.number().optional().describe("Zero-based index of the chosen connection."),
  connectionId: z.string().optional().describe("Preferred stable connection ID returned by search_connections.")
};

async function readAppHtml(fileName: string, title: string): Promise<string> {
  const path = join(appDistDir, fileName);

  try {
    return await readFile(path, "utf8");
  } catch {
    return `<!DOCTYPE html>
<html lang="pl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>
    body {
      margin: 0;
      padding: 24px;
      font-family: "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Palatino, serif;
      background: linear-gradient(180deg, #f7f4ec 0%, #f1ede3 100%);
      color: #233142;
    }
    article {
      max-width: 42rem;
      margin: 0 auto;
      background: rgba(255, 255, 255, 0.94);
      border-radius: 18px;
      padding: 24px;
      box-shadow: 0 18px 40px rgba(35, 49, 66, 0.12);
    }
    code {
      background: #f0efe8;
      padding: 0.1rem 0.3rem;
      border-radius: 0.35rem;
    }
  </style>
</head>
<body>
  <article>
    <h1>${title}</h1>
    <p>Brakuje zbudowanego widoku MCP App. Uruchom <code>npm run build:apps</code>, a potem zrestartuj serwer MCP.</p>
  </article>
</body>
</html>`;
  }
}

function textSummaryFromSearch(result: Awaited<ReturnType<typeof searchConnections>>): string {
  const lines = result.connections.slice(0, 5).map((connection, index) => {
    const price = connection.price.amount ? `${connection.price.amount} PLN` : "cena w kolejnym kroku";
    return `${index + 1}. ${connection.departureStation} ${connection.departureTime} -> ${connection.arrivalStation} ${connection.arrivalTime} (${price})`;
  });

  return [
    `Znalezione połączenia: ${result.query.from} -> ${result.query.to} (${result.query.date}${result.query.time ? ` ${result.query.time}` : ""})`,
    ...lines
  ].join("\n");
}

function textSummaryFromHandoff(result: Awaited<ReturnType<typeof createPurchaseHandoff>>): string {
  return [
    `Przygotowano handoff zakupu dla połączenia ${result.selectedConnection.departureStation} -> ${result.selectedConnection.arrivalStation}.`,
    `Koszyk Bilkom: ${result.cartPreview.title ?? "otwarty"}.`,
    `Link do kontynuacji: ${result.handoff.url}`
  ].join("\n");
}

export function createBilkomServer(): McpServer {
  const server = new McpServer({
    name: "bilkom-mcp",
    version: "0.2.0"
  });

  registerAppResource(
    server,
    "Bilkom Connections App",
    "ui://bilkom/connections.html",
    {
      description: "Interactive list of Bilkom search results with purchase buttons."
    },
    async () => ({
      contents: [
        {
          uri: "ui://bilkom/connections.html",
          mimeType: RESOURCE_MIME_TYPE,
          text: await readAppHtml("connections.html", "Bilkom Connections")
        }
      ]
    })
  );

  registerAppResource(
    server,
    "Bilkom Purchase Handoff App",
    "ui://bilkom/purchase-handoff.html",
    {
      description: "Interactive purchase handoff summary with redirect action."
    },
    async () => ({
      contents: [
        {
          uri: "ui://bilkom/purchase-handoff.html",
          mimeType: RESOURCE_MIME_TYPE,
          text: await readAppHtml("purchase-handoff.html", "Bilkom Purchase Handoff")
        }
      ]
    })
  );

  registerAppTool(
    server,
    "search_connections",
    {
      title: "Search Bilkom Connections",
      description: "Step 1 of the Bilkom flow. Search train connections, show them in a widget, and let the user choose one for purchase handoff.",
      inputSchema: searchInputSchema,
      _meta: {
        ui: {
          resourceUri: "ui://bilkom/connections.html"
        }
      }
    },
    async (args) => {
      const result = await searchConnections(args);

      return {
        content: [
          {
            type: "text",
            text: textSummaryFromSearch(result)
          }
        ],
        structuredContent: result
      };
    }
  );

  server.registerTool(
    "prepare_purchase",
    {
      title: "Prepare Bilkom Purchase",
      description: "Step 2 of the Bilkom flow. Re-run the search in one session, select the chosen connection, and verify that Bilkom opens the official cart.",
      inputSchema: purchaseInputSchema
    },
    async (args) => {
      const result = await preparePurchase(args);

      return {
        content: [
          {
            type: "text",
            text: `Bilkom cart preview: ${result.cartPreview.title ?? "opened"}.`
          }
        ],
        structuredContent: result
      };
    }
  );

  registerAppTool(
    server,
    "create_purchase_handoff",
    {
      title: "Create Bilkom Purchase Handoff",
      description: "Step 3 of the Bilkom flow. Create a temporary handoff URL that lets the user continue checkout in the official Bilkom cart.",
      inputSchema: purchaseInputSchema,
      _meta: {
        ui: {
          resourceUri: "ui://bilkom/purchase-handoff.html"
        }
      }
    },
    async (args) => {
      const result = await createPurchaseHandoff(args);

      return {
        content: [
          {
            type: "text",
            text: textSummaryFromHandoff(result)
          }
        ],
        structuredContent: result
      };
    }
  );

  return server;
}

export async function main(): Promise<void> {
  const server = createBilkomServer();
  const transport = new StdioServerTransport();

  process.stderr.write("[bilkom-mcp] listening on stdio\n");

  const shutdown = async () => {
    await stopHandoffServer();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await server.connect(transport);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    process.stderr.write(`Server error: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exit(1);
  });
}
