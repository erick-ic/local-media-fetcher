import crypto from "node:crypto";

export interface PreviewStreamEntry {
  url: string;
  headers: Record<string, string>;
  kind: "video" | "audio";
  mimeType: string;
  createdAt: number;
}

const MAX_ENTRIES = 40;
const TTL_MS = 20 * 60 * 1000;

const globalForPreview = globalThis as {
  __lmfPreviewRegistry?: Map<string, PreviewStreamEntry>;
};

function getRegistry(): Map<string, PreviewStreamEntry> {
  if (!globalForPreview.__lmfPreviewRegistry) {
    globalForPreview.__lmfPreviewRegistry = new Map();
  }
  return globalForPreview.__lmfPreviewRegistry;
}

function pruneExpired(registry: Map<string, PreviewStreamEntry>) {
  const now = Date.now();
  registry.forEach((entry, key) => {
    if (now - entry.createdAt > TTL_MS) {
      registry.delete(key);
    }
  });
  while (registry.size > MAX_ENTRIES) {
    const oldestKey = registry.keys().next().value;
    if (!oldestKey) break;
    registry.delete(oldestKey);
  }
}

export function registerPreviewStream(
  entry: Omit<PreviewStreamEntry, "createdAt">
): string {
  const registry = getRegistry();
  pruneExpired(registry);
  const token = crypto.randomBytes(12).toString("hex");
  registry.set(token, { ...entry, createdAt: Date.now() });
  return token;
}

export function getPreviewStream(token: string): PreviewStreamEntry | null {
  if (!/^[a-f0-9]{16,64}$/i.test(token)) return null;
  const registry = getRegistry();
  const entry = registry.get(token);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > TTL_MS) {
    registry.delete(token);
    return null;
  }
  return entry;
}
