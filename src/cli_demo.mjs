#!/usr/bin/env node
/**
 * ContextGuard 1-Second Offline CLI Demo
 *
 * Usage:
 *   node src/cli_demo.mjs                         # Default Markdown report for INV-2194
 *   node src/cli_demo.mjs --scenario=PAY-4821     # Payment gateway timeout scenario
 *   node src/cli_demo.mjs --scenario=GW-7703      # API gateway auth drift scenario
 *   node src/cli_demo.mjs --scenario=ALL --format=json
 */

import { listDatasetKeys } from './datasets.mjs';
import {
  handleAnalyzeIncidentContext,
  handleScoreBlastRadius,
  handleGenerateSafeRollback
} from './rovoActions.mjs';

function parseArgs(argv) {
  const args = { scenario: 'INV-2194', format: 'md' };
  for (const token of argv) {
    if (token.startsWith('--scenario=')) {
      args.scenario = token.slice('--scenario='.length).trim().toUpperCase();
    } else if (token.startsWith('--format=')) {
      args.format = token.slice('--format='.length).trim().toLowerCase();
    }
  }
  return args;
}

async function runScenario(issueKey) {
  const contextRes = await handleAnalyzeIncidentContext({ issueKey });
  const blastRes = await handleScoreBlastRadius({ issueKey });
  const rollbackRes = await handleGenerateSafeRollback({ issueKey });
  return {
    issueKey,
    contextSummary: contextRes.summary,
    cycleReport: contextRes.cycleReport,
    topCriticalPath: contextRes.criticalPaths?.[0] || null,
    blastRadius: {
      score: blastRes.score,
      tier: blastRes.tier,
      factors: blastRes.factors,
      impactedTeams: blastRes.impactedTeams,
      hasIrreversibleMigration: blastRes.migrationAnalysis?.hasIrreversibleMigration,
      recommendedAction: blastRes.recommendedAction
    },
    rollbackPlan: rollbackRes.plan,
    markdown: rollbackRes.markdown
  };
}

async function main() {
  const { scenario, format } = parseArgs(process.argv.slice(2));
  const keys = scenario === 'ALL' ? listDatasetKeys() : [scenario];

  const validKeys = new Set(listDatasetKeys());
  for (const k of keys) {
    if (!validKeys.has(k)) {
      console.error(`Unknown scenario "${k}". Available: ${listDatasetKeys().join(', ')}, ALL`);
      process.exit(1);
    }
  }

  const results = [];
  for (const k of keys) {
    results.push(await runScenario(k));
  }

  if (format === 'json') {
    const output = results.length === 1 ? results[0] : { generatedBy: 'ContextGuard CLI', scenarios: results };
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  for (const r of results) {
    console.log(r.markdown);
    if (results.length > 1) {
      console.log('\n---\n');
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
