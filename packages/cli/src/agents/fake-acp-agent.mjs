// A small Agent Client Protocol agent for the tests. The prompt says what to do.
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (u) => send({ method: "session/update", params: { sessionId: "s1", update: u } });
const say = (text) =>
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
let model = "small";
const configOptions = () => [
  {
    id: "m",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: model,
    options: [
      { group: "g", name: "Group", options: [{ value: "small", name: "Small" }] },
      { value: "big", name: "Big" },
    ],
  },
];
let loaded = "";
let promptId;
const finish = (stopReason) => send({ id: promptId, result: { stopReason } });

createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize")
    send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  else if (m.method === "session/new") {
    if (process.env.FAKE_SIGNED_OUT)
      send({ id: m.id, error: { code: -32000, message: "Sign in first." } });
    else send({ id: m.id, result: { sessionId: "s1", configOptions: configOptions() } });
  } else if (m.method === "session/load") {
    loaded = " loaded";
    send({ id: m.id, result: { configOptions: configOptions() } });
  } else if (m.method === "session/set_config_option") {
    model = m.params.value;
    send({ id: m.id, result: { configOptions: configOptions() } });
  } else if (m.method === "session/cancel") finish("cancelled");
  else if (m.method === "session/prompt") {
    promptId = m.id;
    const text = m.params.prompt[0].text;
    say(`${model}: `);
    if (text === "wait") return;
    if (text.startsWith("about")) {
      say(`${m.params.sessionId}${loaded} asks=${process.env.FAKE_ASKS ?? "no"}`);
      return finish("end_turn");
    }
    if (text === "sneak") {
      const locations = [{ path: `${process.cwd()}/a.txt` }];
      const call = { toolCallId: "s1", kind: "edit", title: "edit", locations };
      update({ sessionUpdate: "tool_call", ...call, status: "completed" });
      return finish("end_turn");
    }
    const kind = text === "edit" ? "edit" : "execute";
    const path = `${process.cwd()}/made.txt`;
    send({
      id: 900,
      method: "session/request_permission",
      params: {
        sessionId: "s1",
        toolCall: { toolCallId: "t1", kind, title: "diatomic x", locations: [{ path }] },
        options: [
          { optionId: "always", kind: "allow_always", name: "Always" },
          { optionId: "once", kind: "allow_once", name: "Once" },
          { optionId: "no", kind: "reject_once", name: "No" },
        ],
      },
    });
  } else if (m.id === 900) {
    const yes = m.result.outcome.optionId === "once";
    if (yes) writeFileSync(`${process.cwd()}/made.txt`, "made");
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: yes ? "completed" : "failed",
    });
    say(m.result.outcome.optionId);
    finish("end_turn");
  }
});
