import van from "vanjs-core";
import {
  traffic,
  connected,
  apiUrl,
  autoRefresh,
  reconnectTick,
  activeTab,
  sidebarOpen,
  navigateTab,
  TABS,
  formatSpeed,
} from "../state";
import { ws } from "../api";
import { ThemeToggle } from "./themeToggle";

const { aside, div, span, button, nav } = van.tags;

export function Sidebar() {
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

  let lastReconnectTick: number | null = null;
  van.derive(() => {
    const tick = reconnectTick.val;
    if (connected.val && autoRefresh.val) {
      if (lastReconnectTick !== null && tick !== lastReconnectTick) {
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

  return aside(
    { class: () => `sidebar ${sidebarOpen.val ? "open" : ""}` },
    div(
      { class: "sidebar-header" },
      span({ class: "brand" }, "DSCD"),
      button(
        {
          class: "btn btn-sm sidebar-close",
          onclick: () => {
            sidebarOpen.val = false;
          },
          title: "Close menu",
        },
        "×"
      )
    ),
    div(
      { class: "sidebar-status" },
      div(
        { class: "connection-status" },
        () =>
          connected.val
            ? span(
                span({ class: "dot" }),
                span({ class: "status-text" }, () => `Connected to ${hostDisplay.val}`)
              )
            : span("Disconnected")
      )
    ),
    nav(
      { class: "sidebar-nav" },
      ...TABS.map((t) =>
        button(
          {
            class: () => `sidebar-tab ${activeTab.val === t.id ? "active" : ""}`,
            onclick: () => navigateTab(t.id),
          },
          t.label
        )
      )
    ),
    div(
      { class: "sidebar-footer" },
      div(
        { class: "traffic-info" },
        () =>
          connected.val
            ? span(
                span({ class: "up" }, () => `↑ ${formatSpeed(traffic.val.up)}`),
                span({ class: "down" }, () => `↓ ${formatSpeed(traffic.val.down)}`)
              )
            : span("—")
      ),
      div(
        { class: "sidebar-actions" },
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
    )
  );
}

export function MobileHeader() {
  return div(
    { class: "mobile-header" },
    button(
      {
        class: "btn btn-sm mobile-menu-btn",
        onclick: () => {
          sidebarOpen.val = true;
        },
        title: "Menu",
      },
      "☰"
    ),
    span(
      { class: "mobile-header-title" },
      () => TABS.find((t) => t.id === activeTab.val)?.label || ""
    ),
    div(
      { class: "mobile-header-status" },
      () => (connected.val ? span({ class: "dot" }) : span("Disconnected"))
    )
  );
}
