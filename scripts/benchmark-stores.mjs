// Local diagnostic only. No network, credentials or external effects.
import { createInMemoryIdempotencyStore, createInMemoryNonceLedger } from "../dist/server.js";
for (const size of [100, 1000, 10000]) {
  const store = createInMemoryIdempotencyStore();
  const ledger = createInMemoryNonceLedger();
  const until = Date.now() + 600000;
  let effects = 0;
  const run = async () => ++effects;
  for (let i = 0; i < size; i++) {
    await store.execute(String(i), "digest", run);
    await ledger.consume(String(i), until);
  }
  for (const [name, lookup] of [
    ["nonce", () => ledger.consume("0", until)],
    ["replay", () => store.execute("0", "digest", run)],
  ]) {
    const samples = [];
    for (let i = 0; i < 21; i++) {
      const start = performance.now();
      await Promise.all(Array.from({ length: 100 }, lookup));
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    console.log(size, name, "median ms per 100 concurrent lookups", samples[10].toFixed(3));
  }
  if (effects !== size) throw Error("duplicate effect");
}
