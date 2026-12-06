import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { parseProviderModelRef } from "../../packages/model-catalog-core/src/model-catalog-refs.ts";
import { createPreparedDecisionProvider } from "../../extensions/typesafe/src/decisions.ts";

await import("../../extensions/typesafe/src/client.ts");

const upstream = "http://127.0.0.1:18541";
const selection = parseProviderModelRef("typesafe/nimble-v3-soly:q4-nx16");
assert(selection);
const model = selection.model;
const state = "The traffic light is green.";
const question = "Is the traffic light green?";
const evidence: Array<{ model: string; status: number }> = [];
const proxy = createServer(async (req, res) => {
  try {
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/systemone");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const parsed = JSON.parse(body);
    assert.equal(parsed.model, model);
    const target = await fetch(upstream + req.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    evidence.push({ model: parsed.model, status: target.status });
    res.writeHead(target.status, { "content-type": "application/json" });
    res.end(await target.text());
  } catch (error) {
    res.writeHead(500).end(String(error));
  }
});
proxy.listen(0, "127.0.0.1");
await once(proxy, "listening");
try {
  const direct = await fetch(upstream + "/v1/systemone", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model,
      state,
      questions: { q: { type: "noul", instructions: question } },
    }),
  });
  const directResult = await direct.json();
  console.log(JSON.stringify({ direct: { status: direct.status, result: directResult } }));
  assert.equal(direct.status, 200);
  assert.equal(directResult.model, model);

  const address = proxy.address();
  assert(address && typeof address !== "string");
  const baseUrl = "http://127.0.0.1:" + address.port + "/v1";
  const providerConfig = { baseUrl, apiKey: "synthetic", models: [] };
  const provider = createPreparedDecisionProvider(() => ({
    baseUrl,
    providerConfig,
    apiKey: "synthetic",
    timeoutMs: 180_000,
  }));
  const outcome = await provider.evaluate(
    { state: { type: "text", text: state }, questions: { q: { type: "boolean", instructions: question } } },
    {
      model: { provider: selection.provider, id: model, name: model, baseUrl },
      config: { models: { providers: { typesafe: providerConfig } } },
      auth: { mode: "api-key", apiKey: "synthetic" },
      signal: new AbortController().signal,
      deadlineMonotonicMs: performance.now() + 180_000,
      isAdmissible: () => true,
    },
  );
  console.log(JSON.stringify({ throughOpenClaw: { evidence, outcome } }));
  assert.deepEqual(evidence, [{ model, status: 200 }]);
  assert.equal(outcome.status, "ok");
  if (outcome.status === "ok") {
    assert.equal(outcome.result.model, model);
    assert.equal(outcome.result.answers.q?.type, "boolean");
  }
} finally {
  proxy.closeAllConnections();
  proxy.close();
}
