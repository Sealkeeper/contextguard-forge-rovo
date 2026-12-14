import test from 'node:test';
import assert from 'node:assert/strict';
import { getIncidentDataset } from '../src/datasets.mjs';
import {
  buildContextGraph,
  detectCycles,
  computeCriticalPaths,
  computeLinkConfidence
} from '../src/contextGraph.mjs';

test('contextGraph: fuses Jira, Confluence, Bitbucket, and Service nodes for PAY-4821', () => {
  const bundle = getIncidentDataset('PAY-4821');
  const graph = buildContextGraph(bundle);

  assert.equal(graph.issueKey, 'PAY-4821');
  assert.equal(graph.rootNodeId, 'jira:PAY-4821');
  assert.ok(graph.summary.counts.jira >= 3);
  assert.ok(graph.summary.counts.confluence >= 3);
  assert.ok(graph.summary.counts.bitbucket >= 4);
  assert.ok(graph.summary.counts.services >= 4);
  assert.equal(graph.cycleReport.hasCycles, false);
  assert.ok(graph.summary.contextCompletenessScore >= 80);
});

test('contextGraph: confidence scoring stays within [0.15, 0.99] and increases with stronger evidence', () => {
  const weak = computeLinkConfidence({});
  const medium = computeLinkConfidence({ explicitKeyReference: true, hoursApart: 12 });
  const strong = computeLinkConfidence({
    explicitKeyReference: true,
    commitOrPrLink: true,
    sharedServiceTag: true,
    historicalHotspotMatch: true,
    hoursApart: 0.5
  });

  assert.ok(weak >= 0.15 && weak <= 0.99);
  assert.ok(strong >= 0.15 && strong <= 0.99);
  assert.ok(weak < medium && medium < strong);
});

test('contextGraph: detects cyclic service dependency in INV-2194 and selects deterministic breaker edge', () => {
  const bundle = getIncidentDataset('INV-2194');
  const graph = buildContextGraph(bundle);

  assert.equal(graph.cycleReport.hasCycles, true);
  assert.equal(graph.cycleReport.cycleCount, 1);
  assert.equal(graph.cycleReport.breakerEdgeIds.length, 1);
  const cycleNodes = graph.cycleReport.cycles[0].nodes;
  assert.ok(cycleNodes.includes('service:inventory-ledger'));
  assert.ok(cycleNodes.includes('service:order-management'));
  assert.ok(cycleNodes.includes('service:reservation-sync'));
});

test('contextGraph: detectCycles & computeCriticalPaths terminate safely on multi-cycle synthetic graph', () => {
  const nodes = [
    { id: 'A', weight: 20, type: 'service', meta: { tier: 'tier-0' } },
    { id: 'B', weight: 15, type: 'service', meta: { tier: 'tier-1' } },
    { id: 'C', weight: 10, type: 'service', meta: { tier: 'tier-1' } },
    { id: 'D', weight: 10, type: 'service', meta: { tier: 'tier-2' } }
  ];
  const edges = [
    { id: 'e1', from: 'A', to: 'B', relation: 'PROPAGATES', confidence: 0.95 },
    { id: 'e2', from: 'B', to: 'C', relation: 'PROPAGATES', confidence: 0.90 },
    { id: 'e3', from: 'C', to: 'A', relation: 'PROPAGATES', confidence: 0.40 },
    { id: 'e4', from: 'B', to: 'D', relation: 'PROPAGATES', confidence: 0.85 },
    { id: 'e5', from: 'D', to: 'B', relation: 'PROPAGATES', confidence: 0.35 }
  ];

  const cycleReport = detectCycles(nodes, edges);
  assert.equal(cycleReport.hasCycles, true);
  assert.equal(cycleReport.cycleCount, 2);
  assert.ok(cycleReport.breakerEdgeIds.includes('e3'));
  assert.ok(cycleReport.breakerEdgeIds.includes('e5'));

  const paths = computeCriticalPaths(nodes, edges, cycleReport.breakerEdgeIds, ['A']);
  assert.ok(paths.length >= 1);
  assert.ok(paths[0].impactScore > 0);
});

test('contextGraph: critical path ranking surfaces PR -> Incident -> Tier-0 service propagation', () => {
  const bundle = getIncidentDataset('PAY-4821');
  const graph = buildContextGraph(bundle);

  assert.ok(graph.criticalPaths.length >= 1);
  const top = graph.criticalPaths[0];
  assert.equal(top.nodes[0], 'pr:BB-1842');
  assert.ok(top.nodes.includes('service:payments-gateway'));
  assert.ok(top.avgConfidence >= 0.7);
});

test('contextGraph: respects includeClosedLinks=false and validates required fields', () => {
  const bundle = getIncidentDataset('PAY-4821');
  const full = buildContextGraph(bundle, { includeClosedLinks: true });
  const filtered = buildContextGraph(bundle, { includeClosedLinks: false });

  assert.ok(filtered.summary.counts.confluence < full.summary.counts.confluence);
  assert.throws(() => buildContextGraph(null), /valid incident bundle/i);
  assert.throws(() => buildContextGraph({ jira: {} }), /jira\.incident\.key/i);
});
