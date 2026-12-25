import van from "vanjs-core";
import {
  connected,
  proxies,
  providers,
  reconnectTick,
  globalTestUrl,
  globalExpectedStatus,
  latencyGroup,
  theme,
  apiUrl,
  secret,
  showToast,
  ProviderInfo,
  ProxyInfo,
} from "../state";
import { get, getProxyDelay, post, checkConnection } from "../api";
import { proxyTypeLabel, DEFAULT_TEST_URL } from "../utils";

const { div, span, table, thead, tbody, tr, th, td, button, input, label, select, option } = van.tags;

interface TestNode {
  name: string;
  type: string;
  providerName?: string;
}

interface NodeResult {
  status: "pending" | "testing" | "done";
  attempts: number;
  failures: number;
  samples: number[];
}

type SortField = "default" | "avg" | "min" | "max" | "fail";

const EGRESS_SOURCE_KEY = "clash-egress-source";
type EgressSource = "ipsb" | "cloudflare";
const EGRESS_ENDPOINTS: Record<EgressSource, string> = {
  ipsb: "https://api.ip.sb/geoip",
  cloudflare: "https://cloudflare.com/cdn-cgi/trace",
};
const FAIL_RATE_THRESHOLD = 5;
const UTILS_COLLAPSED_KEY = "clash-utils-collapsed";

function loadCollapsedTools(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(UTILS_COLLAPSED_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

const DNS_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT", "NS", "PTR", "SRV"];
const DNS_TYPE_NAMES: Record<number, string> = {
  1: "A",
  2: "NS",
  5: "CNAME",
  6: "SOA",
  12: "PTR",
  15: "MX",
  16: "TXT",
  28: "AAAA",
  33: "SRV",
  65: "HTTPS",
  255: "ANY",
};
const DNS_RCODES: Record<number, string> = {
  0: "NOERROR",
  1: "FORMERR",
  2: "SERVFAIL",
  3: "NXDOMAIN",
  4: "NOTIMP",
  5: "REFUSED",
};

interface DnsAnswer {
  name: string;
  type: number;
  TTL: number;
  data: string;
}

interface DnsResponse {
  Status: number;
  Answer?: DnsAnswer[];
  Authority?: DnsAnswer[];
  Additional?: DnsAnswer[];
}

function isBuiltinProxy(name: string, type: string): boolean {
  if (
    type === "Direct" ||
    type === "Reject" ||
    type === "RejectDrop" ||
    type === "Pass" ||
    type === "PassRule" ||
    type === "Compatible"
  ) {
    return true;
  }
  return (
    name === "DIRECT" ||
    name === "REJECT" ||
    name === "REJECT-DROP" ||
    name === "PASS" ||
    name === "PASS-RULE" ||
    name === "COMPATIBLE"
  );
}

function nodeStats(result: NodeResult) {
  const samples = result.samples;
  const failRate = result.attempts > 0 ? (result.failures / result.attempts) * 100 : 0;
  if (samples.length === 0) {
    return { min: null, avg: null, max: null, mdev: null, failRate };
  }
  const avg = samples.reduce((sum, v) => sum + v, 0) / samples.length;
  const min = Math.min(...samples);
  const max = Math.max(...samples);
  const variance = samples.reduce((sum, v) => sum + (v - avg) ** 2, 0) / samples.length;
  return { min, avg, max, mdev: Math.sqrt(variance), failRate };
}

function formatMs(value: number | null): string {
  return value === null ? "—" : `${Math.round(value)}ms`;
}

function formatPercent(value: number): string {
  return `${value.toFixed(1).replace(/\.0$/, "")}%`;
}

function round2(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100;
}

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function egressSummary(source: EgressSource, data: any) {
  if (source === "cloudflare") {
    const kv = data && typeof data === "object" ? data : {};
    const location = [kv.loc, kv.colo].filter(Boolean).join(" / ");
    return {
      ip: kv.ip || "",
      location,
      org: "",
      extra: [
        { label: "TLS", value: kv.tls || "—" },
        { label: "WARP", value: kv.warp || "—" },
      ],
    };
  }

  const ip = data.ip || data.query || data.address || data.IPv4 || data.ip_addr || "";
  const country = data.country_name || data.country || data.countryCode || "";
  const region = data.region || data.regionName || data.region_code || "";
  const city = data.city || "";
  const location = [city, region, country].filter(Boolean).join(", ");
  const org =
    data.org ||
    data.isp ||
    data.asn ||
    data.organization ||
    data.connection?.isp ||
    data.connection?.org ||
    [data.asn && data.as_name ? `${data.asn} ${data.as_name}` : ""].filter(Boolean).join(" ");
  return { ip, location, org, extra: [] as { label: string; value: string }[] };
}

function parseCloudflareTrace(text: string): Record<string, string> {
  const kv: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const idx = line.indexOf("=");
    if (idx > 0) {
      kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
  }
  return kv;
}

export function UtilsPanel() {
  // ----- Test All Nodes state -----
  const nodes = van.state<TestNode[]>([]);
  const results = van.state<Record<string, NodeResult>>({});
  let resultsSnapshot: Record<string, NodeResult> = {};
  const loading = van.state(true);
  const running = van.state(false);
  const timesInput = van.state("20");
  const timeoutInput = van.state("3");
  const concurrencyInput = van.state("16");
  const filterQuery = van.state("");
  const sortField = van.state<SortField>("default");
  const sortDesc = van.state(false);
  const sortTick = van.state(0);
  const collapsedTools = van.state<Record<string, boolean>>(loadCollapsedTools());
  let runId = 0;

  function isToolCollapsed(id: string): boolean {
    const stored = collapsedTools.val[id];
    if (stored !== undefined) return stored;
    return id === "nodes";
  }

  function setToolOpen(id: string, open: boolean) {
    const next = { ...collapsedTools.val, [id]: !open };
    collapsedTools.val = next;
    try {
      localStorage.setItem(UTILS_COLLAPSED_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }

  function toggleTool(id: string) {
    setToolOpen(id, isToolCollapsed(id));
  }

  function toolInfo(id: string, title: string, description: string) {
    return div(
      { class: "tool-info tool-info-toggle", onclick: () => toggleTool(id) },
      div(
        { class: "tool-title-row" },
        span(
          { class: () => `tool-arrow ${isToolCollapsed(id) ? "" : "open"}` },
          "▶"
        ),
        div({ class: "tool-title" }, title)
      ),
      div({ class: "tool-desc" }, description)
    );
  }

  // ----- DNS state -----
  const dnsName = van.state("");
  const dnsType = van.state("A");
  const dnsLoading = van.state(false);
  const dnsError = van.state("");
  const dnsResult = van.state<DnsResponse | null>(null);
  const dnsElapsed = van.state<number | null>(null);

  // ----- Cache state -----
  const cacheBusy = van.state<string | null>(null);

  // ----- Egress state -----
  const egressSource = van.state<EgressSource>(
    localStorage.getItem(EGRESS_SOURCE_KEY) === "cloudflare" ? "cloudflare" : "ipsb"
  );
  const egressLoading = van.state(false);
  const egressError = van.state("");
  const egressData = van.state<{ source: EgressSource; data: any } | null>(null);
  const egressElapsed = van.state<number | null>(null);

  // ----- Connection settings state -----
  const connUrl = van.state("");
  const connSecret = van.state("");
  const connectionBusy = van.state(false);

  van.derive(() => {
    connUrl.val = apiUrl.val;
    connSecret.val = secret.val;
  });

  async function applyConnection() {
    if (connectionBusy.val) return;
    const newUrl = connUrl.val.trim().replace(/\/+$/, "");
    const newSecret = connSecret.val;
    if (!newUrl) {
      showToast("API URL is required", "error");
      return;
    }
    connectionBusy.val = true;
    const prevUrl = apiUrl.val;
    const prevSecret = secret.val;
    apiUrl.val = newUrl;
    secret.val = newSecret;
    const ok = await checkConnection();
    if (ok) {
      localStorage.setItem("clash-api-url", newUrl);
      localStorage.setItem("clash-secret", newSecret);
      connUrl.val = newUrl;
      reconnectTick.val++;
      showToast("Connection updated", "success");
    } else {
      apiUrl.val = prevUrl;
      secret.val = prevSecret;
      showToast(`Connection failed: unable to reach ${newUrl}`, "error");
    }
    connectionBusy.val = false;
  }

  function latencyGroupOptions(): [string, string][] {
    return Object.entries(proxies.val)
      .filter(([, info]) => Array.isArray(info.all) && typeof info.now === "string")
      .map(([name, info]) => [name, info.now || ""]);
  }

  function effectiveLatencyGroup(groups: [string, string][]): string {
    if (latencyGroup.val && groups.some(([name]) => name === latencyGroup.val)) {
      return latencyGroup.val;
    }
    if (groups.some(([name]) => name === "PROXY")) return "PROXY";
    const nonGlobal = groups.find(([name]) => name !== "GLOBAL");
    return (nonGlobal ?? groups[0])?.[0] || "";
  }

  function updateResults(next: Record<string, NodeResult>) {
    resultsSnapshot = next;
    results.val = next;
  }

  async function fetchNodes() {
    loading.val = true;
    const [proxiesData, providersData] = await Promise.all([
      get<{ proxies: Record<string, ProxyInfo> }>("/proxies").catch(() => null),
      get<{ providers: Record<string, ProviderInfo> }>("/providers/proxies").catch(() => null),
    ]);

    const proxyMap = proxiesData?.proxies || {};
    const providerMap = providersData?.providers || {};
    if (proxiesData) proxies.val = proxyMap;
    if (providersData) providers.val = providerMap;

    const groups = new Set(
      Object.entries(proxyMap)
        .filter(([, info]) => Array.isArray(info.all))
        .map(([name]) => name)
    );

    const map = new Map<string, TestNode>();

    for (const [providerName, provider] of Object.entries(providerMap)) {
      if (provider.vehicleType === "Compatible") continue;
      for (const proxy of provider.proxies || []) {
        if (groups.has(proxy.name) || isBuiltinProxy(proxy.name, proxy.type)) continue;
        map.set(proxy.name, {
          name: proxy.name,
          type: proxy.type,
          providerName,
        });
      }
    }

    for (const [name, info] of Object.entries(proxyMap)) {
      if (Array.isArray(info.all)) continue;
      if (isBuiltinProxy(name, info.type)) continue;
      if (map.has(name)) continue;
      map.set(name, { name, type: info.type });
    }

    nodes.val = [...map.values()];
    loading.val = false;
  }

  van.derive(() => {
    if (connected.val) {
      void reconnectTick.val;
      fetchNodes();
    }
  });

  function stopTests() {
    runId++;
    running.val = false;
    const next: Record<string, NodeResult> = { ...resultsSnapshot };
    for (const node of nodes.val) {
      const r = next[node.name];
      if (r && r.status === "testing") {
        next[node.name] = { ...r, status: "done" };
      }
    }
    updateResults(next);
    sortTick.val++;
  }

  async function runTests(targetNodes?: TestNode[]) {
    if (running.val || nodes.val.length === 0) return;

    const attemptsPerNode = Math.max(1, Math.min(100, Math.floor(Number(timesInput.val) || 20)));
    const timeoutSec = Math.max(0.5, Math.min(30, Number(timeoutInput.val) || 3));
    const timeoutMs = Math.round(timeoutSec * 1000);
    const concurrency = Math.max(1, Math.min(64, Math.floor(Number(concurrencyInput.val) || 16)));
    timesInput.val = String(attemptsPerNode);
    timeoutInput.val = String(timeoutSec);
    concurrencyInput.val = String(concurrency);

    const list = targetNodes && targetNodes.length > 0 ? targetNodes : nodes.val;
    const currentRun = ++runId;
    const initial: Record<string, NodeResult> = targetNodes ? { ...resultsSnapshot } : {};
    for (const node of list) {
      initial[node.name] = { status: "pending", attempts: 0, failures: 0, samples: [] };
    }
    updateResults(initial);
    running.val = true;
    sortTick.val++;

    let cursor = 0;
    async function worker() {
      while (true) {
        if (currentRun !== runId) return;
        const index = cursor++;
        if (index >= list.length) return;
        const node = list[index];

        let local: NodeResult = {
          status: "testing",
          attempts: 0,
          failures: 0,
          samples: [],
        };
        updateResults({ ...resultsSnapshot, [node.name]: local });

        for (let i = 0; i < attemptsPerNode; i++) {
          if (currentRun !== runId) return;
          let delay: number | null = null;
          try {
            const measured = await getProxyDelay(node.name, node.providerName, timeoutMs);
            if (measured > 0) delay = measured;
          } catch {
            delay = null;
          }
          if (currentRun !== runId) return;
          local = {
            status: "testing",
            attempts: local.attempts + 1,
            failures: local.failures + (delay === null ? 1 : 0),
            samples: delay === null ? local.samples : [...local.samples, delay],
          };
          updateResults({ ...resultsSnapshot, [node.name]: local });
        }

        if (currentRun !== runId) return;
        updateResults({
          ...resultsSnapshot,
          [node.name]: { ...local, status: "done" },
        });
        sortTick.val++;
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(concurrency, list.length) }, () => worker())
    );
    if (currentRun === runId) {
      running.val = false;
      sortTick.val++;
    }
  }

  function failedNodes(): TestNode[] {
    return nodes.val.filter((node) => (resultsSnapshot[node.name]?.failures || 0) > 0);
  }

  function summary() {
    let done = 0;
    let ok = 0;
    let warn = 0;
    let fail = 0;
    let testing = 0;
    for (const node of nodes.val) {
      const r = results.val[node.name];
      if (!r || r.status === "pending") continue;
      if (r.status === "testing") {
        testing++;
      } else {
        done++;
        const failRate = r.attempts > 0 ? (r.failures / r.attempts) * 100 : 0;
        if (failRate > FAIL_RATE_THRESHOLD) fail++;
        else if (failRate > 0) warn++;
        else ok++;
      }
    }
    return {
      total: nodes.val.length,
      done,
      ok,
      warn,
      fail,
      testing,
      percent: nodes.val.length ? (done / nodes.val.length) * 100 : 0,
    };
  }

  function sortMetric(node: TestNode, field: Exclude<SortField, "default">): number | null {
    const r = resultsSnapshot[node.name];
    if (!r || r.attempts === 0) return null;
    const stats = nodeStats(r);
    if (field === "fail") return stats.failRate;
    return stats[field];
  }

  function displayNodes(): TestNode[] {
    const q = filterQuery.val.trim().toLowerCase();
    let list = nodes.val.filter((node) => {
      if (!q) return true;
      const provider = node.providerName || "";
      return (
        node.name.toLowerCase().includes(q) ||
        node.type.toLowerCase().includes(q) ||
        proxyTypeLabel(node.type).toLowerCase().includes(q) ||
        provider.toLowerCase().includes(q)
      );
    });

    if (sortField.val !== "default") {
      const field = sortField.val;
      list = [...list].sort((a, b) => {
        const va = sortMetric(a, field);
        const vb = sortMetric(b, field);
        if (va === null && vb === null) return 0;
        if (va === null) return 1;
        if (vb === null) return -1;
        const diff = va - vb;
        return sortDesc.val ? -diff : diff;
      });
    }
    return list;
  }

  function exportRows() {
    return nodes.val.map((node) => {
      const r = resultsSnapshot[node.name] || {
        status: "pending",
        attempts: 0,
        failures: 0,
        samples: [],
      };
      const stats = nodeStats(r);
      return {
        name: node.name,
        type: node.type,
        provider: node.providerName || "",
        attempts: r.attempts,
        failures: r.failures,
        failRate: round2(stats.failRate),
        min: round2(stats.min),
        avg: round2(stats.avg),
        max: round2(stats.max),
        mdev: round2(stats.mdev),
      };
    });
  }

  function exportJson() {
    downloadFile(
      "dscd-node-test-results.json",
      JSON.stringify(exportRows(), null, 2),
      "application/json"
    );
  }

  function exportCsv() {
    const rows = exportRows();
    const header = "name,type,provider,attempts,failures,fail_rate_percent,min_ms,avg_ms,max_ms,mdev_ms";
    const lines = rows.map((r) =>
      [
        r.name,
        r.type,
        r.provider,
        r.attempts,
        r.failures,
        r.failRate,
        r.min,
        r.avg,
        r.max,
        r.mdev,
      ]
        .map(csvCell)
        .join(",")
    );
    downloadFile("dscd-node-test-results.csv", [header, ...lines].join("\n"), "text/csv");
  }

  // ----- DNS query -----
  async function queryDns() {
    const name = dnsName.val.trim();
    if (!name || dnsLoading.val) return;
    dnsLoading.val = true;
    dnsError.val = "";
    dnsResult.val = null;
    const started = performance.now();
    try {
      const data = await get<DnsResponse>(
        `/dns/query?name=${encodeURIComponent(name)}&type=${encodeURIComponent(dnsType.val)}`
      );
      dnsElapsed.val = Math.round(performance.now() - started);
      dnsResult.val = data;
    } catch (e: any) {
      dnsElapsed.val = Math.round(performance.now() - started);
      dnsError.val = e.message;
    } finally {
      dnsLoading.val = false;
    }
  }

  // ----- Cache flush -----
  async function flushCache(kind: "dns" | "fakeip") {
    cacheBusy.val = kind;
    try {
      await post(kind === "dns" ? "/cache/dns/flush" : "/cache/fakeip/flush");
      showToast(kind === "dns" ? "DNS cache flushed" : "FakeIP pool flushed", "success");
    } catch (e: any) {
      showToast(`Flush failed: ${e.message}`, "error");
    } finally {
      cacheBusy.val = null;
    }
  }

  // ----- Egress check -----
  async function checkEgress() {
    const source = egressSource.val;
    const url = EGRESS_ENDPOINTS[source];
    egressLoading.val = true;
    egressError.val = "";
    egressData.val = null;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10000);
    const started = performance.now();
    try {
      const res = await fetch(url, { cache: "no-store", signal: controller.signal });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      const text = await res.text();
      if (source === "cloudflare") {
        const kv = parseCloudflareTrace(text);
        if (!kv.ip) throw new Error("Invalid Cloudflare trace response");
        egressElapsed.val = Math.round(performance.now() - started);
        egressData.val = { source, data: kv };
      } else {
        let data: any;
        try {
          data = JSON.parse(text);
        } catch {
          throw new Error("Invalid JSON response");
        }
        egressElapsed.val = Math.round(performance.now() - started);
        egressData.val = { source, data };
      }
    } catch (e: any) {
      egressError.val = e.name === "AbortError" ? "Request timeout" : e.message;
    } finally {
      window.clearTimeout(timer);
      egressLoading.val = false;
    }
  }

  return div(
    { class: "panel panel-utils" },
    div(
      { class: "panel-header" },
      span("Utils")
    ),
    div(
      { class: "utils-body" },
      // ----- Global WebUI settings -----
      div(
        { class: () => `tool-card ${isToolCollapsed("settings") ? "collapsed" : ""}` },
        div(
          { class: "tool-head" },
          toolInfo(
            "settings",
            "WebUI Settings",
            "Connection, appearance, status target, egress source, and delay test settings."
          ),
          div(
            { class: "tool-actions" },
            button(
              {
                class: "btn btn-sm",
                onclick: () => {
                  theme.val = "light";
                  globalTestUrl.val = DEFAULT_TEST_URL;
                  globalExpectedStatus.val = "204";
                  egressSource.val = "ipsb";
                  localStorage.setItem(EGRESS_SOURCE_KEY, "ipsb");
                  latencyGroup.val = "";
                },
              },
              "Reset UI Defaults"
            )
          )
        ),
        div(
          { class: "settings-section" },
          div({ class: "settings-section-title" }, "Connection"),
          div(
            { class: "settings-fields" },
            label(
              { class: "tool-field tool-field-wide" },
              span("API URL"),
              input({
                class: "tool-input tool-input-url",
                type: "text",
                placeholder: "http://127.0.0.1:9090",
                value: connUrl,
                oninput: (e: Event) => {
                  connUrl.val = (e.target as HTMLInputElement).value;
                },
              })
            ),
            label(
              { class: "tool-field" },
              span("Secret"),
              input({
                class: "tool-input tool-input-secret",
                type: "password",
                value: connSecret,
                oninput: (e: Event) => {
                  connSecret.val = (e.target as HTMLInputElement).value;
                },
              })
            ),
            button(
              {
                class: "btn btn-sm",
                disabled: () => connectionBusy.val,
                onclick: applyConnection,
              },
              () => (connectionBusy.val ? "Testing..." : "Apply & Test")
            )
          )
        ),
        div(
          { class: "settings-section" },
          div({ class: "settings-section-title" }, "Delay Test"),
          div(
            { class: "settings-fields" },
            label(
              { class: "tool-field tool-field-wide" },
              span("URL"),
              input({
                class: "tool-input tool-input-url",
                type: "text",
                placeholder: DEFAULT_TEST_URL,
                value: globalTestUrl,
                oninput: (e: Event) => {
                  globalTestUrl.val = (e.target as HTMLInputElement).value;
                },
              })
            ),
            label(
              { class: "tool-field" },
              span("Expected Status"),
              input({
                class: "tool-input",
                type: "text",
                placeholder: "204 / 200-399 / *",
                value: globalExpectedStatus,
                oninput: (e: Event) => {
                  globalExpectedStatus.val = (e.target as HTMLInputElement).value;
                },
              })
            )
          )
        ),
        div(
          { class: "settings-section" },
          div({ class: "settings-section-title" }, "Status & Tools"),
          div(
            { class: "settings-fields" },
            label(
              { class: "tool-field" },
              span("Latency Target"),
              () => {
                const groups = latencyGroupOptions();
                if (groups.length === 0) {
                  return span({ class: "target-loading" }, "Loading...");
                }
                const current = effectiveLatencyGroup(groups);
                return select(
                  {
                    class: "proxy-select",
                    onchange: (e: Event) => {
                      latencyGroup.val = (e.target as HTMLSelectElement).value;
                    },
                  },
                  groups.map(([name]) =>
                    option(
                      { value: name, selected: name === current },
                      name
                    )
                  )
                );
              }
            ),
            label(
              { class: "tool-field" },
              span("Egress Source"),
              () => select(
                {
                  class: "proxy-select",
                  onchange: (e: Event) => {
                    egressSource.val = (e.target as HTMLSelectElement).value as EgressSource;
                    localStorage.setItem(EGRESS_SOURCE_KEY, egressSource.val);
                    egressError.val = "";
                    egressData.val = null;
                  },
                },
                option({ value: "ipsb", selected: egressSource.val === "ipsb" }, "ip.sb"),
                option(
                  { value: "cloudflare", selected: egressSource.val === "cloudflare" },
                  "Cloudflare /cdn-cgi/trace"
                )
              )
            )
          )
        ),
        div(
          { class: "settings-section" },
          div({ class: "settings-section-title" }, "Appearance"),
          div(
            { class: "settings-fields" },
            label(
              { class: "tool-field" },
              span("Theme"),
              () => select(
                {
                  class: "proxy-select",
                  onchange: (e: Event) => {
                    theme.val = (e.target as HTMLSelectElement).value as "light" | "dark";
                  },
                },
                option({ value: "light", selected: theme.val === "light" }, "Light"),
                option({ value: "dark", selected: theme.val === "dark" }, "Dark")
              )
            )
          )
        )
      ),

      // ----- Test all nodes -----
      div(
        { class: () => `tool-card ${isToolCollapsed("nodes") ? "collapsed" : ""}` },
        div(
          { class: "tool-head" },
          toolInfo(
            "nodes",
            "Test All Nodes",
            "Test every proxy node multiple times and report latency statistics and failure rate."
          ),
          div(
            { class: "tool-actions" },
            button(
              {
                class: "btn btn-accent",
                disabled: () => loading.val || running.val || nodes.val.length === 0,
                onclick: () => {
                  setToolOpen("nodes", true);
                  runTests();
                },
              },
              () => (running.val ? "Testing..." : "Test All Nodes")
            ),
            button(
              {
                class: "btn",
                disabled: () => !running.val,
                onclick: stopTests,
              },
              "Stop"
            ),
            button(
              {
                class: "btn",
                disabled: () =>
                  loading.val || running.val || !nodes.val.some((n) => (results.val[n.name]?.failures || 0) > 0),
                onclick: () => {
                  setToolOpen("nodes", true);
                  runTests(failedNodes());
                },
              },
              "Retest Failed"
            )
          )
        ),
        div(
          { class: "tool-controls" },
          label(
            { class: "tool-field" },
            span("Times"),
            input({
              class: "tool-input",
              type: "number",
              min: "1",
              max: "100",
              value: timesInput,
              disabled: () => loading.val || running.val,
              oninput: (e: Event) => {
                timesInput.val = (e.target as HTMLInputElement).value;
              },
            })
          ),
          label(
            { class: "tool-field" },
            span("Timeout (s)"),
            input({
              class: "tool-input",
              type: "number",
              min: "0.5",
              max: "30",
              step: "0.5",
              value: timeoutInput,
              disabled: () => loading.val || running.val,
              oninput: (e: Event) => {
                timeoutInput.val = (e.target as HTMLInputElement).value;
              },
            })
          ),
          label(
            { class: "tool-field" },
            span("Concurrency"),
            input({
              class: "tool-input",
              type: "number",
              min: "1",
              max: "64",
              value: concurrencyInput,
              disabled: () => loading.val || running.val,
              oninput: (e: Event) => {
                concurrencyInput.val = (e.target as HTMLInputElement).value;
              },
            })
          ),
          label(
            { class: "tool-field tool-field-grow" },
            span("Filter"),
            input({
              class: "tool-input tool-input-grow",
              type: "text",
              placeholder: "Name / type / provider...",
              value: filterQuery,
              oninput: (e: Event) => {
                filterQuery.val = (e.target as HTMLInputElement).value;
              },
            })
          ),
          label(
            { class: "tool-field" },
            span("Sort"),
            () =>
              select(
                {
                  class: "proxy-select",
                  onchange: (e: Event) => {
                    const value = (e.target as HTMLSelectElement).value as SortField;
                    sortField.val = value;
                    sortDesc.val = value === "fail";
                  },
                },
                [
                  ["default", "Default"],
                  ["avg", "Avg"],
                  ["min", "Min"],
                  ["max", "Max"],
                  ["fail", "Fail"],
                ].map(([value, text]) =>
                  option({ value, selected: value === sortField.val }, text)
                )
              )
          ),
          button(
            {
              class: "btn btn-sm",
              title: "Toggle sort direction",
              disabled: () => sortField.val === "default",
              onclick: () => {
                sortDesc.val = !sortDesc.val;
              },
            },
            () => (sortDesc.val ? "Desc" : "Asc")
          ),
          button({ class: "btn btn-sm", disabled: () => nodes.val.length === 0, onclick: exportCsv }, "Export CSV"),
          button({ class: "btn btn-sm", disabled: () => nodes.val.length === 0, onclick: exportJson }, "Export JSON")
        ),
        div(
          { class: "tool-summary" },
          span(() => `Nodes ${summary().total}`),
          span({ class: "summary-ok" }, () => `OK ${summary().ok}`),
          span({ class: "summary-warn" }, () => `WARN ${summary().warn}`),
          span({ class: "summary-fail" }, () => `FAIL ${summary().fail}`),
          span(() => {
            const s = summary();
            if (s.testing > 0) return `Testing ${s.testing}`;
            if (s.total > 0 && s.done === s.total) return "Complete";
            return "";
          })
        ),
        div(
          { class: "progress-track" },
          div({
            class: "progress-fill",
            style: () => `width: ${summary().percent.toFixed(1)}%`,
          })
        ),
        div(
          { class: "tool-results" },
          () => {
            if (loading.val) {
              return div({ class: "empty-state" }, "Loading nodes...");
            }
            if (nodes.val.length === 0) {
              return div({ class: "empty-state" }, "No proxy nodes found");
            }
            void sortTick.val;
            const list = displayNodes();
            if (list.length === 0) {
              return div({ class: "empty-state" }, "No matching nodes");
            }
            return table(
              { class: "conn-table result-table" },
              thead(
                tr(
                  th("Node"),
                  th("Type"),
                  th("Provider"),
                  th("Min"),
                  th("Avg"),
                  th("Max"),
                  th("mdev"),
                  th("Fail")
                )
              ),
              tbody(
                ...list.map((node) =>
                  () => {
                    const r = results.val[node.name] || {
                      status: "pending",
                      attempts: 0,
                      failures: 0,
                      samples: [],
                    };
                    const stats = nodeStats(r);
                    const failClass =
                      r.attempts === 0
                        ? "result-pending"
                        : stats.failRate > FAIL_RATE_THRESHOLD
                          ? "result-fail"
                          : stats.failRate > 0
                            ? "result-warn"
                            : "result-ok";
                    return tr(
                      td(
                        { class: "result-node", title: node.name },
                        node.name,
                        r.status === "testing"
                          ? span(
                              { class: "node-progress" },
                              ` (${r.attempts}/${timesInput.val})`
                            )
                          : null
                      ),
                      td(proxyTypeLabel(node.type)),
                      td({ class: "result-provider" }, node.providerName || "-"),
                      td({ class: "result-stat" }, formatMs(stats.min)),
                      td({ class: "result-stat" }, formatMs(stats.avg)),
                      td({ class: "result-stat" }, formatMs(stats.max)),
                      td({ class: "result-stat" }, formatMs(stats.mdev)),
                      td(
                        { class: `result-fail-rate ${failClass}` },
                        r.attempts > 0 ? formatPercent(stats.failRate) : "—"
                      )
                    );
                  }
                )
              )
            );
          }
        )
      ),

      // ----- DNS query -----
      div(
        { class: () => `tool-card ${isToolCollapsed("dns") ? "collapsed" : ""}` },
        div(
          { class: "tool-head" },
          toolInfo(
            "dns",
            "DNS Query",
            "Query a domain using mihomo's configured DNS resolver."
          )
        ),
        div(
          { class: "tool-controls" },
          input({
            class: "tool-input tool-input-grow",
            type: "text",
            placeholder: "example.com",
            value: dnsName,
            oninput: (e: Event) => {
              dnsName.val = (e.target as HTMLInputElement).value;
            },
            onkeydown: (e: KeyboardEvent) => {
              if (e.key === "Enter") void queryDns();
            },
          }),
          () =>
            select(
              {
                class: "proxy-select",
                onchange: (e: Event) => {
                  dnsType.val = (e.target as HTMLSelectElement).value;
                },
              },
              DNS_TYPES.map((t) =>
                option({ value: t, selected: t === dnsType.val }, t)
              )
            ),
          button(
            {
              class: "btn btn-accent",
              disabled: () => dnsLoading.val || !dnsName.val.trim(),
              onclick: queryDns,
            },
            () => (dnsLoading.val ? "Querying..." : "Query")
          )
        ),
        () => {
          if (dnsError.val) {
            return div({ class: "tool-error" }, dnsError.val);
          }
          const r = dnsResult.val;
          if (!r) return div({ class: "tool-result-empty" });
          const answers = r.Answer || [];
          return div(
            { class: "dns-result" },
            div(
              { class: "tool-summary" },
              span(`Status ${DNS_RCODES[r.Status] ?? r.Status}`),
              span(`Time ${dnsElapsed.val ?? "—"}ms`),
              span(`Answers ${answers.length}`)
            ),
            answers.length > 0
              ? div(
                  { class: "dns-answers" },
                  ...answers.map((a) =>
                    div(
                      { class: "dns-answer" },
                      span({ class: "dns-answer-data" }, a.data),
                      span(
                        { class: "dns-answer-meta" },
                        `${DNS_TYPE_NAMES[a.type] ?? a.type} · TTL ${a.TTL}s`
                      )
                    )
                  )
                )
              : div({ class: "empty-state" }, "No answers")
          );
        }
      ),

      // ----- Cache maintenance -----
      div(
        { class: () => `tool-card ${isToolCollapsed("cache") ? "collapsed" : ""}` },
        div(
          { class: "tool-head" },
          toolInfo(
            "cache",
            "Cache",
            "Flush mihomo DNS cache or FakeIP pool."
          )
        ),
        div(
          { class: "tool-controls" },
          button(
            {
              class: "btn",
              disabled: () => cacheBusy.val !== null,
              onclick: () => flushCache("dns"),
            },
            () => (cacheBusy.val === "dns" ? "Flushing..." : "Flush DNS Cache")
          ),
          button(
            {
              class: "btn",
              disabled: () => cacheBusy.val !== null,
              onclick: () => flushCache("fakeip"),
            },
            () => (cacheBusy.val === "fakeip" ? "Flushing..." : "Flush FakeIP Pool")
          )
        )
      ),

      // ----- Egress / IP check -----
      div(
        { class: () => `tool-card ${isToolCollapsed("egress") ? "collapsed" : ""}` },
        div(
          { class: "tool-head" },
          toolInfo(
            "egress",
            "Egress Check",
            "Check the current egress IP and location via the browser's network path."
          ),
          div(
            { class: "tool-actions" },
            button(
              {
                class: "btn btn-accent",
                disabled: () => egressLoading.val,
                onclick: () => {
                  setToolOpen("egress", true);
                  checkEgress();
                },
              },
              () => (egressLoading.val ? "Checking..." : "Check Egress")
            )
          )
        ),
        () => {
          if (egressError.val) {
            return div({ class: "tool-error" }, egressError.val);
          }
          const result = egressData.val;
          if (!result) return div({ class: "tool-result-empty" });
          const info = egressSummary(result.source, result.data);
          if (!info.ip) {
            return div(
              { class: "egress-result" },
              div(
                { class: "tool-summary" },
                span(`Time ${egressElapsed.val ?? "—"}ms`)
              ),
              div(
                { class: "code-block" },
                typeof result.data === "string"
                  ? result.data
                  : JSON.stringify(result.data, null, 2)
              )
            );
          }
          return div(
            { class: "egress-result" },
            div(
              { class: "info-row egress-row" },
              span({ class: "info-label" }, "IP"),
              span({ class: "info-value" }, info.ip)
            ),
            div(
              { class: "info-row egress-row" },
              span({ class: "info-label" }, "Location"),
              span({ class: "info-value" }, info.location || "—")
            ),
            info.org
              ? div(
                  { class: "info-row egress-row" },
                  span({ class: "info-label" }, "Org / ASN"),
                  span({ class: "info-value" }, info.org)
                )
              : null,
            ...info.extra.map((item) =>
              div(
                { class: "info-row egress-row" },
                span({ class: "info-label" }, item.label),
                span({ class: "info-value" }, item.value)
              )
            ),
            div(
              { class: "info-row egress-row" },
              span({ class: "info-label" }, "Time"),
              span({ class: "info-value" }, `${egressElapsed.val ?? "—"}ms`)
            )
          );
        }
      )
    )
  );
}
