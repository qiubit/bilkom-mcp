import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";

type ConnectionResult = {
  id: string;
  departureStation: string;
  arrivalStation: string;
  departureTime: string;
  arrivalTime: string;
  price: {
    amount: string | null;
    currency: "PLN";
  };
  segments?: Array<{
    from: string;
    to: string;
    departureTime: string;
    arrivalTime: string;
    train: string;
  }>;
  notes: string[];
};

type SearchWidgetState = {
  query: {
    from: string;
    to: string;
    date: string;
    time: string | null;
  };
  warnings: string[];
  connections: ConnectionResult[];
};

const app = new App(
  { name: "bilkom-connections-app", version: "0.1.0" },
  { availableDisplayModes: ["inline", "fullscreen"] }
);

const root = document.getElementById("app");
let state: SearchWidgetState | null = null;
let selectedConnectionId: string | null = null;
let statusMessage = "Czekam na wyniki wyszukiwania.";

function minutesBetween(start: string, end: string): number {
  return Math.round((Date.parse(end) - Date.parse(start)) / 60000);
}

function formatDuration(start: string, end: string): string {
  const total = minutesBetween(start, end);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;

  if (hours <= 0) {
    return `${minutes} min`;
  }

  return `${hours} h ${minutes.toString().padStart(2, "0")} min`;
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat("pl-PL", {
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function render(): void {
  if (!root) {
    return;
  }

  if (!state) {
    root.innerHTML = `
      <style>${styles}</style>
      <section class="shell">
        <div class="hero">
          <p class="eyebrow">Bilkom Search</p>
          <h1>Połączenia kolejowe</h1>
          <p class="lede">${escapeHtml(statusMessage)}</p>
        </div>
      </section>
    `;
    return;
  }

  const warningHtml = state.warnings.length
    ? `<div class="banner">${state.warnings.map((warning) => `<p>${escapeHtml(warning)}</p>`).join("")}</div>`
    : "";

  const cardsHtml = state.connections.map((connection, index) => {
    const isBusy = selectedConnectionId === connection.id;
    const segments = connection.segments?.map((segment) => `
      <li>
        <strong>${escapeHtml(segment.train)}</strong>
        <span>${escapeHtml(segment.from)} ${formatTime(segment.departureTime)} -> ${escapeHtml(segment.to)} ${formatTime(segment.arrivalTime)}</span>
      </li>
    `).join("") ?? "";

    return `
      <article class="connection-card">
        <div class="card-top">
          <div>
            <p class="card-index">Opcja ${index + 1}</p>
            <h2>${escapeHtml(connection.departureStation)} -> ${escapeHtml(connection.arrivalStation)}</h2>
          </div>
          <div class="price-pill">
            ${connection.price.amount ? `${escapeHtml(connection.price.amount)} ${escapeHtml(connection.price.currency)}` : "Cena w kolejnym kroku"}
          </div>
        </div>
        <div class="timeline">
          <div>
            <span class="time">${formatTime(connection.departureTime)}</span>
            <span class="label">${escapeHtml(connection.departureStation)}</span>
          </div>
          <div class="duration">${formatDuration(connection.departureTime, connection.arrivalTime)}</div>
          <div>
            <span class="time">${formatTime(connection.arrivalTime)}</span>
            <span class="label">${escapeHtml(connection.arrivalStation)}</span>
          </div>
        </div>
        ${segments ? `<ol class="segments">${segments}</ol>` : ""}
        ${connection.notes.length ? `<div class="notes">${connection.notes.map((note) => `<p>${escapeHtml(note)}</p>`).join("")}</div>` : ""}
        <div class="actions">
          <button class="primary" data-connection-id="${escapeHtml(connection.id)}" ${isBusy ? "disabled" : ""}>
            ${isBusy ? "Przygotowuję zakup..." : "Wybierz to połączenie"}
          </button>
        </div>
      </article>
    `;
  }).join("");

  root.innerHTML = `
    <style>${styles}</style>
    <section class="shell">
      <div class="hero">
        <p class="eyebrow">Bilkom Search</p>
        <h1>${escapeHtml(state.query.from)} -> ${escapeHtml(state.query.to)}</h1>
        <p class="lede">Wyniki dla ${escapeHtml(state.query.date)}${state.query.time ? ` o ${escapeHtml(state.query.time)}` : ""}. Wybór połączenia uruchomi purchase handoff i powinien otworzyć drugi widget z linkiem do checkoutu.</p>
      </div>
      ${warningHtml}
      <div class="cards">${cardsHtml}</div>
      <p class="footer-note">${escapeHtml(statusMessage)}</p>
    </section>
  `;

  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-connection-id]")) {
    button.addEventListener("click", async () => {
      if (!state) {
        return;
      }

      const connectionId = button.dataset.connectionId;

      if (!connectionId) {
        return;
      }

      selectedConnectionId = connectionId;
      statusMessage = "Wywołuję create_purchase_handoff dla wybranego połączenia.";
      render();

      try {
        await app.callServerTool({
          name: "create_purchase_handoff",
          arguments: {
            from: state.query.from,
            to: state.query.to,
            date: state.query.date,
            time: state.query.time ?? undefined,
            connectionId
          }
        });

        statusMessage = "Purchase handoff wywołany. Jeśli host wspiera MCP Apps, poniżej powinien pojawić się widget z linkiem do checkoutu.";
      } catch (error) {
        statusMessage = error instanceof Error
          ? `Nie udało się przygotować handoffu: ${error.message}`
          : "Nie udało się przygotować handoffu.";
      } finally {
        selectedConnectionId = null;
        render();
      }
    });
  }
}

app.onhostcontextchanged = (context) => {
  if (context.theme) {
    applyDocumentTheme(context.theme);
  }

  if (context.styles?.variables) {
    applyHostStyleVariables(context.styles.variables);
  }
};

app.ontoolinput = ({ arguments: args }) => {
  const query = {
    from: String(args?.from ?? ""),
    to: String(args?.to ?? ""),
    date: String(args?.date ?? ""),
    time: typeof args?.time === "string" ? args.time : null
  };

  statusMessage = `Szukam połączeń dla ${query.from} -> ${query.to} (${query.date}${query.time ? ` ${query.time}` : ""}).`;
  render();
};

app.ontoolresult = ({ structuredContent }) => {
  state = structuredContent as SearchWidgetState;
  statusMessage = "Wybierz połączenie, aby przygotować purchase handoff.";
  render();
};

const styles = `
  :root {
    color-scheme: light;
    font-family: "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Palatino, serif;
    --rail-ink: #213448;
    --rail-accent: #164274;
    --rail-warm: #d0a85c;
    --rail-paper: #fffdfa;
    --rail-shadow: rgba(20, 45, 74, 0.14);
  }

  body {
    margin: 0;
    background:
      radial-gradient(circle at top left, rgba(22, 66, 116, 0.18), transparent 28rem),
      linear-gradient(180deg, #f7f4ec 0%, #f1ede3 100%);
    color: var(--rail-ink);
  }

  .shell {
    padding: 20px;
  }

  .hero {
    margin-bottom: 16px;
  }

  .eyebrow {
    margin: 0;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    color: var(--rail-accent);
    font-size: 0.78rem;
    font-weight: 700;
  }

  h1 {
    margin: 0.35rem 0 0.5rem;
    font-size: clamp(1.8rem, 4vw, 2.6rem);
    line-height: 1.05;
  }

  .lede,
  .footer-note,
  .banner p,
  .notes p,
  .label,
  .segments span {
    font-family: "Avenir Next", "Segoe UI", sans-serif;
  }

  .lede,
  .footer-note {
    margin: 0;
    color: rgba(33, 52, 72, 0.76);
    line-height: 1.5;
  }

  .banner {
    margin-bottom: 16px;
    background: rgba(208, 168, 92, 0.14);
    border: 1px solid rgba(208, 168, 92, 0.35);
    border-radius: 18px;
    padding: 14px 16px;
  }

  .banner p {
    margin: 0;
  }

  .cards {
    display: grid;
    gap: 14px;
  }

  .connection-card {
    background: rgba(255, 253, 250, 0.92);
    border: 1px solid rgba(22, 66, 116, 0.1);
    border-radius: 20px;
    padding: 18px;
    box-shadow: 0 18px 40px var(--rail-shadow);
  }

  .card-top {
    display: flex;
    justify-content: space-between;
    gap: 16px;
    align-items: start;
  }

  .card-index {
    margin: 0 0 0.2rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: rgba(22, 66, 116, 0.72);
    font-size: 0.75rem;
  }

  h2 {
    margin: 0;
    font-size: 1.3rem;
  }

  .price-pill {
    background: var(--rail-accent);
    color: white;
    border-radius: 999px;
    padding: 0.5rem 0.9rem;
    white-space: nowrap;
    font-family: "Avenir Next", "Segoe UI", sans-serif;
    font-size: 0.92rem;
  }

  .timeline {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    gap: 14px;
    align-items: center;
    margin: 18px 0 16px;
  }

  .timeline > div:last-child {
    text-align: right;
  }

  .time {
    display: block;
    font-size: 1.4rem;
    font-weight: 700;
  }

  .label {
    color: rgba(33, 52, 72, 0.72);
  }

  .duration {
    font-family: "Avenir Next", "Segoe UI", sans-serif;
    font-size: 0.88rem;
    color: rgba(22, 66, 116, 0.74);
    border-top: 1px solid rgba(22, 66, 116, 0.18);
    border-bottom: 1px solid rgba(22, 66, 116, 0.18);
    padding: 0.55rem 0.9rem;
  }

  .segments {
    display: grid;
    gap: 10px;
    padding-left: 1.25rem;
    margin: 0 0 16px;
  }

  .segments li {
    display: grid;
    gap: 4px;
  }

  .segments strong {
    color: var(--rail-accent);
  }

  .notes {
    display: grid;
    gap: 6px;
    margin-bottom: 16px;
  }

  .notes p {
    margin: 0;
    color: rgba(140, 74, 33, 0.88);
  }

  .actions {
    display: flex;
    justify-content: flex-end;
  }

  .primary {
    border: 0;
    border-radius: 999px;
    background: linear-gradient(135deg, #164274 0%, #1f5f8f 100%);
    color: white;
    padding: 0.85rem 1.15rem;
    cursor: pointer;
    font: inherit;
    font-family: "Avenir Next", "Segoe UI", sans-serif;
    font-weight: 700;
    transition: transform 140ms ease, opacity 140ms ease;
  }

  .primary:hover {
    transform: translateY(-1px);
  }

  .primary:disabled {
    opacity: 0.7;
    cursor: progress;
    transform: none;
  }

  @media (max-width: 720px) {
    .shell {
      padding: 14px;
    }

    .card-top,
    .timeline {
      grid-template-columns: 1fr;
      display: grid;
    }

    .timeline > div:last-child,
    .actions {
      text-align: left;
      justify-content: flex-start;
    }
  }
`;

render();

void app.connect().catch((error) => {
  statusMessage = error instanceof Error
    ? `Nie udało się połączyć widgetu z hostem: ${error.message}`
    : "Nie udało się połączyć widgetu z hostem.";
  render();
});
