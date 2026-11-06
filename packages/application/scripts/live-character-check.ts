// Live check: Moulder and Scullery each interpret one recorded observation
// through the real Bedrock adapter and the domain validator.
// Usage: AWS_REGION=us-east-1 BEDROCK_MODEL_ID=global.moonshotai.kimi-k3 \
//   npx tsx packages/application/scripts/live-character-check.ts
import { randomUUID } from "node:crypto";

import {
  createCharacterTurnInput,
  createFactualObservation,
  createSeededMates,
  environmentId,
  observationId,
  organizationId,
  providerId,
} from "@dead-reckoning/domain";

import {
  createBedrockCharacterModelFromEnvironment,
  interpretSeededMatesSeparately,
} from "../src/index.js";

const organization = organizationId(randomUUID());
const [moulder, scullery] = createSeededMates(organization);
const observation = createFactualObservation({
  schemaVersion: 1,
  id: observationId(randomUUID()),
  organizationId: organization,
  environmentId: environmentId(randomUUID()),
  provider: { id: providerId(randomUUID()), kind: "installed_device", displayAlias: "Deck camera" },
  sourceIdentity: "tapo.c520ws.motion",
  sourceTime: { status: "available", sourceTime: "2026-10-31T22:14:05.000Z" },
  receivedAt: "2026-10-31T22:14:07.000Z",
  observationType: "motion_detected",
  summary: "Motion on the deck at night. The still shows a large four-legged animal with antlers beside the sunroom window.",
  facts: [
    { name: "detectedClass", value: "deer" },
    { name: "detectorConfidence", value: 0.81 },
    { name: "localTime", value: "07:14 JST" },
  ],
});

const model = createBedrockCharacterModelFromEnvironment();
const started = Date.now();
const result = await interpretSeededMatesSeparately(model, {
  moulder: createCharacterTurnInput(moulder, [observation]),
  scullery: createCharacterTurnInput(scullery, [observation]),
});
console.log(`Both Mates answered and passed validation in ${((Date.now() - started) / 1000).toFixed(1)}s\n`);
for (const [name, interpretation] of Object.entries(result)) {
  console.log(`== ${name}`);
  for (const claim of interpretation.content) console.log(`  [${claim.label}] ${claim.text}`);
  console.log();
}
