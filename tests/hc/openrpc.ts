import { readFileSync } from "node:fs";
import { z } from "zod";

export type JsonSchema = {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  enum?: unknown[];
  additionalProperties?: boolean | JsonSchema;
};

type OpenRpcMethod = {
  name: string;
  params: Array<{ name: string; required?: boolean; schema: JsonSchema }>;
  result: { schema: JsonSchema };
};

type OpenRpcDocument = { methods: OpenRpcMethod[]; components: { schemas: Record<string, JsonSchema> } };

export const openRpcPath = new URL("../fixtures/hc/hc.openrpc.json", import.meta.url);

export const loadOpenRpc = (): OpenRpcDocument => JSON.parse(readFileSync(openRpcPath, "utf8")) as OpenRpcDocument;

const document = loadOpenRpc();

export const findMethod = (name: string): OpenRpcMethod | undefined => document.methods.find((method) => method.name === name);

export function resolve(schema: JsonSchema): JsonSchema {
  if (schema.$ref === undefined) return schema;
  if (!schema.$ref.startsWith("#/components/schemas/")) return {};
  const name = schema.$ref.replace("#/components/schemas/", "");
  const target = document.components.schemas[name];
  if (target === undefined) throw new Error(`Unknown OpenRPC reference ${schema.$ref}`);
  return resolve(target);
}

const typesOf = (schema: JsonSchema): Set<string> => {
  const resolved = resolve(schema);
  const variants = resolved.anyOf ?? resolved.oneOf;
  if (variants !== undefined) return new Set(variants.flatMap((variant) => [...typesOf(variant)]));
  if (resolved.enum !== undefined && resolved.type === undefined) {
    return new Set(resolved.enum.map((value) => (value === null ? "null" : typeof value)));
  }
  const declared = resolved.type === undefined ? [] : Array.isArray(resolved.type) ? resolved.type : [resolved.type];
  return new Set(declared.map((type) => (type === "number" ? "number" : type)));
};

const compatible = (ours: Set<string>, theirs: Set<string>): boolean => {
  if (theirs.size === 0 || ours.size === 0) return true;
  const widened = new Set(theirs);
  if (widened.has("integer")) widened.add("number");
  return [...ours].every((type) => widened.has(type) || (type === "integer" && widened.has("number")));
};

export function compareSchemas(ours: JsonSchema, theirs: JsonSchema, path: string, requireRequired: boolean): string[] {
  const problems: string[] = [];
  const mine = resolve(ours);
  const other = resolve(theirs);
  if (!compatible(typesOf(mine), typesOf(other))) {
    problems.push(`${path}: type ${[...typesOf(mine)].join("|")} does not fit ${[...typesOf(other)].join("|")}`);
    return problems;
  }
  const otherVariants = other.anyOf ?? other.oneOf;
  const target = otherVariants?.map(resolve).find((variant) => variant.properties !== undefined) ?? other;
  const mineVariants = mine.anyOf ?? mine.oneOf;
  const source = mineVariants?.map(resolve).find((variant) => variant.properties !== undefined) ?? mine;
  for (const [name, property] of Object.entries(source.properties ?? {})) {
    const counterpart = target.properties?.[name];
    if (counterpart === undefined) {
      problems.push(`${path}.${name}: not in the OpenRPC schema`);
      continue;
    }
    if (requireRequired && target.required?.includes(name) && !source.required?.includes(name)) {
      problems.push(`${path}.${name}: required in OpenRPC but optional here`);
    }
    problems.push(...compareSchemas(property, counterpart, `${path}.${name}`, requireRequired));
  }
  if (source.items !== undefined && target.items !== undefined) {
    problems.push(...compareSchemas(source.items, target.items, `${path}[]`, requireRequired));
  }
  return problems;
}

const MAX_INLINE_DEPTH = 3;

function inlineLocalReferences(node: unknown, root: JsonSchema & { $defs?: Record<string, JsonSchema> }, depth: number): unknown {
  if (Array.isArray(node)) return node.map((entry) => inlineLocalReferences(entry, root, depth));
  if (typeof node !== "object" || node === null) return node;
  const record = node as Record<string, unknown>;
  if (typeof record.$ref === "string" && !record.$ref.startsWith("#/components/")) {
    if (depth >= MAX_INLINE_DEPTH) return {};
    const target = record.$ref === "#" ? root : root.$defs?.[record.$ref.replace("#/$defs/", "")];
    return inlineLocalReferences(target ?? {}, root, depth + 1);
  }
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key]) => key !== "$defs")
      .map(([key, value]) => [key, inlineLocalReferences(value, root, depth)]),
  );
}

export const toJsonSchema = (schema: z.ZodType, io: "input" | "output"): JsonSchema => {
  const generated = z.toJSONSchema(schema, { io, unrepresentable: "any", reused: "inline", cycles: "ref" }) as JsonSchema;
  return inlineLocalReferences(generated, generated, 0) as JsonSchema;
};

export function methodParamsSchema(name: string): JsonSchema {
  const method = findMethod(name);
  if (method === undefined) throw new Error(`Method ${name} is not in the pinned OpenRPC file`);
  return {
    type: "object",
    properties: Object.fromEntries(method.params.map((param) => [param.name, param.schema])),
    required: method.params.filter((param) => param.required).map((param) => param.name),
  };
}

export function methodResultSchema(name: string): JsonSchema {
  const method = findMethod(name);
  if (method === undefined) throw new Error(`Method ${name} is not in the pinned OpenRPC file`);
  return method.result.schema;
}

export function validateAgainst(schema: JsonSchema, value: unknown, path = "$"): string[] {
  const resolved = resolve(schema);
  const variants = resolved.anyOf ?? resolved.oneOf;
  if (variants !== undefined) {
    const attempts = variants.map((variant) => validateAgainst(variant, value, path));
    return attempts.some((problems) => problems.length === 0) ? [] : attempts.flat();
  }
  if (resolved.enum !== undefined) {
    return resolved.enum.includes(value) ? [] : [`${path}: ${JSON.stringify(value)} is not an allowed value`];
  }
  const declared = resolved.type === undefined ? [] : Array.isArray(resolved.type) ? resolved.type : [resolved.type];
  if (declared.length > 0 && !declared.some((type) => matchesType(type, value))) {
    return [`${path}: expected ${declared.join("|")}`];
  }
  const problems: string[] = [];
  if (resolved.properties !== undefined && typeof value === "object" && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const name of resolved.required ?? []) {
      if (!(name in record)) problems.push(`${path}.${name}: missing`);
    }
    for (const [name, property] of Object.entries(resolved.properties)) {
      if (name in record) problems.push(...validateAgainst(property, record[name], `${path}.${name}`));
    }
  }
  if (typeof resolved.additionalProperties === "object" && typeof value === "object" && value !== null) {
    for (const [name, entry] of Object.entries(value)) {
      if (resolved.properties?.[name] === undefined) {
        problems.push(...validateAgainst(resolved.additionalProperties, entry, `${path}.${name}`));
      }
    }
  }
  if (resolved.items !== undefined && Array.isArray(value)) {
    value.forEach((entry, index) => problems.push(...validateAgainst(resolved.items as JsonSchema, entry, `${path}[${index}]`)));
  }
  return problems;
}

const matchesType = (type: string, value: unknown): boolean => {
  switch (type) {
    case "null":
      return value === null;
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return Number.isInteger(value);
    case "number":
      return typeof value === "number";
    case "array":
      return Array.isArray(value);
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    default:
      return true;
  }
};
