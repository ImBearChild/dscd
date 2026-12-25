import van from "vanjs-core";
import { traffic, connected, apiUrl, autoRefresh, reconnectTick, formatSpeed } from "../state";
import { ws } from "../api";
import { ThemeToggle } from "./themeToggle";

const { div, span, button } = van.tags;

export function TopBar() {
  let rafPending = false;
  let latestUp = 0;
  let latestDown = 0;
  let latestUpTotal = 0;
  let latestDownTotal = 0;
  let wsActive = false;
  let closeWs: (() => void) | null = null;

  function startTrafficMonitor() {
    if (wsActive) return;
    wsActive = true;
    const socket = ws("/traffic", (data: { up: number; down: number; upTotal?: number; downTotal?: number }) => {
      latestUp = data.up;
      latestDown = data.down;
      latestUpTotal = data.upTotal ?? 0;
      latestDownTotal = data.downTotal ?? 0;
      if (!rafPending) {
        rafPending = true;
        requestAnimationFrame(() => {
          rafPending = false;
          traffic.val = {
            up: Math.max(0, latestUp),
            down: Math.max(0, latestDown),
            upTotal: latestUpTotal,
            downTotal: latestDownTotal,
          };
        });
      }
    });
    closeWs = () => { socket.close(); };
  }

  function stopTrafficMonitor() {
    wsActive = false;
    if (closeWs) {
      closeWs();
      closeWs = null;
    }
  }

  let lastReconnectTick = reconnectTick.val;
  van.derive(() => {
    const tick = reconnectTick.val;
    if (connected.val && autoRefresh.val) {
      if (tick !== lastReconnectTick) {
        stopTrafficMonitor();
      }
      lastReconnectTick = tick;
      startTrafficMonitor();
    } else {
      lastReconnectTick = tick;
      stopTrafficMonitor();
    }
  });

  const hostDisplay = van.derive(() => {
    try {
      return new URL(apiUrl.val).host;
    } catch {
      return apiUrl.val;
    }
  });

  return div(
    { class: "top-bar" },
    div(
      { class: "traffic-info" },
      () =>
        connected.val
          ? span(
              span({ class: "up" }, () => `↑ ${formatSpeed(traffic.val.up)}`),
              span({ class: "down" }, () => `↓ ${formatSpeed(traffic.val.down)}`),
            )
          : null
    ),
    div(
      { class: "top-bar-actions" },
      div(
        { class: "connection-status" },
        () =>
          connected.val
            ? span(
                span({ class: "dot" }),
                span(() => `Connected to ${hostDisplay.val}`),
              )
            : span("Disconnected")
      ),
      button(
        {
          class: "btn btn-sm",
          onclick: () => {
            autoRefresh.val = !autoRefresh.val;
          },
        },
        () => (autoRefresh.val ? "Stop Refresh" : "Resume Refresh")
      ),
      ThemeToggle()
    )
  );
}
