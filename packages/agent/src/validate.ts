import type { JsonSchema } from "./types.js";

/**
 * Check tool arguments against a tool's schema and return them, or throw an error whose message
 * the model can act on. Covers the JSON Schema subset in {@link JsonSchema}.
 */
export function validateArguments(
  schema: JsonSchema,
  value: unknown,
  toolName: string,
): Record<string, unknown> {
  const problems: string[] = [];
  check(schema, value, "", problems);
  if (problems.length > 0) {
    throw new Error(`Invalid arguments for ${toolName}: ${problems.join("; ")}`);
  }
  return value as Record<string, unknown>;
}

function check(schema: JsonSchema, value: unknown, path: string, problems: string[]): void {
  const where = path || "arguments";
  if (schema.enum && !schema.enum.includes(value as string | number)) {
    problems.push(
      `${where} must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}`,
    );
    return;
  }
  switch (schema.type) {
    case undefined:
      return;
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        problems.push(`${where} must be an object`);
        return;
      }
      const record = value as Record<string, unknown>;
      for (const key of schema.required ?? []) {
        if (record[key] === undefined) problems.push(`${join(path, key)} is required`);
      }
      for (const [key, child] of Object.entries(record)) {
        const childSchema = schema.properties?.[key];
        if (childSchema) {
          if (child !== undefined) check(childSchema, child, join(path, key), problems);
        } else if (schema.additionalProperties === false) {
          problems.push(`${join(path, key)} is not a known property`);
        } else if (typeof schema.additionalProperties === "object" && child !== undefined) {
          check(schema.additionalProperties, child, join(path, key), problems);
        }
      }
      return;
    }
    case "array":
      if (!Array.isArray(value)) {
        problems.push(`${where} must be an array`);
        return;
      }
      if (schema.items) {
        const items = schema.items;
        value.forEach((item, i) => {
          check(items, item, `${where}[${i}]`, problems);
        });
      }
      return;
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) {
        problems.push(`${where} must be an integer`);
      }
      return;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        problems.push(`${where} must be a number`);
      }
      return;
    case "string":
    case "boolean":
      if (typeof value !== schema.type) problems.push(`${where} must be a ${schema.type}`);
      return;
  }
}

function join(path: string, key: string): string {
  return path ? `${path}.${key}` : key;
}
