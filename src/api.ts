import { apiUrl, secret, connectionError, proxies, globalTestUrl, globalExpectedStatus } from "./state";
import { DEFAULT_TEST_URL } from "./utils";

async function request<T>(
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (secret.val) {
    headers["Authorization"] = `Bearer ${secret.val}`;
  }

  const url = apiUrl.val + path;
  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText}${text ? ": " + text : ""}`);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export async function get<T>(path: string): Promise<T> {
  return request<T>("GET", path);
}

export async function put(path: string, body: unknown): Promise<void> {
  await request<void>("PUT", path, body);
}

export async function post<T = unknown>(path: string, body?: unknown): Promise<T> {
  return request<T>("POST", path, body);
}

export async function del(path: string): Promise<void> {
  await request<void>("DELETE", path);
}

export function ws(
  path: string,
  onMessage: (data: any) => void
): WebSocket {
  const protocol = apiUrl.val.startsWith("https") ? "wss" : "ws";
  const baseUrl = apiUrl.val.replace(/^https?:\/\//, "");
  const sep = path.includes("?") ? "&" : "?";
  const tokenParam = secret.val ? `${sep}token=${encodeURIComponent(secret.val)}` : "";
  const wsUrl = `${protocol}://${baseUrl}${path}${tokenParam}`;

  const socket = new WebSocket(wsUrl);

  socket.addEventListener("open", () => {
    connectionError.val = "";
  });

  socket.addEventListener("message", (event) => {
    try {
      const data = JSON.parse(event.data);
      onMessage(data);
    } catch {
      // ignore non-JSON messages
    }
  });

  socket.addEventListener("error", () => {
    connectionError.val = "WebSocket connection error";
  });

  socket.addEventListener("close", () => {
    // reconnect handled by caller
  });

  return socket;
}

export async function checkConnection(): Promise<boolean> {
  try {
    await get("/version");
    return true;
  } catch {
    return false;
  }
}

let providerProxyCache: Record<string, string> | null = null;

async function findProviderForProxy(proxyName: string): Promise<string | undefined> {
  if (providerProxyCache && providerProxyCache[proxyName]) {
    return providerProxyCache[proxyName];
  }
  const data = await get<{
    providers: Record<string, { proxies?: { name: string }[] }>;
  }>("/providers/proxies");
  const map: Record<string, string> = {};
  for (const [providerName, provider] of Object.entries(data.providers || {})) {
    for (const proxy of provider.proxies || []) {
      map[proxy.name] = providerName;
    }
  }
  providerProxyCache = map;
  return map[proxyName];
}

export function buildDelayTestQuery(timeoutMs: number, urlOverride?: string): string {
  const url = (urlOverride || globalTestUrl.val || DEFAULT_TEST_URL).trim();
  const parts = [`url=${encodeURIComponent(url)}`, `timeout=${timeoutMs}`];
  const expected = globalExpectedStatus.val.trim();
  if (expected && expected !== "*") {
    parts.push(`expected=${encodeURIComponent(expected)}`);
  }
  return parts.join("&");
}

export async function getProxyDelay(
  proxyName: string,
  providerName?: string,
  timeoutMs = 5000
): Promise<number> {
  const query = buildDelayTestQuery(timeoutMs);

  // Proxy-provider nodes are not exposed under /proxies/:name in mihomo.
  // Their individual delay endpoint is under the provider route.
  if (!providerName && !proxies.val[proxyName]) {
    providerName = await findProviderForProxy(proxyName);
  }

  const path = providerName
    ? `/providers/proxies/${encodeURIComponent(providerName)}/${encodeURIComponent(proxyName)}/healthcheck?${query}`
    : `/proxies/${encodeURIComponent(proxyName)}/delay?${query}`;

  const data = await get<{ delay: number }>(path);
  return data.delay > 0 ? data.delay : -1;
}
