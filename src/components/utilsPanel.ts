import van from "vanjs-core";
import {
  connected,
  proxies,
  providers,
  reconnectTick,
  ProviderInfo,
  ProxyInfo,
} from "../state";
import { get, getProxyDelay } from "../api";
import { proxyTypeLabel } from "../utils";

const { div, span, table, thead, tbody, tr, th, td, button, input, label } = van.tags;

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

const FAIL_RATE_THRESHOLD = 5;

export function UtilsPanel() {
  const nodes = van.state<TestNode[]>([]);
  const results = van.state<Record<string, NodeResult>>({});
  const loading = van.state(true);
  const running = van.state(false);
  const timesInput = van.state("20");
  const timeoutInput = van.state("3");
  const concurrencyInput = van.state("16");
  let runId = 0;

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
    const next: Record<string, NodeResult> = { ...results.val };
    for (const node of nodes.val) {
      const r = next[node.name];
      if (r && r.status === "testing") {
        next[node.name] = { ...r, status: "done" };
      }
    }
    results.val = next;
  }

  async function runTests() {
    if (running.val || nodes.val.length === 0) return;

    const attemptsPerNode = Math.max(1, Math.min(100, Math.floor(Number(timesInput.val) || 20)));
    const timeoutSec = Math.max(0.5, Math.min(30, Number(timeoutInput.val) || 3));
    const timeoutMs = Math.round(timeoutSec * 1000);
    const concurrency = Math.max(1, Math.min(64, Math.floor(Number(concurrencyInput.val) || 16)));
    timesInput.val = String(attemptsPerNode);
    timeoutInput.val = String(timeoutSec);
    concurrencyInput.val = String(concurrency);

    const list = nodes.val;
    const currentRun = ++runId;
    const initial: Record<string, NodeResult> = {};
    for (const node of list) {
      initial[node.name] = { status: "pending", attempts: 0, failures: 0, samples: [] };
    }
    results.val = initial;
    running.val = true;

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
        results.val = { ...results.val, [node.name]: local };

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
          results.val = { ...results.val, [node.name]: local };
        }

        results.val = {
          ...results.val,
          [node.name]: { ...local, status: "done" },
        };
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(concurrency, list.length) }, () => worker())
    );
    if (currentRun === runId) {
      running.val = false;
    }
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

  return div(
    { class: "panel panel-utils" },
    div(
      { class: "panel-header" },
      span("Utils")
    ),
    div(
      { class: "utils-body" },
      div(
        { class: "tool-card" },
        div(
          { class: "tool-head" },
          div(
            { class: "tool-info" },
            div({ class: "tool-title" }, "Test All Nodes"),
            div(
              { class: "tool-desc" },
              "Test every proxy node multiple times and report latency statistics and failure rate."
            )
          ),
          div(
            { class: "tool-actions" },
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
            button(
              {
                class: "btn btn-accent",
                disabled: () => loading.val || running.val || nodes.val.length === 0,
                onclick: runTests,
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
            )
          )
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
            const list = nodes.val;
            if (list.length === 0) {
              return div({ class: "empty-state" }, "No proxy nodes found");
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
      )
    )
  );
}
