import test from 'node:test';
import assert from 'node:assert/strict';
import { getIncidentDataset } from '../src/datasets.mjs';
import { buildContextGraph } from '../src/contextGraph.mjs';
import { scoreBlastRadius } from '../src/blastRadius.mjs';
import {
  generateSafeRollbackPlan,
  formatRollbackRunbookMarkdown
} from '../src/rollbackPlanner.mjs';

test('rollbackPlanner: blocks automated rollback for INV-2194 destructive schema migration', () => {
  const bundle = getIncidentDataset('INV-2194');
  const graph = buildContextGraph(bundle);
  const blast = scoreBlastRadius(graph, bundle);
  const plan = generateSafeRollbackPlan(graph, blast, bundle);

  assert.equal(plan.mode, 'BLOCKED_DESTRUCTIVE_SCHEMA');
  assert.equal(plan.automatedRollbackAllowed, false);
  assert.ok(plan.blockedCommands.includes('migrate:down'));
  assert.ok(plan.guardrails.some((g) => g.id === 'GR-DB-BLOCK' && g.status === 'BLOCKED'));
  assert.ok(plan.guardrails.some((g) => g.id === 'GR-CYCLE-WARN'));
  assert.ok(plan.preFlightChecks.some((c) => c.id === 'PRE-04'));
});

test('rollbackPlanner: enforces policy and rejects automated override when destructive migration exists', () => {
  const bundle = getIncidentDataset('INV-2194');
  const graph = buildContextGraph(bundle);
  const blast = scoreBlastRadius(graph, bundle);
  const plan = generateSafeRollbackPlan(graph, blast, bundle, { allowDestructiveOverride: true });

  assert.equal(plan.automatedRollbackAllowed, false);
  assert.ok(plan.guardrails.some((g) => g.id === 'GR-OVERRIDE-DENIED' && g.status === 'ENFORCED'));
});

test('rollbackPlanner: generates feature-flag-first Kubernetes revert plan for PAY-4821', () => {
  const bundle = getIncidentDataset('PAY-4821');
  const graph = buildContextGraph(bundle);
  const blast = scoreBlastRadius(graph, bundle);
  const plan = generateSafeRollbackPlan(graph, blast, bundle);

  assert.equal(plan.mode, 'FEATURE_FLAG_FIRST_THEN_REVERT');
  assert.equal(plan.automatedRollbackAllowed, true);
  assert.equal(plan.blockedCommands.length, 0);
  assert.equal(plan.steps[0].phase, 'CONTAINMENT');
  assert.match(plan.steps[0].command, /ff\.payments\.adaptive_retry_v2/);
  assert.ok(plan.steps.some((s) => s.phase === 'CODE_REVERT' && s.command.includes('git revert --no-edit a91f4c28d7e1')));
  assert.ok(plan.steps.some((s) => s.phase === 'DEPLOY_ROLLBACK' && s.command.includes('kubectl rollout undo')));
});

test('rollbackPlanner: generates Helm rollback command for GW-7703', () => {
  const bundle = getIncidentDataset('GW-7703');
  const graph = buildContextGraph(bundle);
  const blast = scoreBlastRadius(graph, bundle);
  const plan = generateSafeRollbackPlan(graph, blast, bundle);

  assert.equal(plan.automatedRollbackAllowed, true);
  assert.ok(plan.steps.some((s) => s.phase === 'DEPLOY_ROLLBACK' && s.command.includes('helm rollback edge-api-gateway')));
});

test('rollbackPlanner: selects STANDARD_SAFE_REVERT when no feature flags are configured', () => {
  const bundle = getIncidentDataset('GW-7703');
  bundle.featureFlags = [];
  const graph = buildContextGraph(bundle);
  const blast = scoreBlastRadius(graph, bundle);
  const plan = generateSafeRollbackPlan(graph, blast, bundle);

  assert.equal(plan.mode, 'STANDARD_SAFE_REVERT');
  assert.equal(plan.automatedRollbackAllowed, true);
  assert.equal(plan.steps[0].phase, 'CODE_REVERT');
});

test('rollbackPlanner: formatRollbackRunbookMarkdown includes checkboxes, guardrails, commands, and Confluence links', () => {
  const bundle = getIncidentDataset('INV-2194');
  const graph = buildContextGraph(bundle);
  const blast = scoreBlastRadius(graph, bundle);
  const plan = generateSafeRollbackPlan(graph, blast, bundle);
  const md = formatRollbackRunbookMarkdown(plan, graph, blast);

  assert.match(md, /# ContextGuard Incident & Safe-Rollback Runbook — INV-2194/);
  assert.match(md, /BLOCKED BY GUARDRAIL/);
  assert.match(md, /- \[ \] \*\*PRE-01/);
  assert.match(md, /```bash/);
  assert.match(md, /CONF-91044/);
});
