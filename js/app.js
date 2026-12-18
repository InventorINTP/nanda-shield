/**
 * app.js — UI controller. Wires the AgentRuntime events to the topology, timeline and report.
 */
import { createNetwork } from './agents.js';
import { createHeuristicEngine } from './engine-heuristic.js';
import { createLlmEngine } from './engine-llm.js';
import { createLlmClient, PROVIDERS } from './llm.js';
import { runAnalysis } from './pipeline.js';
import { SCENARIOS } from './scenarios.js';
import { createTopology } from './topology.js';
import { h, timelineItem, renderVerdict, renderDelta, renderMetrics, renderFindings, renderLedger, renderConsent, renderDocument, agentName } from './render.js';

const $ = (id) => document.getElementById(id);
const LIVE_MAX_CHARS = 20000;
const STORE = 'nanda-shield:v1';

const store = {
  get() {
    try {
      return JSON.parse(localStorage.getItem(STORE) || '{}');
    } catch {
      return {};
    }
  },
  set(v) {
    try {
      localStorage.setItem(STORE, JSON.stringify(v));
    } catch {
      /* storage unavailable — ignore */
    }
  },
  clear() {
    try {
      localStorage.removeItem(STORE);
    } catch {
      /* ignore */
    }
  },
};

const state = { manifest: null, last: null, ctrl: null, topo: null, running: false, tab: 'network', cache: {}, scenario: SCENARIOS[0].id };

/* ------------------------------------------------------------------ theme */
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
}
function initTheme() {
  const saved = store.get().theme;
  if (saved) applyTheme(saved);
  $('btn-theme').addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme;
    const dark = cur === 'dark' || (cur === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    const next = dark ? 'light' : 'dark';
    applyTheme(next);
    store.set({ ...store.get(), theme: next });
  });
}

/* --------------------------------------------------------------- helpers */
const setStatus = (t) => ($('status').textContent = t);
function showAlert(msg) {
  const a = $('alert');
  a.hidden = !msg;
  a.textContent = msg || '';
}
function setRunning(on) {
  state.running = on;
  document.body.dataset.run = on ? 'running' : document.body.dataset.run === 'running' ? 'idle' : document.body.dataset.run;
  $('btn-run').disabled = on;
  $('btn-run-hero').disabled = on;
  $('btn-stop').disabled = !on;
}
const mode = () => document.querySelector('input[name="mode"]:checked').value;

function updateCount() {
  $('doc-count').textContent = `${$('doc').value.length.toLocaleString()} characters`;
}

/* --------------------------------------------------------------- scenarios */
function initScenarios() {
  const wrap = $('scenarios');
  for (const s of SCENARIOS) {
    wrap.append(
      h('button', { type: 'button', class: 'scn', 'aria-pressed': String(s.id === state.scenario), dataset: { id: s.id }, onclick: () => selectScenario(s.id) }, h('span', { class: 'ic', 'aria-hidden': 'true', text: s.icon }), h('span', { class: 'tx' }, h('b', { text: s.title }), h('small', { text: s.subtitle }))),
    );
  }
  selectScenario(state.scenario);
}
function selectScenario(id) {
  state.scenario = id;
  const s = SCENARIOS.find((x) => x.id === id);
  $('doc').value = s.text;
  updateCount();
  for (const b of $('scenarios').children) b.setAttribute('aria-pressed', String(b.dataset.id === id));
}

/* ------------------------------------------------------------- live config */
function initByok() {
  const saved = store.get().byok || {};
  if (saved.provider && PROVIDERS[saved.provider]) $('provider').value = saved.provider;
  const syncModel = () => {
    const p = PROVIDERS[$('provider').value];
    $('model').placeholder = p.defaultModel;
    $('apikey').placeholder = p.keyHint;
  };
  $('provider').addEventListener('change', () => {
    syncModel();
    $('model').value = '';
  });
  syncModel();
  if (saved.model) $('model').value = saved.model;
  if (saved.key) {
    $('apikey').value = saved.key;
    $('remember').checked = true;
  }
  for (const r of document.querySelectorAll('input[name="mode"]')) {
    r.addEventListener('change', () => {
      $('byok').hidden = mode() !== 'live';
    });
  }
  $('remember').addEventListener('change', () => {
    if (!$('remember').checked) store.set({ ...store.get(), byok: undefined });
  });
}
function persistByok() {
  const cur = store.get();
  if ($('remember').checked) store.set({ ...cur, byok: { provider: $('provider').value, model: $('model').value.trim(), key: $('apikey').value.trim() } });
  else store.set({ ...cur, byok: undefined });
}

/* ---------------------------------------------------------------- run */
function wireRuntime(runtime, speedMs) {
  const topo = state.topo;
  const packetMs = speedMs === 0 ? 0 : Math.round(speedMs * 0.75);
  let n = 0;
  const timeline = $('timeline');
  timeline.replaceChildren();

  runtime.on('agent:state', ({ id, state: st }) => topo.setState(id, st));
  runtime.on('message', (msg) => {
    const kind = msg.handoff ? 'hand' : 'req';
    topo.sendPacket(msg.from, msg.to, { kind: msg.oneWay ? 'sig' : kind, duration: packetMs });
    setStatus(`${agentName(msg.from)} → ${agentName(msg.to)}: ${msg.type}`);
  });
  runtime.on('reply', ({ msg }) => topo.sendPacket(msg.to, msg.from, { kind: 'rep', duration: packetMs }));
  runtime.on('trace', (entry) => {
    const li = timelineItem(entry);
    if (!li) return;
    n++;
    timeline.append(li);
    $('tl-count').textContent = `${n} msgs`;
    li.scrollIntoView?.({ block: 'nearest' });
  });
}

function buildEngine(speedMs) {
  if (mode() === 'demo') return createHeuristicEngine({ paceMs: speedMs });
  const apiKey = $('apikey').value.trim();
  if (!apiKey) throw new Error('Live mode needs an API key. Paste one, or switch to Instant Demo.');
  const llm = createLlmClient({ provider: $('provider').value, apiKey, model: $('model').value.trim() || undefined });
  return createLlmEngine({ llm });
}

async function run() {
  if (state.running) return;
  showAlert('');
  const text = $('doc').value.trim();
  if (!text) return showAlert('Paste a document or pick a sample scenario first.');
  if (mode() === 'live' && text.length > LIVE_MAX_CHARS) return showAlert(`Live mode is limited to ${LIVE_MAX_CHARS.toLocaleString()} characters to keep model costs predictable.`);
  const speedMs = Number($('speed').value);
  let engine;
  try {
    engine = buildEngine(speedMs);
  } catch (e) {
    return showAlert(e.message);
  }
  if (mode() === 'live') persistByok();

  $('results').hidden = true;
  state.topo.reset();
  state.last = null;
  const runtime = createNetwork({ manifest: state.manifest, engine });
  wireRuntime(runtime, speedMs);
  state.runtime = runtime;
  state.ctrl = new AbortController();
  document.body.dataset.run = 'running';
  setRunning(true);
  setStatus('Running…');
  try {
    const res = await runAnalysis(runtime, { text, signal: state.ctrl.signal });
    state.last = { ...res, engine: engine.name, text };
    renderAll(state.last);
    document.body.dataset.run = 'done';
    setStatus(`Done — ${res.report.verdict}, risk ${res.report.risk}/100.`);
  } catch (err) {
    document.body.dataset.run = 'error';
    const aborted = err?.code === 'ABORTED';
    const hint = err?.code === 'AUTH' ? ' Check the key and provider.' : err?.code === 'NETWORK' ? ' Your browser could not reach the provider (offline, CORS or a content blocker).' : '';
    showAlert(aborted ? 'Run stopped.' : `The network could not finish: ${err?.message || err}${hint}`);
    setStatus(aborted ? 'Stopped.' : 'Failed.');
  } finally {
    setRunning(false);
    if (document.body.dataset.run === 'running') document.body.dataset.run = 'idle';
  }
}

function renderAll({ report, sanitized_text, consent_checks, engine, redaction_stats }) {
  $('results').hidden = false;
  renderVerdict($('verdict'), report, { engine });
  renderDelta($('delta'), report);
  renderMetrics($('metrics'), report);
  renderFindings(report);
  renderLedger(report);
  renderConsent($('consent'), consent_checks, report.consent_score);
  renderDocument($('docview'), sanitized_text, report.findings);
  $('disclaimer').textContent = `${report.disclaimer}${redaction_stats?.tokens_redacted ? ` ${redaction_stats.tokens_redacted} PII token(s) were redacted locally before analysis.` : ''}`;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  $('res-h').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}

function reset() {
  state.ctrl?.abort();
  state.topo.reset();
  state.last = null;
  $('results').hidden = true;
  $('timeline').replaceChildren(h('li', { class: 'empty', text: 'Agent messages appear here as they are exchanged — structured JSON, rebuttals, rulings.' }));
  $('tl-count').textContent = '0 msgs';
  showAlert('');
  setStatus('Ready. Pick a scenario and press run.');
  document.body.dataset.run = 'idle';
}

/* ------------------------------------------------------------- inspector */
async function loadText(path) {
  if (!state.cache[path]) {
    const r = await fetch(path);
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    state.cache[path] = await r.text();
  }
  return state.cache[path];
}
async function inspectorContent(tab) {
  switch (tab) {
    case 'network':
      return { name: 'agent-network.json', text: await loadText('agent-network.json'), meta: 'Executable manifest — every message is validated against these schemas at runtime.' };
    case 'facts':
      return { name: 'agent-facts.json', text: await loadText('.well-known/agent-facts.json'), meta: 'Self-declared AgentFacts-style cards, generated from the manifest (unsigned).' };
    case 'trace':
      return { name: 'run-trace.json', text: state.last ? JSON.stringify(state.last.trace, null, 2) : '// Run the network to record a trace.', meta: state.last ? `${state.last.trace.entries.length} trace entries · raw document redacted` : '' };
    default:
      return { name: 'report.json', text: state.last ? JSON.stringify(state.last.report, null, 2) : '// Run the network to produce a report.', meta: state.last ? 'Final report as emitted by the Arbiter' : '' };
  }
}
async function showTab(tab) {
  state.tab = tab;
  for (const b of document.querySelectorAll('#inspector [role="tab"]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  try {
    const c = await inspectorContent(tab);
    state.current = c;
    $('insp-body').textContent = c.text;
    $('insp-meta').textContent = c.meta || '';
  } catch (e) {
    $('insp-body').textContent = `// ${e.message}`;
  }
}
function initInspector() {
  const dlg = $('inspector');
  $('btn-inspector').addEventListener('click', async () => {
    await showTab(state.tab);
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  });
  for (const b of dlg.querySelectorAll('[role="tab"]')) b.addEventListener('click', () => showTab(b.dataset.tab));
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  $('insp-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(state.current?.text || '');
      $('insp-copy').textContent = 'Copied ✓';
    } catch {
      $('insp-copy').textContent = 'Copy failed';
    }
    setTimeout(() => ($('insp-copy').textContent = 'Copy'), 1500);
  });
  $('insp-dl').addEventListener('click', () => {
    const c = state.current;
    if (!c) return;
    const a = h('a', { href: URL.createObjectURL(new Blob([c.text], { type: 'application/json' })), download: c.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
}

/* --------------------------------------------------- assistant page API */
// Used by site-actions.js (the agent assistants' website_* tools). The page's own
// buttons and the assistant call the same functions below, so both follow one set of rules.
export const page = {
  /**
   * Read the page state the assistant can answer from. Plain JSON, copies only.
   */
  getState() {
    const doc = $('doc')?.value || '';
    const last = state.last?.report || null;
    return {
      scenarios: SCENARIOS.map((s) => ({ id: s.id, title: s.title, subtitle: s.subtitle, documentLength: (s.text || '').length })),
      loadedScenarioId: state.scenario || null,
      documentLength: doc.length,
      documentPreview: doc.slice(0, 1200),
      documentPreviewTruncated: doc.length > 1200,
      running: Boolean(state.running),
      lastReport: last
        ? {
            verdict: last.verdict,
            risk: last.risk,
            findings: Array.isArray(last.findings) ? last.findings.length : 0,
            engine: state.last.engine || null,
            summary: last.summary || null,
          }
        : null,
    };
  },

  /**
   * Load one of the built-in sample documents into the page's input box, exactly as
   * the visitor pressing its sample chip does. Returns a refusal for an unknown id or
   * while a run is in progress.
   */
  loadSampleScenario(id) {
    const s = SCENARIOS.find((x) => x.id === id);
    if (!s) {
      return { ok: false, reason: `Unknown scenario id. Use one of: ${SCENARIOS.map((x) => x.id).join(', ')}.`, field: 'scenario_id' };
    }
    if (state.running) {
      return { ok: false, reason: 'A screening run is in progress. Wait for it to finish before loading another sample.', field: 'scenario_id' };
    }
    selectScenario(id);
    return { ok: true, loadedScenarioId: id, title: s.title, documentLength: $('doc').value.length };
  },
};

/* ------------------------------------------------------------------ boot */
async function boot() {
  initTheme();
  initScenarios();
  initByok();
  initInspector();
  $('doc').addEventListener('input', updateCount);
  $('btn-run').addEventListener('click', run);
  $('btn-run-hero').addEventListener('click', () => {
    $('controls').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    run();
  });
  $('btn-stop').addEventListener('click', () => state.ctrl?.abort());
  $('btn-reset').addEventListener('click', reset);
  try {
    const r = await fetch('agent-network.json');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const raw = await r.text();
    state.manifest = JSON.parse(raw);
    state.cache['agent-network.json'] = raw;
    state.topo = createTopology($('topology'), { edges: state.manifest.topology.edges });
    for (const a of state.manifest.agents) state.topo.setState(a.id, 'idle');
    document.body.dataset.ready = '1';
  } catch (e) {
    showAlert(`Could not load agent-network.json (${e.message}). Serve this folder over HTTP (e.g. "npx serve" or "python3 -m http.server") — ES modules and fetch do not work from file://.`);
    $('btn-run').disabled = true;
    $('btn-run-hero').disabled = true;
  }
}
boot();
