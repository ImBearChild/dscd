import van from "vanjs-core";
import { connected, traffic, apiUrl, formatBytes, reconnectTick, showToast } from "../state";
import { get, put, post, checkConnection } from "../api";

const { div, span, button } = van.tags;

interface VersionInfo {
  meta: boolean;
  version: string;
}

interface ConfigInfo {
  mode?: string;
  "log-level"?: string;
  ipv6?: boolean;
  "allow-lan"?: boolean;
  sniffing?: boolean;
  "mixed-port"?: number;
  port?: number;
  "socks-port"?: number;
  "unified-delay"?: boolean;
  tun?: { enable?: boolean };
}

export function InfoPanel() {
  const version = van.state<VersionInfo | null>(null);
  const config = van.state<ConfigInfo | null>(null);
  const loading = van.state(true);
  const actionBusy = van.state<"reload" | "restart" | null>(null);

  van.derive(() => {
    if (connected.val) {
      fetchAll();
    }
  });

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  async function reloadConfig() {
    actionBusy.val = "reload";
    try {
      await put("/configs?force=true", { path: "" });
      showToast("Configuration reloaded", "success");
      await fetchAll();
    } catch (e: any) {
      showToast(`Reload failed: ${e.message}`, "error");
    } finally {
      actionBusy.val = null;
    }
  }

  async function restartCore() {
    actionBusy.val = "restart";
    try {
      await post("/restart");
      showToast("Restarting core...", "success");
      for (let attempt = 0; attempt < 40; attempt++) {
        await sleep(500);
        if (await checkConnection()) {
          reconnectTick.val++;
          await fetchAll();
          showToast("Core restarted", "success");
          return;
        }
      }
      showToast("Core did not come back in time", "error");
    } catch (e: any) {
      showToast(`Restart failed: ${e.message}`, "error");
    } finally {
      actionBusy.val = null;
    }
  }

  async function fetchAll() {
    loading.val = true;
    const [v, c] = await Promise.all([
      get<VersionInfo>("/version").catch(() => null),
      get<ConfigInfo>("/configs").catch(() => null),
    ]);
    version.val = v;
    config.val = c;
    loading.val = false;
  }

  const hostDisplay = van.derive(() => {
    try {
      return new URL(apiUrl.val).origin;
    } catch {
      return apiUrl.val;
    }
  });

  function boolLabel(v?: boolean): string {
    if (v === undefined) return "—";
    return v ? "Yes" : "No";
  }

  function portLabel(v?: number): string {
    if (v === undefined || v === 0) return "—";
    return String(v);
  }

  return div(
    { class: "panel" },
    div(
      { class: "panel-header" },
      span("Info")
    ),
    () => {
      if (loading.val) {
        return div({ class: "empty-state" }, "Loading...");
      }

      const v = version.val;
      const c = config.val;

      return div(
        { class: "info-grid" },
        div({ class: "info-section" }, "Connection"),
        div({ class: "info-row" },
          span({ class: "info-label" }, "Endpoint"),
          span({ class: "info-value" }, () => hostDisplay.val)
        ),
        div({ class: "info-row" },
          span({ class: "info-label" }, "Version"),
          span({ class: "info-value" }, v ? `mihomo ${v.version}` : "—")
        ),

        c ? div({ class: "info-section" }, "Runtime") : null,
        c ? div({ class: "info-row" },
          span({ class: "info-label" }, "Mode"),
          span({ class: "info-value" }, c.mode || "—")
        ) : null,
        c ? div({ class: "info-row" },
          span({ class: "info-label" }, "Log Level"),
          span({ class: "info-value" }, c["log-level"] || "—")
        ) : null,
        c ? div({ class: "info-row" },
          span({ class: "info-label" }, "IPv6"),
          span({ class: "info-value" }, boolLabel(c.ipv6))
        ) : null,
        c ? div({ class: "info-row" },
          span({ class: "info-label" }, "Allow LAN"),
          span({ class: "info-value" }, boolLabel(c["allow-lan"]))
        ) : null,
        c ? div({ class: "info-row" },
          span({ class: "info-label" }, "Sniffing"),
          span({ class: "info-value" }, boolLabel(c.sniffing))
        ) : null,
        c ? div({ class: "info-row" },
          span({ class: "info-label" }, "Unified Delay"),
          span({ class: "info-value" }, boolLabel(c["unified-delay"]))
        ) : null,
        c ? div({ class: "info-row" },
          span({ class: "info-label" }, "Mixed Port"),
          span({ class: "info-value" }, portLabel(c["mixed-port"]))
        ) : null,
        c ? div({ class: "info-row" },
          span({ class: "info-label" }, "HTTP Port"),
          span({ class: "info-value" }, portLabel(c.port))
        ) : null,
        c ? div({ class: "info-row" },
          span({ class: "info-label" }, "SOCKS Port"),
          span({ class: "info-value" }, portLabel(c["socks-port"]))
        ) : null,
        c ? div({ class: "info-row" },
          span({ class: "info-label" }, "TUN"),
          span({ class: "info-value" }, boolLabel(c.tun?.enable))
        ) : null,

        div({ class: "info-section" }, "Traffic"),
        div({ class: "info-row" },
          span({ class: "info-label" }, "Upload"),
          span({ class: "info-value" }, () => formatBytes(traffic.val.upTotal))
        ),
        div({ class: "info-row" },
          span({ class: "info-label" }, "Download"),
          span({ class: "info-value" }, () => formatBytes(traffic.val.downTotal))
        ),

        div({ class: "info-section" }, "Actions"),
        div(
          { class: "info-actions" },
          button(
            { class: "btn", onclick: fetchAll },
            loading.val ? "Refreshing..." : "Refresh"
          ),
          button(
            {
              class: "btn",
              disabled: () => actionBusy.val !== null,
              onclick: reloadConfig,
            },
            () => (actionBusy.val === "reload" ? "Reloading..." : "Reload Config")
          ),
          button(
            {
              class: "btn btn-danger",
              disabled: () => actionBusy.val !== null,
              onclick: restartCore,
            },
            () => (actionBusy.val === "restart" ? "Restarting..." : "Restart Core")
          )
        )
      );
    }
  );
}
