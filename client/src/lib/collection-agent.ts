const primaryUrl = "http://127.0.0.1:19527";
const upgradeUrl = "http://127.0.0.1:19528";

export const minAgentVersion = "2.4";

function isVersionAtLeast(current: string, minimum: string) {
  const parts = current.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const required = minimum.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(parts.length, required.length); i++) {
    const difference = (parts[i] ?? 0) - (required[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}

type AgentConnection = { status: "online"; url: string } | { status: "outdated" | "offline"; url: null };

export async function findCollectionAgent(minVersion?: string): Promise<AgentConnection> {
  let outdated = false;
  for (const url of [primaryUrl, upgradeUrl]) {
    try {
      const response = await fetch(`${url}/health`, {
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) continue;
      const info = await response.json();
      if (info?.status !== "ok" || (url === upgradeUrl && info.service !== "compass-collector")) continue;
      if (!minVersion || isVersionAtLeast(String(info.version || "0"), minVersion)) {
        return { status: "online", url };
      }
      outdated = true;
    } catch { /* The other loopback port may already have the updated helper. */ }
  }
  return { status: outdated ? "outdated" : "offline", url: null };
}
