#!/usr/bin/env node
/**
 * Generates .well-known/agent-facts.json from agent-network.json (single source of truth).
 * Usage: node scripts/build-facts.mjs [--check]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function buildFacts(manifest) {
  return {
    schema: 'nanda-shield/agent-facts-collection@1',
    generated_from: './agent-network.json',
    conformance: manifest.spec.conformance,
    note: 'Self-declared facts. Nothing here is signed or registered with a NANDA index; verification fields are intentionally null.',
    network: {
      id: manifest.network.id,
      name: manifest.network.name,
      description: manifest.network.description,
      license: manifest.network.license,
      manifest: manifest.network.discovery.manifest,
      trust_policy: manifest.trust_policy,
      execution_modes: manifest.network.execution_modes,
      topology: manifest.topology,
    },
    agents: manifest.agents.map((a) => ({
      id: `nanda-shield:${a.id}`,
      agent_name: `urn:agent:nanda-shield:${a.id}`,
      label: a.name,
      role: a.role,
      description: a.description,
      version: a.version,
      provider: { name: 'NANDA-Shield open-source project', url: './' },
      jurisdiction: null,
      endpoints: { static: [`inproc://AgentRuntime#${a.id}`], module: a.endpoints.module, adaptive_resolver: null },
      capabilities: {
        modalities: ['text'],
        streaming: false,
        authentication: { methods: ['none'] },
        skills: a.skills.map((s) => ({ id: s.id, description: s.description, inputModes: ['application/json'], outputModes: ['application/json'] })),
      },
      messages: { handles: a.handles, emits: a.emits, schemas: './agent-network.json#/messages' },
      trust_policy: a.trust,
      limits: a.limits,
      certification: { level: 'self-declared', issuer: null, signature: null, note: 'Unsigned; no cryptographic attestation or NANDA registry verification performed.' },
      evaluations: { performance_score: null, tests: { unit: 'npm test', e2e: 'npm run e2e' } },
      telemetry: { enabled: false },
    })),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'agent-network.json'), 'utf8'));
  const out = JSON.stringify(buildFacts(manifest), null, 2) + '\n';
  const target = path.join(root, '.well-known', 'agent-facts.json');
  if (process.argv.includes('--check')) {
    const cur = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
    if (cur !== out) {
      console.error('agent-facts.json is out of date. Run: npm run build:facts');
      process.exit(1);
    }
    console.log('agent-facts.json is up to date');
  } else {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, out);
    console.log('wrote', path.relative(root, target));
  }
}
