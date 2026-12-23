import van from "vanjs-core";
import {
  traffic,
  connected,
  autoRefresh,
  activeTab,
  reconnectTick,
  proxies,
  formatSpeed,
  ProxyInfo,
} from "../state";
import { get, getProxyDelay } from "../api";

const { div, span, select, option } = van.tags;

const TRAFFIC_MAX_POINTS = 60;
const LATENCY_MAX_POINTS = 36;
const LATENCY_INTERVAL_MS = 5000;
const LATENCY_GROUP_KEY = "clash-latency-group";

interface TrafficPoint {
  up: number;
  down: number;
}

const trafficHistory = van.state<TrafficPoint[]>([]);
const latencyHistory = van.state<number[]>([]);
const latencyGroup = van.state<string>(localStorage.getItem(LATENCY_GROUP_KEY) || "");

let lastTrafficRef: unknown = null;
let latencyTimer: number | null = null;
let latencySampling = false;
let lastLatencyNode = "";

function getProxyGroups(): [string, ProxyInfo][] {
  return Object.entries(proxies.val).filter(
    ([, info]) => Array.isArray(info.all) && typeof info.now === "string"
  );
}

function currentGroupName(): string {
  const groups = getProxyGroups();
  if (groups.length === 0) return "";
  if (latencyGroup.val && groups.some(([name]) => name === latencyGroup.val)) {
    return latencyGroup.val;
  }
  if (proxies.val["PROXY"]) return "PROXY";
  const nonGlobal = groups.find(([name]) => name !== "GLOBAL");
  return (nonGlobal ?? groups[0])[0];
}

function resolveSelectedNode(groupName: string): string | undefined {
  let current = proxies.val[groupName]?.now;
  const visited = new Set<string>();
  while (current && !visited.has(current)) {
    visited.add(current);
    const info = proxies.val[current];
    if (info && Array.isArray(info.all) && typeof info.now === "string" && info.now) {
      current = info.now;
    } else {
      return current;
    }
  }
  return current || undefined;
}

function pushLatency(delay: number) {
  const next = [...latencyHistory.val, delay];
  if (next.length > LATENCY_MAX_POINTS) {
    next.splice(0, next.length - LATENCY_MAX_POINTS);
  }
  latencyHistory.val = next;
}

async function sampleLatency() {
  if (latencySampling) return;
  const group = currentGroupName();
  if (!group) return;
  const node = resolveSelectedNode(group);
  if (!node) return;

  if (node !== lastLatencyNode) {
    lastLatencyNode = node;
    latencyHistory.val = [];
  }

  latencySampling = true;
  try {
    pushLatency(await getProxyDelay(node));
  } catch {
    pushLatency(-1);
  } finally {
    latencySampling = false;
  }
}

function startLatencySampling() {
  if (latencyTimer !== null) return;
  latencyTimer = window.setInterval(sampleLatency, LATENCY_INTERVAL_MS);
}

function stopLatencySampling() {
  if (latencyTimer !== null) {
    clearInterval(latencyTimer);
    latencyTimer = null;
  }
}

async function fetchProxies() {
  try {
    const data = await get<{ proxies: Record<string, ProxyInfo> }>("/proxies");
    proxies.val = data.proxies || {};
  } catch {
    // silent
  }
}

function selectLatencyGroup(groupName: string) {
  latencyGroup.val = groupName;
  localStorage.setItem(LATENCY_GROUP_KEY, groupName);
  lastLatencyNode = "";
  latencyHistory.val = [];
  void sampleLatency();
}

// Record traffic rates whenever the traffic WebSocket updates.
van.derive(() => {
  const t = traffic.val;
  if (!connected.val || !autoRefresh.val) return;
  if (t === lastTrafficRef) return;
  lastTrafficRef = t;
  const next = [...trafficHistory.val, { up: Math.max(0, t.up), down: Math.max(0, t.down) }];
  if (next.length > TRAFFIC_MAX_POINTS) {
    next.splice(0, next.length - TRAFFIC_MAX_POINTS);
  }
  trafficHistory.val = next;
});

// Sample the currently selected node's latency while the status tab is visible.
van.derive(() => {
  void reconnectTick.val;
  void proxies.val;
  if (connected.val && autoRefresh.val && activeTab.val === "status") {
    startLatencySampling();
    void sampleLatency();
  } else {
    stopLatencySampling();
  }
});

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const exp = Math.floor(Math.log10(value));
  const base = 10 ** exp;
  const frac = value / base;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  return nice * base;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

interface ChartSeries {
  values: (number | null)[];
  color: string;
  dashed?: boolean;
}

function buildChartHtml(params: {
  series: ChartSeries[];
  max: number;
  slotCount: number;
  yTicks: number[];
  yFormat: (value: number) => string;
  xLabels: string[];
  hasData?: boolean;
  failedValues?: boolean[];
}): string {
  const { series, max, slotCount, yTicks, yFormat, xLabels, failedValues } = params;
  const hasData =
    params.hasData ?? series.some((s) => s.values.some((v) => v !== null && v >= 0));
  if (!hasData) {
    return `<div class="chart-empty">Waiting for data...</div>`;
  }

  const parts: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const y = i * 25;
    parts.push(
      `<line x1="0" y1="${y}" x2="100" y2="${y}" style="stroke:var(--border)" stroke-width="1" vector-effect="non-scaling-stroke"/>`
    );
  }

  for (const s of series) {
    const offset = Math.max(0, slotCount - s.values.length);
    const segments: string[][] = [];
    let segment: string[] = [];
    s.values.forEach((value, index) => {
      if (value === null || value < 0) {
        if (segment.length) {
          segments.push(segment);
          segment = [];
        }
        return;
      }
      const x = slotCount <= 1 ? 100 : ((offset + index) / (slotCount - 1)) * 100;
      const y = 100 - (Math.min(value, max) / max) * 100;
      segment.push(`${x.toFixed(2)},${y.toFixed(2)}`);
    });
    if (segment.length) segments.push(segment);

    for (const seg of segments) {
      if (seg.length === 1) {
        const [x, y] = seg[0].split(",");
        const markerY = Number(y);
        parts.push(
          `<line x1="${x}" y1="${markerY}" x2="${x}" y2="${(markerY + 0.01).toFixed(2)}" style="stroke:${s.color}" stroke-width="4" stroke-linecap="square" vector-effect="non-scaling-stroke"/>`
        );
      } else {
        parts.push(
          `<polyline points="${seg.join(" ")}" fill="none" style="stroke:${s.color}" stroke-width="${s.dashed ? 1.25 : 1.5}"${s.dashed ? ' stroke-dasharray="4 3"' : ""} vector-effect="non-scaling-stroke"/>`
        );
      }
    }
  }

  if (failedValues) {
    const failedOffset = Math.max(0, slotCount - failedValues.length);
    failedValues.forEach((failed, index) => {
      if (!failed) return;
      const x = slotCount <= 1 ? 100 : ((failedOffset + index) / (slotCount - 1)) * 100;
      parts.push(
        `<line x1="${x.toFixed(2)}" y1="98" x2="${x.toFixed(2)}" y2="98.01" style="stroke:var(--red)" stroke-width="5" stroke-linecap="square" vector-effect="non-scaling-stroke"/>`
      );
    });
  }

  const yLabels = yTicks
    .map((tick) => `<span>${escapeHtml(yFormat(tick))}</span>`)
    .join("");
  const xLabelHtml = xLabels
    .map((label) => `<span>${escapeHtml(label)}</span>`)
    .join("");

  return `<div class="chart-svg-wrap"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${parts.join("")}</svg></div><div class="chart-y-labels">${yLabels}</div><div class="chart-x-labels">${xLabelHtml}</div>`;
}

function formatTrafficTick(bytesPerSec: number): string {
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  if (bytesPerSec >= 1024) {
    return `${Math.round(bytesPerSec / 1024)} KB/s`;
  }
  return `${Math.round(bytesPerSec)} B/s`;
}

function renderTrafficChart(): string {
  const history = trafficHistory.val;
  const up = history.map((p) => p.up);
  const down = history.map((p) => p.down);
  const peak = Math.max(10 * 1024, ...up, ...down);
  const max = niceMax(peak / 1024) * 1024;
  return buildChartHtml({
    series: [
      { values: up, color: "var(--muted)", dashed: true },
      { values: down, color: "var(--text)" },
    ],
    max,
    slotCount: TRAFFIC_MAX_POINTS,
    yTicks: [max, max * 0.75, max * 0.5, max * 0.25, 0],
    yFormat: formatTrafficTick,
    xLabels: ["-60s", "-30s", "now"],
  });
}

function renderLatencyChart(): string {
  const history = latencyHistory.val;
  const values = history.map((d) => (d > 0 ? d : null));
  const positive = values.filter((v): v is number => v !== null);
  const max = niceMax(Math.max(100, ...positive));
  return buildChartHtml({
    series: [{ values, color: "var(--text)" }],
    max,
    slotCount: LATENCY_MAX_POINTS,
    yTicks: [max, max * 0.75, max * 0.5, max * 0.25, 0],
    yFormat: (v) => `${Math.round(v)}ms`,
    xLabels: ["-3m", "-1.5m", "now"],
    hasData: history.length > 0,
    failedValues: history.map((d) => d <= 0),
  });
}

function statItem(label: string, value: string, valueClass = "stat-value"): string {
  return `<span class="stat-item"><span class="stat-label">${escapeHtml(label)}</span><span class="${valueClass}">${escapeHtml(value)}</span></span>`;
}

function renderTrafficStats(): string {
  const history = trafficHistory.val;
  if (history.length === 0) {
    return `<span class="stat-empty">No data</span>`;
  }
  let upSum = 0;
  let downSum = 0;
  let upPeak = 0;
  let downPeak = 0;
  for (const p of history) {
    upSum += p.up;
    downSum += p.down;
    upPeak = Math.max(upPeak, p.up);
    downPeak = Math.max(downPeak, p.down);
  }
  const avgUp = upSum / history.length;
  const avgDown = downSum / history.length;
  return [
    statItem("↑ Avg", formatSpeed(avgUp)),
    statItem("↑ Peak", formatSpeed(upPeak)),
    statItem("↓ Avg", formatSpeed(avgDown)),
    statItem("↓ Peak", formatSpeed(downPeak)),
  ].join("");
}

function renderLatencyStats(): string {
  const history = latencyHistory.val;
  if (history.length === 0) {
    return `<span class="stat-empty">No samples</span>`;
  }
  const samples = history.filter((v) => v > 0);
  const failRate = ((history.length - samples.length) / history.length) * 100;
  const failLabel = `${failRate.toFixed(1).replace(/\.0$/, "")}%`;
  const failClass =
    failRate > 5
      ? "stat-value stat-fail"
      : failRate > 0
        ? "stat-value stat-warn"
        : "stat-value";
  const failStat = statItem("Fail", failLabel, failClass);
  if (samples.length === 0) {
    return failStat;
  }
  const avg = samples.reduce((sum, v) => sum + v, 0) / samples.length;
  const min = Math.min(...samples);
  const max = Math.max(...samples);
  const variance =
    samples.reduce((sum, v) => sum + (v - avg) ** 2, 0) / samples.length;
  const mdev = Math.sqrt(variance);
  const ms = (v: number) => `${Math.round(v)}ms`;
  return [
    statItem("Avg", ms(avg)),
    statItem("Min", ms(min)),
    statItem("Max", ms(max)),
    statItem("mdev", ms(mdev)),
    failStat,
  ].join("");
}

export function StatusPanel() {
  van.derive(() => {
    if (connected.val) {
      void reconnectTick.val;
      fetchProxies();
    }
  });

  const trafficLegend = div(
    { class: "chart-legend" },
    span(
      { class: "legend-item" },
      span({ class: "legend-swatch upload" }),
      () => `Upload ${formatSpeed(traffic.val.up)}`
    ),
    span(
      { class: "legend-item" },
      span({ class: "legend-swatch download" }),
      () => `Download ${formatSpeed(traffic.val.down)}`
    )
  );

  const latencyLegend = div(
    { class: "chart-legend" },
    span(
      { class: "chart-target-name" },
      () => {
        const group = currentGroupName();
        return (group && resolveSelectedNode(group)) || "No target";
      }
    ),
    span(
      () => {
        const last = latencyHistory.val[latencyHistory.val.length - 1];
        if (last === undefined) return "—";
        return last > 0 ? `${last}ms` : "Timeout";
      }
    )
  );

  return div(
    { class: "panel panel-status" },
    div(
      { class: "panel-header" },
      span("Status"),
      div(
        { class: "panel-header-tools" },
        span({ class: "target-label" }, "Latency target"),
        () => {
          const groups = getProxyGroups();
          if (groups.length === 0) {
            return span({ class: "target-loading" }, "Loading...");
          }
          return select(
            {
              class: "proxy-select status-target",
              onchange: (e: Event) => {
                selectLatencyGroup((e.target as HTMLSelectElement).value);
              },
            },
            ...groups.map(([name]) =>
              option(
                { value: name, selected: name === currentGroupName() },
                name
              )
            )
          );
        }
      )
    ),
    div(
      { class: "status-charts" },
      div(
        { class: "chart-section" },
        div(
          { class: "chart-head" },
          span({ class: "chart-title" }, "Traffic"),
          trafficLegend
        ),
        div({
          class: "chart-plot",
          innerHTML: () => renderTrafficChart(),
        }),
        div({
          class: "chart-stats",
          innerHTML: () => renderTrafficStats(),
        })
      ),
      div(
        { class: "chart-section" },
        div(
          { class: "chart-head" },
          span({ class: "chart-title" }, "Latency"),
          latencyLegend
        ),
        div({
          class: "chart-plot",
          innerHTML: () => renderLatencyChart(),
        }),
        div({
          class: "chart-stats",
          innerHTML: () => renderLatencyStats(),
        })
      )
    )
  );
}
