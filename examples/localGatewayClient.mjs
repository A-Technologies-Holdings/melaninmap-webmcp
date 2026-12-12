import { defineConsequentialTool, registerAgentToolsAsync } from "./index.js";
import { domConsentSurface } from "./domConsentSurface.js";

async function post(path, body, signal) {
  const response = await fetch(path, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), signal,
  });
  if (!response.ok) throw Error("refused");
  return response.json();
}

const name = "hold_tickets";
const tool = defineConsequentialTool({
  name, description: "Simulate holding two walking tour tickets locally.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  resultFormat: "json",
  parseArgs: raw => Object.keys(raw).length ? null :
    { recommendationId: "demo", eventId: "walking-tour", quantity: 2 },
  describeConsent: args => ({
    title: "Hold " + args.quantity + " walking tour tickets?",
    detail: "Only the local demo changes. No charge or real booking.",
    confirmLabel: "Simulate hold",
  }),
  consent: domConsentSurface,
  exchangeConsent: async ({ toolName, args, signal }) =>
    (await post("/consent", { toolName, args }, signal)).proof,
  execute: (args, { proof }, { signal }) => post("/hold", {
    toolName: name, args, proof, idempotencyKey: crypto.randomUUID(),
  }, signal),
  mapError: () => ({ ok: false, code: "outcome_unknown", message: "Check the outcome before trying again." }),
});

const button = document.querySelector("button");
const status = document.querySelector('[role="status"]');
button.addEventListener("click", async () => {
  button.disabled = true;
  const result = await tool.execute({});
  status.textContent = result.ok ? "Simulated hold #" + result.value.number : result.message;
  button.disabled = false;
});
button.disabled = false;
status.textContent = "Ready";
void registerAgentToolsAsync([tool]);
