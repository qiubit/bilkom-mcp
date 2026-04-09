import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";

type PurchaseHandoffState = {
  selectedConnection: {
    departureStation: string;
    arrivalStation: string;
    departureTime: string;
    arrivalTime: string;
    segments?: Array<{
      from: string;
      to: string;
      departureTime: string;
      arrivalTime: string;
      train: string;
    }>;
    notes: string[];
  };
  cartPreview: {
    title: string | null;
    status: number;
    snippet: string;
  };
  handoff: {
    url: string;
    expiresAt: string;
  };
  warnings: string[];
};

const app = new App(
  { name: "bilkom-purchase-handoff-app", version: "0.1.0" },
  { availableDisplayModes: ["inline", "fullscreen"] }
);

const root = document.getElementById("app");
let state: PurchaseHandoffState | null = null;
let statusMessage = "Czekam na dane purchase handoff.";
let opening = false;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat("pl-PL", {
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat("pl-PL", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function render(): void {
  if (!root) {
    return;
  }

  if (!state) {
    root.innerHTML = `
      <style>${styles}</style>
      <section class="shell">
        <div class="panel">
          <p class="eyebrow">Bilkom Purchase</p>
          <h1>Purchase handoff</h1>
          <p class="lede">${escapeHtml(statusMessage)}</p>
        </div>
      </section>
    `;
    return;
  }

  const segments = state.selectedConnection.segments?.map((segment) => `
    <li>
      <strong>${escapeHtml(segment.train)}</strong>
      <span>${escapeHtml(segment.from)} ${formatTime(segment.departureTime)} -> ${escapeHtml(segment.to)} ${formatTime(segment.arrivalTime)}</span>
    </li>
  `).join("") ?? "";

  const warnings = state.warnings.map((warning) => `<p>${escapeHtml(warning)}</p>`).join("");
  const notes = state.selectedConnection.notes.map((note) => `<p>${escapeHtml(note)}</p>`).join("");

  root.innerHTML = `
    <style>${styles}</style>
    <section class="shell">
      <div class="panel">
        <p class="eyebrow">Bilkom Purchase</p>
        <h1>${escapeHtml(state.selectedConnection.departureStation)} -> ${escapeHtml(state.selectedConnection.arrivalStation)}</h1>
        <p class="lede">Bilkom potwierdził koszyk. Ten widget pokazuje szczegóły handoffu i daje przycisk do przejścia do oficjalnego checkoutu.</p>

        <div class="status-card">
          <div>
            <span class="meta-label">Koszyk</span>
            <strong>${escapeHtml(state.cartPreview.title ?? "Koszyk Bilkom")}</strong>
          </div>
          <div>
            <span class="meta-label">Wygasa</span>
            <strong>${formatDateTime(state.handoff.expiresAt)}</strong>
          </div>
        </div>

        <div class="journey">
          <div>
            <span class="time">${formatTime(state.selectedConnection.departureTime)}</span>
            <span class="label">${escapeHtml(state.selectedConnection.departureStation)}</span>
          </div>
          <div class="arrow">Kontynuacja zakupu</div>
          <div>
            <span class="time">${formatTime(state.selectedConnection.arrivalTime)}</span>
            <span class="label">${escapeHtml(state.selectedConnection.arrivalStation)}</span>
          </div>
        </div>

        ${segments ? `<ol class="segments">${segments}</ol>` : ""}
        ${warnings ? `<div class="info-block">${warnings}</div>` : ""}
        ${notes ? `<div class="notes">${notes}</div>` : ""}

        <div class="actions">
          <button id="open-link" class="primary" ${opening ? "disabled" : ""}>
            ${opening ? "Otwieram Bilkom..." : "Przejdź do Bilkom"}
          </button>
        </div>

        <p class="footnote">Fallback URL: <span class="url">${escapeHtml(state.handoff.url)}</span></p>
      </div>
    </section>
  `;

  root.querySelector<HTMLButtonElement>("#open-link")?.addEventListener("click", async () => {
    if (!state) {
      return;
    }

    opening = true;
    statusMessage = "Otwieram link do Bilkom.";
    render();

    try {
      await app.openLink({ url: state.handoff.url });
    } catch (error) {
      statusMessage = error instanceof Error ? error.message : "Nie udało się otworzyć linku.";
    } finally {
      opening = false;
      render();
    }
  });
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
  statusMessage = `Przygotowuję handoff dla ${String(args?.from ?? "")} -> ${String(args?.to ?? "")}.`;
  render();
};

app.ontoolresult = ({ structuredContent }) => {
  state = structuredContent as PurchaseHandoffState;
  statusMessage = "Handoff gotowy.";
  render();
};

const styles = `
  :root {
    color-scheme: light;
    font-family: "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Palatino, serif;
  }

  body {
    margin: 0;
    background:
      radial-gradient(circle at top right, rgba(22, 66, 116, 0.2), transparent 30rem),
      linear-gradient(180deg, #eef5fb 0%, #e8f0f7 100%);
    color: #19334b;
  }

  .shell {
    padding: 18px;
  }

  .panel {
    background: rgba(255, 255, 255, 0.95);
    border: 1px solid rgba(22, 66, 116, 0.12);
    border-radius: 22px;
    padding: 20px;
    box-shadow: 0 18px 42px rgba(25, 51, 75, 0.14);
  }

  .eyebrow {
    margin: 0;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    color: #164274;
    font-size: 0.78rem;
    font-weight: 700;
  }

  h1 {
    margin: 0.4rem 0 0.5rem;
    font-size: clamp(1.7rem, 4vw, 2.4rem);
    line-height: 1.05;
  }

  .lede,
  .footnote,
  .info-block p,
  .notes p,
  .label,
  .segments span,
  .url {
    font-family: "Avenir Next", "Segoe UI", sans-serif;
  }

  .lede {
    margin: 0 0 16px;
    color: rgba(25, 51, 75, 0.74);
    line-height: 1.55;
  }

  .status-card {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    background: linear-gradient(135deg, rgba(22, 66, 116, 0.1), rgba(208, 168, 92, 0.14));
    border-radius: 18px;
    padding: 14px 16px;
    margin-bottom: 18px;
  }

  .meta-label {
    display: block;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: rgba(25, 51, 75, 0.62);
    font-size: 0.72rem;
    margin-bottom: 4px;
  }

  .journey {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    gap: 14px;
    align-items: center;
    margin-bottom: 16px;
  }

  .journey > div:last-child {
    text-align: right;
  }

  .time {
    display: block;
    font-size: 1.35rem;
    font-weight: 700;
  }

  .label {
    color: rgba(25, 51, 75, 0.72);
  }

  .arrow {
    font-family: "Avenir Next", "Segoe UI", sans-serif;
    font-size: 0.84rem;
    color: #164274;
    padding: 0.55rem 0.9rem;
    border-top: 1px solid rgba(22, 66, 116, 0.16);
    border-bottom: 1px solid rgba(22, 66, 116, 0.16);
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
    color: #164274;
  }

  .info-block,
  .notes {
    display: grid;
    gap: 6px;
    margin-bottom: 14px;
  }

  .info-block p,
  .notes p {
    margin: 0;
  }

  .info-block p {
    color: #164274;
  }

  .notes p {
    color: rgba(134, 74, 31, 0.9);
  }

  .actions {
    display: flex;
    justify-content: flex-start;
    margin-top: 18px;
  }

  .primary {
    border: 0;
    border-radius: 999px;
    background: linear-gradient(135deg, #164274 0%, #1f5f8f 100%);
    color: white;
    padding: 0.9rem 1.2rem;
    cursor: pointer;
    font: inherit;
    font-family: "Avenir Next", "Segoe UI", sans-serif;
    font-weight: 700;
  }

  .primary:disabled {
    opacity: 0.72;
    cursor: progress;
  }

  .footnote {
    margin: 16px 0 0;
    color: rgba(25, 51, 75, 0.68);
    line-height: 1.5;
    word-break: break-all;
  }

  .url {
    color: #164274;
  }

  @media (max-width: 720px) {
    .shell {
      padding: 14px;
    }

    .status-card,
    .journey {
      grid-template-columns: 1fr;
    }

    .journey > div:last-child {
      text-align: left;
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
