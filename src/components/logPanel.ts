import van from "vanjs-core";
import { logs, logLevel, connected, autoRefresh, activeTab, reconnectTick } from "../state";
import { ws } from "../api";

const { div, span, select, option, button } = van.tags;

const MAX_LOGS = 500;
const LOG_LEVELS = ["debug", "info", "warning", "error"];

let closeSocket: (() => void) | null = null;

function stopStream() {
  if (closeSocket) {
    closeSocket();
    closeSocket = null;
  }
}

function startStream() {
  stopStream();

  let active = true;
  const s = ws(`/logs?level=${logLevel.val}`, (data: any) => {
    if (!active) return;
    const entry = typeof data === "string"
      ? { type: "info", payload: data, time: Date.now() }
      : { ...data, time: Date.now() };
    const current = logs.val;
    const updated = [...current, entry];
    if (updated.length > MAX_LOGS) {
      updated.splice(0, updated.length - MAX_LOGS);
    }
    logs.val = updated;
  });

  closeSocket = () => {
    active = false;
    s.close();
  };
}

van.derive(() => {
  void logLevel.val;
  void reconnectTick.val;
  if (connected.val && autoRefresh.val && activeTab.val === "logs") {
    startStream();
  } else {
    stopStream();
  }
});

function formatTime(ts?: number): string {
  const d = ts ? new Date(ts) : new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function pad(n: number): string {
  return n < 10 ? "0" + n : String(n);
}

export function LogPanel() {
  function clearLogs() {
    logs.val = [];
  }

  return div(
    { class: "panel panel-logs" },
    div(
      { class: "panel-header" },
      span("Logs"),
      div(
        { class: "panel-header-tools" },
        () =>
          select(
            {
              class: "proxy-select",
              style: "width:auto;",
              onchange: (e: Event) => {
                logLevel.val = (e.target as HTMLSelectElement).value;
              },
            },
            LOG_LEVELS.map((l) =>
              option({ value: l, selected: l === logLevel.val }, l)
            )
          ),
        button({ class: "btn btn-sm", onclick: clearLogs }, "Clear")
      )
    ),
    div(
      { class: "log-list" },
      () => {
        const entries = logs.val;
        if (entries.length === 0) {
          return div({ class: "empty-state" }, "No logs");
        }
        return span(
          ...entries.map((entry) => {
            const level = (entry.type || "info").toLowerCase();
            return div(
              { class: `log-entry ${level}` },
              span({ class: "log-time" }, formatTime(entry.time)),
              span(`[${entry.type?.toUpperCase() || "INFO"}] `),
              span(entry.payload || JSON.stringify(entry))
            );
          })
        );
      }
    )
  );
}
