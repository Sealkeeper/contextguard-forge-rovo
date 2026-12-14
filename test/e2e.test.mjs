import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listDatasetKeys } from '../src/datasets.mjs';
import {
  handleAnalyzeIncidentContext,
  handleScoreBlastRadius,
  handleGenerateSafeRollback
} from '../src/rovoActions.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../src/cli_demo.mjs');

test('e2e: full Context Graph -> Blast Radius -> Safe-Rollback pipeline succeeds for all 3 enterprise scenarios', async () => {
  const expected = {
    'PAY-4821': { tier: 'HIGH', allowed: true, hasCycle: false },
    'INV-2194': { tier: 'CRITICAL', allowed: false, hasCycle: true },
    'GW-7703': { tier: 'MEDIUM', allowed: true, hasCycle: false }
  };

  for (const key of listDatasetKeys()) {
    const ctx = await handleAnalyzeIncidentContext({ issueKey: key });
    const blast = await handleScoreBlastRadius({ issueKey: key });
    const rollback = await handleGenerateSafeRollback({ issueKey: key });

    assert.equal(ctx.ok, true);
    assert.equal(blast.ok, true);
    assert.equal(rollback.ok, true);
    assert.equal(blast.tier, expected[key].tier);
    assert.equal(rollback.plan.automatedRollbackAllowed, expected[key].allowed);
    assert.equal(ctx.cycleReport.hasCycles, expected[key].hasCycle);
  }
});

test('e2e: cli_demo.mjs outputs complete Markdown runbook for INV-2194 with exit code 0', () => {
  const out = execFileSync(process.execPath, [CLI_PATH, '--scenario=INV-2194', '--format=md'], {
    encoding: 'utf8'
  });
  assert.match(out, /ContextGuard Incident & Safe-Rollback Runbook — INV-2194/);
  assert.match(out, /CRITICAL/);
  assert.match(out, /BLOCKED_DESTRUCTIVE_SCHEMA/);
});

test('e2e: cli_demo.mjs outputs valid JSON bundle for --scenario=ALL --format=json', () => {
  const out = execFileSync(process.execPath, [CLI_PATH, '--scenario=ALL', '--format=json'], {
    encoding: 'utf8'
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.scenarios.length, 3);
  assert.deepEqual(
    parsed.scenarios.map((s) => s.issueKey),
    ['PAY-4821', 'INV-2194', 'GW-7703']
  );
});

test('e2e: cli_demo.mjs exits non-zero cleanly for unknown scenario key', () => {
  assert.throws(
    () => execFileSync(process.execPath, [CLI_PATH, '--scenario=UNKNOWN-99'], { stdio: 'pipe' }),
    (err) => err.status === 1
  );
});
