/// <reference types="vite/client" />

// In the local demo, only the optional lookup service contacts NHTSA.
export const separateLookup = import.meta.env.DEV && import.meta.env.VITE_SEPARATE_LOOKUP === "1";
const origin = separateLookup ? "http://127.0.0.1:8001" : "";

export const aiOrigin = separateLookup ? "http://127.0.0.1:8002" : "";

export async function lookupAvailable(service: "vehicles" | "ai" = "vehicles") {
  try {
    const response = await fetch((service === "ai" ? aiOrigin : origin) + "/api/health", { cache: "no-store", signal: AbortSignal.timeout(2000) });
    if (!response.ok) return false;
    const health = await response.json();
    return health.status === "ok" && (service === "ai" ? health.ai_configured === true : health.vehicle_lookup === true);
  } catch {
    return false;
  }
}

export async function loadOptions(path: string, signal: AbortSignal, savedOnly: boolean) {
  const init: RequestInit = { signal, cache: "no-store" };
  try {
    const response = await fetch((savedOnly ? "" : origin) + path, init);
    if (!response.ok) throw new Error("Could not load vehicle options.");
    return await response.json();
  } catch (error) {
    if (savedOnly || !separateLookup || signal.aborted) throw error;
    const saved = await fetch(path, init);
    if (!saved.ok) throw error;
    return { ...await saved.json(), incomplete: true, fallback: true };
  }
}

export async function syncReports(params: URLSearchParams) {
  try {
    return await fetch(origin + "/api/vehicles/sync?" + params, { method: "POST" });
  } catch {
    throw new Error("Live reports are unavailable. You can still open saved vehicles in the Garage.");
  }
}
