import van from "vanjs-core";
import { connected } from "../state";
import { get } from "../api";

const { div, span, table, thead, tbody, tr, th, td, button, input } = van.tags;

interface RuleExtra {
  disabled?: boolean;
  hitCount?: number;
}

interface RuleInfo {
  index: number;
  type: string;
  payload: string;
  proxy: string;
  size: number;
  extra?: RuleExtra;
}

export function RuleList() {
  const items = van.state<RuleInfo[]>([]);
  const loading = van.state(true);
  const query = van.state("");

  async function fetchRules() {
    loading.val = true;
    try {
      const data = await get<{ rules: RuleInfo[] }>("/rules");
      items.val = data.rules || [];
    } catch {
      // silent
    } finally {
      loading.val = false;
    }
  }

  van.derive(() => {
    if (connected.val) {
      fetchRules();
    }
  });

  return div(
    { class: "panel" },
    div(
      { class: "panel-header" },
      span(() => `Rules (${items.val.length})`),
      div(
        { class: "panel-header-tools" },
        input({
          class: "filter-input",
          type: "text",
          placeholder: "Filter rules...",
          value: query,
          oninput: (e: Event) => {
            query.val = (e.target as HTMLInputElement).value;
          },
        }),
        button({ class: "btn btn-sm", onclick: fetchRules }, "Refresh")
      )
    ),
    () => {
      if (loading.val) {
        return div({ class: "empty-state" }, "Loading rules...");
      }
      const q = query.val.trim().toLowerCase();
      const rows = q
        ? items.val.filter((r) =>
            r.type.toLowerCase().includes(q) ||
            r.payload.toLowerCase().includes(q) ||
            r.proxy.toLowerCase().includes(q)
          )
        : items.val;

      if (rows.length === 0) {
        return div({ class: "empty-state" }, items.val.length === 0 ? "No rules" : "No matching rules");
      }

      return table(
        { class: "conn-table rule-table" },
        thead(
          tr(
            th("#"),
            th("Type"),
            th("Payload"),
            th("Proxy"),
            th("Hits")
          )
        ),
        tbody(
          rows.map((r) =>
            tr(
              { class: r.extra?.disabled ? "rule-disabled" : "" },
              td({ class: "rule-index" }, String(r.index)),
              td(r.type),
              td({ class: "rule-payload", title: r.payload }, r.payload || "-"),
              td(r.proxy || "-"),
              td({ class: "rule-hits" }, String(r.extra?.hitCount ?? 0))
            )
          )
        )
      );
    }
  );
}
