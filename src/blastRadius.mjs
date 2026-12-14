/**
 * ContextGuard Deterministic Blast-Radius & Release Risk Scoring Engine
 *
 * Evaluates:
 * 1. Historical incident hotspot files & code churn
 * 2. Database migration safety (irreversible DDL & locking DDL detection)
 * 3. Downstream SLO-impacted services & distinct engineering teams
 * 4. Graph topology & operational guardrails (cycles, runbooks, feature flags)
 *
 * Outputs a deterministic 0-100 risk score and tier: LOW | MEDIUM | HIGH | CRITICAL.
 */

const IRREVERSIBLE_SQL_RULES = [
  {
    code: 'DROP_TABLE',
    pattern: /\bDROP\s+TABLE\b/i,
    severity: 'CRITICAL',
    points: 30,
    message: 'Destructive DROP TABLE detected: data cannot be recovered via automated down-migration.'
  },
  {
    code: 'DROP_COLUMN',
    pattern: /\bALTER\s+TABLE\b[\s\S]*?\bDROP\s+COLUMN\b/i,
    severity: 'CRITICAL',
    points: 28,
    message: 'Destructive DROP COLUMN detected: rolling back application code will fail against missing column data.'
  },
  {
    code: 'TRUNCATE_TABLE',
    pattern: /\bTRUNCATE\s+(?:TABLE\s+)?[a-zA-Z0-9_."]+/i,
    severity: 'CRITICAL',
    points: 30,
    message: 'Destructive TRUNCATE detected: irreversible bulk row deletion.'
  },
  {
    code: 'UNBOUNDED_DELETE',
    pattern: /\bDELETE\s+FROM\s+[a-zA-Z0-9_."]+\s*(?:;|$)/i,
    severity: 'CRITICAL',
    points: 26,
    message: 'Unbounded DELETE FROM without WHERE clause detected.'
  },
  {
    code: 'ALTER_COLUMN_TYPE',
    pattern: /\bALTER\s+TABLE\b[\s\S]*?\bALTER\s+COLUMN\b[\s\S]*?\bTYPE\b/i,
    severity: 'HIGH',
    points: 22,
    message: 'In-place ALTER COLUMN TYPE detected: risks data truncation and table rewrite locks.'
  },
  {
    code: 'RENAME_OBJECT',
    pattern: /\bRENAME\s+(?:COLUMN|TO)\b/i,
    severity: 'HIGH',
    points: 20,
    message: 'Schema RENAME detected: breaks zero-downtime backward compatibility during rollback.'
  }
];

const LOCKING_SQL_RULES = [
  {
    code: 'NON_CONCURRENT_DROP_INDEX',
    pattern: /\bDROP\s+INDEX\b(?!\s+CONCURRENTLY\b)/i,
    severity: 'HIGH',
    points: 14,
    message: 'Non-concurrent DROP INDEX acquires AccessExclusiveLock on busy tables.'
  },
  {
    code: 'NON_CONCURRENT_CREATE_INDEX',
    pattern: /\bCREATE\s+(?:UNIQUE\s+)?INDEX\b(?!\s+CONCURRENTLY\b)/i,
    severity: 'MEDIUM',
    points: 12,
    message: 'Non-concurrent CREATE INDEX blocks concurrent writes until index build completes.'
  },
  {
    code: 'NOT_NULL_WITHOUT_DEFAULT',
    pattern: /\bADD\s+COLUMN\b[^;]*\bNOT\s+NULL\b(?![^;]*\bDEFAULT\b)/i,
    severity: 'HIGH',
    points: 16,
    message: 'ADD COLUMN NOT NULL without DEFAULT risks table rewrite lock or insert failures.'
  }
];

/**
 * Deterministic SQL DDL safety analyzer.
 */
export function analyzeMigrationSafety(migrations = []) {
  const blockingFindings = [];
  const warnings = [];
  let maxRiskPoints = 0;

  for (const mig of migrations) {
    const file = mig.file || 'inline.sql';
    const sql = String(mig.sql || '');

    for (const rule of IRREVERSIBLE_SQL_RULES) {
      if (rule.pattern.test(sql)) {
        blockingFindings.push({
          file,
          code: rule.code,
          severity: rule.severity,
          irreversible: true,
          message: rule.message
        });
        maxRiskPoints = Math.max(maxRiskPoints, rule.points);
      }
    }

    for (const rule of LOCKING_SQL_RULES) {
      if (rule.pattern.test(sql)) {
        warnings.push({
          file,
          code: rule.code,
          severity: rule.severity,
          irreversible: false,
          message: rule.message
        });
        maxRiskPoints = Math.max(maxRiskPoints, rule.points);
      }
    }
  }

  // Safe additive migration small baseline risk
  if (migrations.length > 0 && blockingFindings.length === 0 && warnings.length === 0) {
    maxRiskPoints = 4;
  }

  // Extra lock accumulation if both irreversible + locking appear together
  const migrationRiskPoints = Math.min(
    30,
    maxRiskPoints + (blockingFindings.length > 0 && warnings.length > 0 ? 2 : 0)
  );

  return {
    migrationCount: migrations.length,
    hasIrreversibleMigration: blockingFindings.length > 0,
    hasLockingMigration: warnings.length > 0,
    blockingFindings,
    warnings,
    migrationRiskPoints
  };
}

/**
 * Collect all services reachable downstream from the primary PR-modified service(s)
 * via PROPAGATES_IMPACT_TO edges (BFS with cycle safety).
 */
function findDownstreamServices(contextGraph, primaryServiceNames) {
  const serviceNodes = new Map(
    contextGraph.nodes
      .filter((n) => n.product === 'topology' && n.type === 'service')
      .map((n) => [n.label, n])
  );

  const adj = new Map();
  for (const e of contextGraph.edges) {
    if (e.relation === 'PROPAGATES_IMPACT_TO') {
      if (!adj.has(e.from)) adj.set(e.from, []);
      adj.get(e.from).push(e.to);
    }
  }

  const seeds =
    primaryServiceNames.length > 0
      ? primaryServiceNames.map((name) => `service:${name}`)
      : [...serviceNodes.values()].map((n) => n.id);

  const visited = new Set();
  const queue = [];
  for (const s of seeds) {
    if (!visited.has(s)) {
      visited.add(s);
      queue.push({ id: s, depth: 0 });
    }
  }

  const impacted = [];
  while (queue.length > 0) {
    const { id, depth } = queue.shift();
    const label = id.replace(/^service:/, '');
    const node = serviceNodes.get(label);
    if (node) {
      impacted.push({
        name: node.label,
        tier: node.meta?.tier || 'tier-2',
        team: node.meta?.team || 'Platform',
        sloTarget: node.meta?.sloTarget || '99.5%',
        errorBudgetBurnRate: Number(node.meta?.errorBudgetBurnRate || 0),
        hopDistance: depth
      });
    }
    for (const nextId of adj.get(id) || []) {
      if (!visited.has(nextId)) {
        visited.add(nextId);
        queue.push({ id: nextId, depth: depth + 1 });
      }
    }
  }

  impacted.sort(
    (a, b) =>
      a.hopDistance - b.hopDistance ||
      b.errorBudgetBurnRate - a.errorBudgetBurnRate ||
      a.name.localeCompare(b.name)
  );
  return impacted;
}

/**
 * Computes deterministic Blast Radius & Release Risk report.
 */
export function scoreBlastRadius(contextGraph, bundle, options = {}) {
  if (!contextGraph || !bundle) {
    throw new Error('scoreBlastRadius requires contextGraph and bundle.');
  }

  const environment = String(options.environment || bundle.environment || 'production').toLowerCase();
  const envMultiplier =
    environment === 'production' ? 1.0 : environment === 'canary' ? 0.85 : 0.65;

  const prs = bundle.bitbucket?.pullRequests || [];
  const allFiles = prs.flatMap((pr) => pr.files || []);
  const allMigrations = prs.flatMap((pr) => pr.migrations || []);
  const primaryServices = [...new Set(prs.map((pr) => pr.service).filter(Boolean))];

  // 1. Hotspot File & Churn Risk (0..25)
  const postmortemHotspots = new Set(
    (bundle.confluence || []).flatMap((doc) => doc.hotspotFiles || [])
  );

  const hotspotFiles = allFiles
    .map((f) => {
      const inPostmortem = postmortemHotspots.has(f.path);
      const historical = Number(f.historicalIncidents || 0);
      const churn = Number(f.churn30d || 0);
      const lines = Number(f.additions || 0) + Number(f.deletions || 0);
      const fileRisk =
        historical * 3.5 + (inPostmortem ? 5 : 0) + Math.min(5, churn * 0.4) + Math.min(4, lines / 80);
      return {
        path: f.path,
        historicalIncidents: historical,
        churn30d: churn,
        linesChanged: lines,
        flaggedInPostmortem: inPostmortem,
        fileRisk: Number(fileRisk.toFixed(1))
      };
    })
    .filter((f) => f.historicalIncidents >= 2 || f.flaggedInPostmortem || f.linesChanged >= 120)
    .sort((a, b) => b.fileRisk - a.fileRisk || a.path.localeCompare(b.path));

  const rawHotspotPoints = hotspotFiles.reduce((acc, f) => acc + Math.min(12, f.fileRisk * 0.65), 0);
  const hotspotPoints = Math.min(25, Math.round(rawHotspotPoints));

  // 2. Database Migration Risk (0..30)
  const migrationAnalysis = analyzeMigrationSafety(allMigrations);
  const migrationPoints = migrationAnalysis.migrationRiskPoints;

  // 3. Downstream SLO & Team Blast Radius (0..30)
  const impactedServices = findDownstreamServices(contextGraph, primaryServices);
  const impactedTeams = [...new Set(impactedServices.map((s) => s.team))].sort();
  const tier0Count = impactedServices.filter((s) => s.tier === 'tier-0').length;
  const tier1Count = impactedServices.filter((s) => s.tier === 'tier-1').length;
  const highBurnServices = impactedServices.filter((s) => s.errorBudgetBurnRate >= 5.0);
  const maxBurnRate = impactedServices.reduce(
    (max, s) => Math.max(max, s.errorBudgetBurnRate),
    0
  );
  const burnSurgeBonus = maxBurnRate >= 10.0 ? 6 : maxBurnRate >= 5.0 ? 3 : 0;

  const rawSloPoints =
    tier0Count * 7 +
    tier1Count * 3.5 +
    Math.min(6, impactedTeams.length * 1.5) +
    Math.min(6, highBurnServices.length * 2.0) +
    burnSurgeBonus;
  const sloPoints = Math.min(30, Math.round(rawSloPoints));

  // 4. Topology & Operational Readiness Risk (0..15)
  const hasRunbook = (bundle.confluence || []).some((d) => d.type === 'runbook');
  const hasFeatureFlag = (bundle.featureFlags || []).length > 0;
  const hasCycles = Boolean(contextGraph.cycleReport?.hasCycles);

  let topologyPoints = 0;
  if (hasCycles) topologyPoints += 7;
  if (!hasRunbook) topologyPoints += 4;
  if (!hasFeatureFlag) topologyPoints += 4;
  topologyPoints = Math.min(15, topologyPoints);

  const rawScore = hotspotPoints + migrationPoints + sloPoints + topologyPoints;
  let finalScore = Math.min(100, Math.round(rawScore * envMultiplier));

  // Hard safety floor: irreversible migration on tier-0 in production is always CRITICAL (>=82)
  if (
    environment === 'production' &&
    migrationAnalysis.hasIrreversibleMigration &&
    tier0Count > 0 &&
    finalScore < 82
  ) {
    finalScore = 82;
  }

  let tier = 'LOW';
  if (finalScore >= 80) tier = 'CRITICAL';
  else if (finalScore >= 55) tier = 'HIGH';
  else if (finalScore >= 30) tier = 'MEDIUM';

  const sloAlerts = impactedServices
    .filter((s) => s.errorBudgetBurnRate >= 3.0)
    .map((s) => ({
      service: s.name,
      team: s.team,
      tier: s.tier,
      sloTarget: s.sloTarget,
      burnRate: `${s.errorBudgetBurnRate}x`,
      status: s.errorBudgetBurnRate >= 10 ? 'PAGE_IMMEDIATELY' : 'ELEVATED_BURN'
    }));

  const recommendedAction = migrationAnalysis.hasIrreversibleMigration
    ? 'BLOCK_AUTOMATED_SCHEMA_ROLLBACK_AND_MITIGATE_VIA_FLAG'
    : tier === 'CRITICAL' || tier === 'HIGH'
      ? hasFeatureFlag
        ? 'TRIGGER_FEATURE_FLAG_KILL_SWITCH_THEN_REVERT'
        : 'EXECUTE_CONTROLLED_RELEASE_REVERT'
      : tier === 'MEDIUM'
        ? 'MONITOR_AND_PREPARE_CANARY_ROLLBACK'
        : 'SAFE_TO_PROCEED_WITH_STANDARD_CHECKS';

  return {
    issueKey: contextGraph.issueKey,
    environment,
    score: finalScore,
    rawScore,
    envMultiplier,
    tier,
    factors: {
      hotspotPoints,
      migrationPoints,
      sloPoints,
      topologyPoints
    },
    hotspotFiles,
    migrationAnalysis,
    impactedServices,
    impactedTeams,
    sloAlerts,
    operationalGuards: {
      hasRunbook,
      hasFeatureFlag,
      hasDependencyCycle: hasCycles
    },
    recommendedAction
  };
}
