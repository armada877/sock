export type LocalModels = "on" | "off";

export const LOCAL_MODELS_OFF_LINE =
  "local models: off (SANDBOX_NO_LOCAL_MODELS=1). This run is not a pass for the filter path, pi, or arms B and C.";

export function localModelsFrom(env: Record<string, string | undefined> = process.env): LocalModels {
  return env.RUN_LOCAL_MODELS === "off" ? "off" : "on";
}

export function localModelsLines(mode: LocalModels): string[] {
  return mode === "off" ? [LOCAL_MODELS_OFF_LINE] : [];
}
