import van from "vanjs-core";
import { connections, connected, autoRefresh, activeTab, reconnectTick, formatBytes } from "../state";
import { get, del } from "../api";

const { div, span, table, thead, tbody, tr, th, td, button, input } = van.tags;

let pollTimer: number | null = null;
let pollGeneration = 0;

function startPolling() {
  if (pollTimer !== null) return;
  fetchConnections();
  pollTimer = window.setInterval(fetchConnections, 1000);
}

function stopPolling() {
  pollGeneration++;
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

van.derive(() => {
  void reconnectTick.val;
  if (connected.val && autoRefresh.val && activeTab.val === "connections") {
    startPolling();
  } else {
    stopPolling();
  }
});

async function fetchConnections() {
  const generation = pollGeneration;
  try {
    const data = await get<{ connections: any[] }>("/connections");
    if (generation !== pollGeneration) return;
    connections.val = data.connections || [];
  } catch {
    // silent
  }
}

export function ConnectionTable() {
  const query = van.state("");

  async function closeAll() {
    try {
      await del("/connections");
      connections.val = [];
    } catch {
      // silent
    }
  }

  function chainDisplay(chains: string[]): string {
    if (!chains || chains.length === 0) return "Direct";
    return chains.join(" → ");
  }

  return div(
    { class: "panel" },
    div(
      { class: "panel-header" },
      span(() => `Active Connections (${connections.val.length})`),
      div(
        { class: "panel-header-tools" },
        input({
          class: "filter-input",
          type: "text",
          placeholder: "Filter connections...",
          value: query,
          oninput: (e: Event) => {
            query.val = (e.target as HTMLInputElement).value;
          },
        }),
        button(
          { class: "btn btn-sm btn-danger", onclick: closeAll },
          "Close All"
        )
      )
    ),
    () => {
      const all = connections.val;
      if (all.length === 0) {
        return div({ class: "empty-state" }, "No active connections");
      }
      const q = query.val.trim().toLowerCase();
      const conns = q
        ? all.filter((c) => {
            const target = `${c.metadata.host || c.metadata.destinationIP}:${c.metadata.destinationPort}`.toLowerCase();
            const chain = chainDisplay(c.chains).toLowerCase();
            const rule = (c.rule || "").toLowerCase();
            return target.includes(q) || chain.includes(q) || rule.includes(q);
          })
        : all;
      if (conns.length === 0) {
        return div({ class: "empty-state" }, "No matching connections");
      }
      return table(
        { class: "conn-table" },
        thead(
          tr(
            th("Target"),
            th("Chain"),
            th("Rule"),
            th("Upload"),
            th("Download")
          )
        ),
        tbody(
          conns.map((c) =>
            tr(
              td(`${c.metadata.host || c.metadata.destinationIP}:${c.metadata.destinationPort}`),
              td({ class: "chain" }, chainDisplay(c.chains)),
              td(c.rule || "-"),
              td(formatBytes(c.upload)),
              td(formatBytes(c.download))
            )
          )
        )
      );
    }
  );
}
