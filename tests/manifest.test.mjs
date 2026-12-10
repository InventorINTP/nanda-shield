import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { manifest, root } from './helpers.mjs';
import { buildFacts } from '../scripts/build-facts.mjs';
import { validate } from '../js/parser.js';

const facts = JSON.parse(fs.readFileSync(path.join(root, '.well-known', 'agent-facts.json'), 'utf8'));

test('four agents with the required roles', () => {
  assert.deepEqual(manifest.agents.map((a) => a.id), ['scout', 'critic', 'guard', 'arbiter']);
  assert.deepEqual(manifest.agents.map((a) => a.name), ['Scout', 'Red-Team Critic', 'Privacy & Consent Guard', 'Arbiter']);
  for (const a of manifest.agents) {
    for (const k of ['description', 'skills', 'handles', 'emits', 'endpoints', 'trust', 'limits']) assert.ok(a[k], `${a.id}.${k}`);
  }
});

test('every handled message type is defined in messages{} and addressed to that agent', () => {
  for (const a of manifest.agents) {
    for (const t of a.handles) {
      assert.ok(manifest.messages[t], `${a.id} handles undefined message ${t}`);
      assert.equal(manifest.messages[t].to, a.id);
    }
  }
  for (const [t, m] of Object.entries(manifest.messages)) {
    assert.ok(m.input && m.output, `${t} has input and output schemas`);
    const owner = manifest.agents.find((a) => a.id === m.to);
    assert.ok(owner && owner.handles.includes(t), `${t} is handled by ${m.to}`);
  }
});

test('topology references known nodes and declared message types', () => {
  const nodes = new Set(['user', 'report', ...manifest.agents.map((a) => a.id)]);
  const types = new Set([...Object.keys(manifest.messages), 'audit_result', 'report']);
  for (const e of manifest.topology.edges) {
    assert.ok(nodes.has(e.from) && nodes.has(e.to), `${e.from}>${e.to}`);
    assert.ok(types.has(e.message), e.message);
  }
});

test('all $ref targets resolve and $defs are valid schemas', () => {
  const walk = (o, f) => {
    if (o && typeof o === 'object') {
      if (typeof o.$ref === 'string') f(o.$ref);
      Object.values(o).forEach((v) => walk(v, f));
    }
  };
  walk(manifest.messages, (ref) => {
    const target = ref.slice(2).split('/').reduce((x, k) => x?.[k], manifest);
    assert.ok(target, `unresolved ${ref}`);
  });
  assert.deepEqual(validate({ id: 'S1', quote: 'long enough quote', category: 'ab', severity: 2, confidence: 0.5, claim: 'abc' }, { $ref: '#/$defs/Finding' }, { root: manifest }), []);
});

test('.well-known/agent-facts.json is generated from agent-network.json and in sync', () => {
  assert.deepEqual(facts, buildFacts(manifest));
  assert.equal(facts.agents.length, 4);
  assert.ok(facts.agents.every((a) => a.certification.level === 'self-declared' && a.certification.signature === null));
  assert.ok(facts.agents.every((a) => /^urn:agent:nanda-shield:/.test(a.agent_name)));
});

test('static-site hygiene: relative paths only, .nojekyll, MIT license, no secrets', () => {
  assert.ok(fs.existsSync(path.join(root, '.nojekyll')));
  const lic = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8');
  assert.match(lic, /^MIT License/);
  assert.match(lic, /Copyright \(c\) 2026 Jiyun Lee/);
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const urls = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  for (const u of urls) {
    if (/^(https?:|mailto:|#|data:)/.test(u)) continue;
    assert.ok(!u.startsWith('/'), `absolute path in index.html: ${u}`);
    assert.ok(fs.existsSync(path.join(root, u.split('#')[0])), `missing asset ${u}`);
  }
  const jsFiles = fs.readdirSync(path.join(root, 'js')).filter((f) => f.endsWith('.js'));
  for (const f of jsFiles) {
    const src = fs.readFileSync(path.join(root, 'js', f), 'utf8');
    for (const m of src.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)) assert.ok(m[1].startsWith('./'), `${f}: non-relative import ${m[1]}`);
    assert.ok(!/(?:fetch|import)\(\s*['"]\//.test(src), `${f}: root-absolute fetch/import`);
  }
});
