import { spacingScale, typeScale } from "@diatomic-app/design/core";
import type { AgentTool } from "../types.js";
import { text } from "./text.js";

/** Diatomic's first design tool: the rule engine's spacing and type scales. */
export function createDesignScaleTool(): AgentTool<{
  spacingBase: number;
  typeBase: number;
  typeRatio: number;
}> {
  return {
    name: "design_scale",
    label: "Design scale",
    description:
      "Generate spacing and type scales from Diatomic's rule engine. Use these values instead of inventing pixel sizes when you write UI code.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
      idempotentHint: true,
    },
    parameters: {
      type: "object",
      properties: {
        spacingBase: { type: "number", description: "Base spacing unit in px, e.g. 4" },
        typeBase: { type: "number", description: "Body text size in px, e.g. 16" },
        typeRatio: { type: "number", description: "Modular scale ratio above 1, e.g. 1.25" },
      },
      required: ["spacingBase", "typeBase", "typeRatio"],
      additionalProperties: false,
    },
    async execute(_id, { spacingBase, typeBase, typeRatio }) {
      const result = {
        spacing: spacingScale(spacingBase),
        type: typeScale(typeBase, typeRatio),
      };
      return { ...text(JSON.stringify(result, null, 2)), details: result };
    },
  };
}
