export type InstanceSource = "expected" | "pinned";

export type ResolvedInstance = { instance_id: string; instance_source: InstanceSource };

export const resolveInstance = (live: string, expected: string | undefined): ResolvedInstance | undefined => {
  if (expected === undefined) return { instance_id: live, instance_source: "pinned" };
  return expected === live ? { instance_id: live, instance_source: "expected" } : undefined;
};
