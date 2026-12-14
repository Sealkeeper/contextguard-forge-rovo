import test from 'node:test';
import assert from 'node:assert/strict';
import { getIncidentDataset } from '../src/datasets.mjs';
import { buildContextGraph } from '../src/contextGraph.mjs';
import { scoreBlastRadius, analyzeMigrationSafety } from '../src/blastRadius.mjs';

test('blastRadius: scores LOW tier for low-risk static copy change with runbook and flag', () => {
  const lowBundle = {
    id: 'DOC-1042',
    title: 'Update tooltip copy in settings footer',
    severity: 'SEV-4',
    environment: 'production',
    createdAt: '2026-12-14T08:00:00Z',
    jira: {
      incident: { key: 'DOC-1042', type: 'Task', summary: 'Tooltip copy polish', priority: 'Low', team: 'Web UX', linkedKeys: [] },
      relatedIssues: []
    },
    confluence: [{ id: 'CONF-1001', type: 'runbook', title: 'Frontend Static Release SOP', referencedKeys: ['DOC-1042'], services: ['help-widget'] }],
    bitbucket: {
      pullRequests: [
        {
          id: 'BB-101',
          title: 'docs(ui): refine tooltip text',
          commitSha: '11223344',
          service: 'help-widget',
          linkedKeys: ['DOC-1042'],
          files: [{ path: 'src/ui/tooltip.ts', additions: 3, deletions: 2, historicalIncidents: 0, churn30d: 1 }],
          migrations: []
        }
      ]
    },
    featureFlags: [{ key: 'ff.ux.new_tooltip', currentState: 'on', safeFallbackState: 'off', toggleCommand: 'flags-cli set ff.ux.new_tooltip off' }],
    services: [{ name: 'help-widget', tier: 'tier-2', team: 'Web UX', sloTarget: '99.0%', errorBudgetBurnRate: 0.2, dependsOn: [] }]
  };

  const graph = buildContextGraph(lowBundle);
  const report = scoreBlastRadius(graph, lowBundle);
  assert.equal(report.tier, 'LOW');
  assert.ok(report.score < 30);
});

test('blastRadius: scores MEDIUM tier for GW-7703 edge gateway auth drift', () => {
  const bundle = getIncidentDataset('GW-7703');
  const graph = buildContextGraph(bundle);
  const report = scoreBlastRadius(graph, bundle);

  assert.equal(report.tier, 'MEDIUM');
  assert.ok(report.score >= 30 && report.score < 55);
  assert.equal(report.migrationAnalysis.hasIrreversibleMigration, false);
  assert.ok(report.impactedTeams.includes('Edge Security'));
});

test('blastRadius: scores HIGH tier for PAY-4821 payment gateway timeout storm', () => {
  const bundle = getIncidentDataset('PAY-4821');
  const graph = buildContextGraph(bundle);
  const report = scoreBlastRadius(graph, bundle);

  assert.equal(report.tier, 'HIGH');
  assert.ok(report.score >= 55 && report.score < 80);
  assert.ok(report.hotspotFiles.some((f) => f.path === 'src/payments/gateway_pool.ts'));
  assert.equal(report.migrationAnalysis.hasIrreversibleMigration, false);
  assert.ok(report.sloAlerts.some((a) => a.service === 'payments-gateway' && a.status === 'PAGE_IMMEDIATELY'));
});

test('blastRadius: scores CRITICAL tier for INV-2194 with irreversible migration & cycle penalty', () => {
  const bundle = getIncidentDataset('INV-2194');
  const graph = buildContextGraph(bundle);
  const report = scoreBlastRadius(graph, bundle);

  assert.equal(report.tier, 'CRITICAL');
  assert.ok(report.score >= 80);
  assert.equal(report.migrationAnalysis.hasIrreversibleMigration, true);
  assert.equal(report.operationalGuards.hasDependencyCycle, true);
  assert.equal(report.recommendedAction, 'BLOCK_AUTOMATED_SCHEMA_ROLLBACK_AND_MITIGATE_VIA_FLAG');
});

test('blastRadius: scales score monotonically by deployment environment (staging < canary < production)', () => {
  const bundle = getIncidentDataset('PAY-4821');
  const graph = buildContextGraph(bundle);
  const prod = scoreBlastRadius(graph, bundle, { environment: 'production' });
  const canary = scoreBlastRadius(graph, bundle, { environment: 'canary' });
  const staging = scoreBlastRadius(graph, bundle, { environment: 'staging' });

  assert.ok(staging.score < canary.score && canary.score < prod.score);
});

test('blastRadius: analyzeMigrationSafety detects all destructive DDL patterns as irreversible', () => {
  const res = analyzeMigrationSafety([
    { file: '01.sql', sql: 'DROP TABLE legacy_orders;' },
    { file: '02.sql', sql: 'ALTER TABLE users DROP COLUMN phone_hash;' },
    { file: '03.sql', sql: 'TRUNCATE TABLE audit_cache;' },
    { file: '04.sql', sql: 'DELETE FROM temp_sessions;' },
    { file: '05.sql', sql: 'ALTER TABLE billing ALTER COLUMN amount TYPE INTEGER;' },
    { file: '06.sql', sql: 'ALTER TABLE invoices RENAME COLUMN ref_id TO external_ref;' }
  ]);

  assert.equal(res.hasIrreversibleMigration, true);
  const codes = new Set(res.blockingFindings.map((f) => f.code));
  for (const expected of ['DROP_TABLE', 'DROP_COLUMN', 'TRUNCATE_TABLE', 'UNBOUNDED_DELETE', 'ALTER_COLUMN_TYPE', 'RENAME_OBJECT']) {
    assert.ok(codes.has(expected), `Expected code ${expected}`);
  }
});

test('blastRadius: analyzeMigrationSafety distinguishes locking DDL from safe additive DDL', () => {
  const locking = analyzeMigrationSafety([
    { file: 'lock.sql', sql: 'CREATE INDEX idx_orders_created ON orders(created_at);\nALTER TABLE orders ADD COLUMN region TEXT NOT NULL;' }
  ]);
  assert.equal(locking.hasIrreversibleMigration, false);
  assert.equal(locking.hasLockingMigration, true);
  assert.ok(locking.warnings.length >= 2);

  const safe = analyzeMigrationSafety([
    { file: 'safe.sql', sql: 'ALTER TABLE orders ADD COLUMN trace_id TEXT NULL;\nCREATE INDEX CONCURRENTLY idx_orders_trace ON orders(trace_id);' }
  ]);
  assert.equal(safe.hasIrreversibleMigration, false);
  assert.equal(safe.hasLockingMigration, false);
  assert.equal(safe.migrationRiskPoints, 4);
});
