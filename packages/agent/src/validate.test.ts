import { describe, expect, it } from "vitest";
import { validateArguments } from "./validate.js";

const schema = {
  type: "object" as const,
  properties: {
    path: { type: "string" as const },
    limit: { type: "integer" as const },
    mode: { type: "string" as const, enum: ["a", "b"] },
    tags: { type: "array" as const, items: { type: "string" as const } },
  },
  required: ["path"],
  additionalProperties: false,
};

describe("validateArguments", () => {
  it("accepts valid arguments", () => {
    const args = { path: "x", limit: 3, mode: "a", tags: ["t"] };
    expect(validateArguments(schema, args, "t")).toBe(args);
  });

  it("lists every problem", () => {
    expect(() =>
      validateArguments(schema, { limit: 1.5, mode: "c", tags: [1], extra: true }, "read"),
    ).toThrow(
      /Invalid arguments for read: path is required; limit must be an integer; mode must be one of "a", "b"; tags\[0\] must be a string; extra is not a known property/,
    );
  });

  it("rejects non-objects", () => {
    expect(() => validateArguments(schema, "nope", "t")).toThrow(/arguments must be an object/);
  });
});

describe("additionalProperties schema", () => {
  it("checks extra keys against it", () => {
    const schema = {
      type: "object" as const,
      additionalProperties: { type: "array" as const, items: { type: "string" as const } },
    };
    expect(() => validateArguments(schema, { a: ["x"] }, "t")).not.toThrow();
    expect(() => validateArguments(schema, { a: [1] }, "t")).toThrow(/a\[0\] must be a string/);
  });
});
