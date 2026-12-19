// Runs every record of a split through engine.run() like the API does, three times per
// model, and saves the readiness answer, its probabilities and the margin of each call.
// verdict eval does not save probabilities, so this script records the margins.
// Usage: node eval/margins.mjs <dataset.jsonl> <output.json> <model>...
import { readFileSync, writeFileSync } from 'node:fs';
import { createDecisionEngine } from '@theoklitosbam7/verdict-kit';

const [dataset, output, ...models] = process.argv.slice(2);
const REPEATS = 3;
const engine = createDecisionEngine({ env: process.env });
const records = readFileSync(dataset, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));

const rows = [];
for (const model of models) {
  for (let run = 1; run <= REPEATS; run++) {
    for (const record of records) {
      const { result } = await engine.run({
        template: record.template,
        state: record.state,
        model,
      });
      const answer = result.answers['readiness'];
      const probabilities = answer.probabilities ?? null;
      const sorted = Object.values(probabilities ?? {}).sort((a, b) => b - a);
      rows.push({
        model,
        run,
        id: record.id,
        tags: record.tags,
        expected: record.expected.value,
        predicted: answer.choice,
        probabilities,
        margin: sorted.length < 2 ? null : sorted[0] - sorted[1],
      });
    }
    console.log(`${model} run ${run} done`);
  }
}
writeFileSync(output, JSON.stringify(rows, null, 2));
