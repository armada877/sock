import { hcMethods, type HcMethodName } from "../../src/adapters/hc/schemas.ts";
import { compareSchemas, loadOpenRpc, methodParamsSchema, methodResultSchema, type JsonSchema } from "../hc/openrpc.ts";

const MAX_DEPTH = 4;
const COMPONENT_PREFIX = "#/components/schemas/";

type LiveMethod = {
  name: string;
  params?: Array<{ name: string; required?: boolean; schema: JsonSchema }>;
  result?: { schema: JsonSchema };
};

export type LiveDocument = { methods?: LiveMethod[]; components?: { schemas?: Record<string, JsonSchema> } };

export function inlineComponents(node: unknown, components: Record<string, JsonSchema>, depth = 0): unknown {
  if (Array.isArray(node)) return node.map((entry) => inlineComponents(entry, components, depth));
  if (typeof node !== "object" || node === null) return node;
  const record = node as Record<string, unknown>;
  if (typeof record.$ref === "string") {
    const target = record.$ref.startsWith(COMPONENT_PREFIX) ? components[record.$ref.slice(COMPONENT_PREFIX.length)] : undefined;
    if (target === undefined || depth >= MAX_DEPTH) return {};
    return inlineComponents(target, components, depth + 1);
  }
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, inlineComponents(value, components, depth)]));
}

export type MethodDifference = { present: boolean; liveToPinned: string[]; pinnedToLive: string[] };

function liveSchemas(method: LiveMethod, components: Record<string, JsonSchema>) {
  const params = method.params ?? [];
  const paramsSchema = inlineComponents(
    {
      type: "object",
      properties: Object.fromEntries(params.map((param) => [param.name, param.schema])),
      required: params.filter((param) => param.required).map((param) => param.name),
    },
    components,
  ) as JsonSchema;
  const resultSchema = inlineComponents(method.result?.schema ?? {}, components) as JsonSchema;
  return { paramsSchema, resultSchema };
}

export function compareWithPinned(document: LiveDocument, names: readonly string[] = Object.keys(hcMethods)): Record<string, MethodDifference> {
  const components = document.components?.schemas ?? {};
  const pinnedComponents = loadOpenRpc().components.schemas;
  const differences: Record<string, MethodDifference> = {};
  for (const name of names as HcMethodName[]) {
    const method = document.methods?.find((candidate) => candidate.name === name);
    if (method === undefined) {
      differences[name] = { present: false, liveToPinned: [], pinnedToLive: [] };
      continue;
    }
    const live = liveSchemas(method, components);
    const pinnedParams = inlineComponents(methodParamsSchema(name), pinnedComponents) as JsonSchema;
    const pinnedResult = inlineComponents(methodResultSchema(name), pinnedComponents) as JsonSchema;
    differences[name] = {
      present: true,
      liveToPinned: [
        ...compareSchemas(live.paramsSchema, pinnedParams, `${name}.params`, true),
        ...compareSchemas(live.resultSchema, pinnedResult, `${name}.result`, true),
      ],
      pinnedToLive: [
        ...compareSchemas(pinnedParams, live.paramsSchema, `${name}.params`, true),
        ...compareSchemas(pinnedResult, live.resultSchema, `${name}.result`, true),
      ],
    };
  }
  return differences;
}
