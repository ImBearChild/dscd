import van from "vanjs-core";
import { connected, connecting, connectionError, toasts, autoConnect, activeTab, sidebarOpen } from "./state";
import { checkConnection } from "./api";
import { ConnectPage } from "./components/connect";
import { Sidebar, MobileHeader } from "./components/sidebar";
import { ProxyList } from "./components/proxyList";
import { ConnectionTable } from "./components/connectionTable";
import { LogPanel } from "./components/logPanel";
import { ProviderList } from "./components/providerList";
import { InfoPanel } from "./components/infoPanel";
import { RuleList } from "./components/ruleList";
import { StatusPanel } from "./components/statusPanel";
import { UtilsPanel } from "./components/utilsPanel";

const { div, span } = van.tags;

async function tryAutoConnect(): Promise<boolean> {
  connecting.val = true;
  connectionError.val = "";
  const ok = await checkConnection();
  connecting.val = false;
  if (ok) {
    connected.val = true;
    return true;
  }
  return false;
}

function ToastContainer() {
  return div(
    { class: "toast-container" },
    () =>
      span(
        ...toasts.val.map((t) =>
          div({ class: `toast toast-${t.type}` }, t.text)
        )
      )
  );
}

function MainDashboard() {
  return div(
    { class: "app-shell" },
    Sidebar(),
    div({
      class: () => `sidebar-backdrop ${sidebarOpen.val ? "open" : ""}`,
      onclick: () => {
        sidebarOpen.val = false;
      },
    }),
    div(
      { class: "main-area" },
      MobileHeader(),
      div(
        { class: "content-area" },
        () => {
          switch (activeTab.val) {
            case "status": return StatusPanel();
            case "proxies": return ProxyList();
            case "providers": return ProviderList();
            case "rules": return RuleList();
            case "connections": return ConnectionTable();
            case "logs": return LogPanel();
            case "info": return InfoPanel();
            case "utils": return UtilsPanel();
            default: return null;
          }
        }
      )
    )
  );
}

function App() {
  return div(
    () => {
      if (connected.val) return MainDashboard();
      if (connecting.val) return div({ class: "connect-page" }, div({ class: "connect-card" }, span("Connecting...")));
      return ConnectPage();
    },
    ToastContainer()
  );
}

async function init() {
  const appEl = document.getElementById("app");
  if (!appEl) return;

  van.add(appEl, App());

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && sidebarOpen.val) {
      sidebarOpen.val = false;
    }
  });

  if (autoConnect.val) {
    await tryAutoConnect();
  }
}

init();
