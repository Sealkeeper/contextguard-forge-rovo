/**
 * ContextGuard Safe-Rollback Runbook Planner
 *
 * Automatically generates deterministic, executable Safe-Rollback Runbooks with:
 * - Pre-flight health & lock checks
 * - Feature-flag circuit breaker degradation steps
 * - Automatic blocking guardrails against destructive/irreversible DB schema rollbacks
 * - Exact git / Kubernetes / Helm revert commands when rollback is verified safe
 */

export function generateSafeRollbackPlan(contextGraph, blastRadiusReport, bundle, options = {}) {
  if (!contextGraph || !blastRadiusReport || !bundle) {
    throw new Error('generateSafeRollbackPlan requires contextGraph, blastRadiusReport, and bundle.');
  }

  const allowDestructiveOverride = Boolean(options.allowDestructiveOverride);
  const mig = blastRadiusReport.migrationAnalysis;
  const primaryPr = (bundle.bitbucket?.pullRequests || [])[0] || null;
  const flags = bundle.featureFlags || [];
  const deploy = bundle.deployment || {
    platform: 'kubernetes',
    namespace: 'default-prod',
    deploymentName: primaryPr?.service || 'target-service',
    healthEndpoint: 'https://service.internal.example/healthz',
    metricsQuery: 'up == 1'
  };

  const guardrails = [];
  const preFlightChecks = [
    {
      id: 'PRE-01',
      title: 'Verify live service health & readiness probe',
      command: `curl -fsS --max-time 5 "${deploy.healthEndpoint}"`,
      expectedOutcome: 'HTTP 200 or confirmed degradation baseline captured before mutation'
    },
    {
      id: 'PRE-02',
      title: 'Snapshot current error-rate / saturation baseline',
      command: `promql-check --query '${deploy.metricsQuery}' --window 5m`,
      expectedOutcome: 'Baseline metric logged to incident timeline for post-mitigation diff'
    },
    {
      id: 'PRE-03',
      title: 'Confirm impacted downstream teams notified',
      command: `incident-notify --issue ${contextGraph.issueKey} --teams "${blastRadiusReport.impactedTeams.join(',')}"`,
      expectedOutcome: `${blastRadiusReport.impactedTeams.length} impacted team(s) acknowledged`
    }
  ];

  if (mig.migrationCount > 0) {
    preFlightChecks.push({
      id: 'PRE-04',
      title: 'Inspect active PostgreSQL locks & replication lag',
      command: `psql "$READONLY_DB_URL" -c "SELECT pid, state, wait_event_type, left(query, 80) FROM pg_stat_activity WHERE wait_event_type = 'Lock';"`,
      expectedOutcome: 'Zero unacknowledged AccessExclusiveLock blockers before schema/app action'
    });
  }

  let mode = 'STANDARD_SAFE_REVERT';
  let automatedRollbackAllowed = true;
  const steps = [];
  let stepIndex = 1;

  // Guardrail 1: Irreversible / destructive schema migration blocker
  if (mig.hasIrreversibleMigration) {
    mode = 'BLOCKED_DESTRUCTIVE_SCHEMA';
    automatedRollbackAllowed = false;

    guardrails.push({
      id: 'GR-DB-BLOCK',
      severity: 'BLOCKER',
      status: 'BLOCKED',
      title: 'Destructive Database Schema Rollback Blocked',
      reason: mig.blockingFindings.map((f) => `${f.code} (${f.file}): ${f.message}`).join(' | '),
      mitigation:
        'Do NOT run migrate:down or blind git revert. Isolate traffic via feature flag, snapshot database state, and deploy an expand-contract forward-fix with DBA dual approval.'
    });

    if (allowDestructiveOverride) {
      guardrails.push({
        id: 'GR-OVERRIDE-DENIED',
        severity: 'BLOCKER',
        status: 'ENFORCED',
        title: 'Automated Override Flag Rejected by Policy',
        reason:
          'ContextGuard policy prohibits automated bypass of irreversible DDL guardrails. Manual DBA sign-off ticket is mandatory.',
        mitigation: 'Open a DBA-approved forward-fix change record before running any schema DDL.'
      });
    }
  } else if (mig.hasLockingMigration) {
    guardrails.push({
      id: 'GR-DB-LOCK',
      severity: 'WARNING',
      status: 'CAUTION',
      title: 'Lock-Sensitive Migration Detected',
      reason: mig.warnings.map((w) => `${w.code} (${w.file}): ${w.message}`).join(' | '),
      mitigation: 'Drain write traffic or verify lock queue empty before reverting application pods.'
    });
  } else {
    guardrails.push({
      id: 'GR-DB-SAFE',
      severity: 'INFO',
      status: 'PASS',
      title: 'Database Rollback Compatibility Verified',
      reason:
        mig.migrationCount === 0
          ? 'No database migrations in change set.'
          : 'Only additive backward-compatible DDL detected; prior app version remains schema-compatible.',
      mitigation: 'Application code rollback can proceed without down-migration.'
    });
  }

  // Guardrail 2: Dependency cycle warning
  if (contextGraph.cycleReport?.hasCycles) {
    guardrails.push({
      id: 'GR-CYCLE-WARN',
      severity: 'WARNING',
      status: 'CAUTION',
      title: 'Cyclic Service Dependency Detected',
      reason: `Cycle detected across: ${contextGraph.cycleReport.cycles.map((c) => c.nodes.join(' -> ')).join('; ')}`,
      mitigation: 'Drain upstream callers before restarting cyclic peers to prevent retry feedback loops.'
    });
  }

  // Step Group A: Immediate Feature-Flag Kill-Switch (always first if present)
  if (flags.length > 0) {
    if (automatedRollbackAllowed) {
      mode = 'FEATURE_FLAG_FIRST_THEN_REVERT';
    }
    for (const flag of flags) {
      steps.push({
        order: stepIndex++,
        phase: 'CONTAINMENT',
        action: `Degrade feature flag ${flag.key} (${flag.currentState} -> ${flag.safeFallbackState})`,
        command: flag.toggleCommand,
        safety: 'SAFE_NON_DESTRUCTIVE',
        estimatedTime: '< 30s'
      });
    }
  }

  // Step Group B: Either Safe Forward-Fix Containment (when blocked) OR Exact Safe Revert
  if (!automatedRollbackAllowed) {
    steps.push({
      order: stepIndex++,
      phase: 'DB_GUARDRAIL',
      action: 'Capture point-in-time DB snapshot & freeze automated down-migration runners',
      command: `db-ops snapshot create --cluster "${deploy.namespace}" --tag "${contextGraph.issueKey}-pre-forwardfix"`,
      safety: 'MANDATORY_SAFETY_GATE',
      estimatedTime: '2m'
    });
    steps.push({
      order: stepIndex++,
      phase: 'FORWARD_FIX',
      action:
        'Deploy expand-contract compatibility patch (re-introduce nullable shadow column & dual-read fallback) with DBA sign-off',
      command: `# BLOCKED: Do NOT run 'git revert ${primaryPr?.commitSha || '<sha>'}' blindly\n# Instead prepare forward-fix branch:\ngit checkout -b forwardfix/${contextGraph.issueKey.toLowerCase()}`,
      safety: 'REQUIRES_DBA_APPROVAL',
      estimatedTime: '15m'
    });
  } else {
    if (primaryPr?.commitSha) {
      steps.push({
        order: stepIndex++,
        phase: 'CODE_REVERT',
        action: `Create clean revert commit for ${primaryPr.id} (${primaryPr.commitSha})`,
        command: `git revert --no-edit ${primaryPr.commitSha}`,
        safety: 'SAFE_VERIFIED',
        estimatedTime: '1m'
      });
    }

    const rollbackCmd =
      deploy.platform === 'helm'
        ? `helm rollback ${deploy.deploymentName} --namespace ${deploy.namespace} --wait --timeout 3m`
        : `kubectl rollout undo deployment/${deploy.deploymentName} -n ${deploy.namespace} && kubectl rollout status deployment/${deploy.deploymentName} -n ${deploy.namespace} --timeout=180s`;

    steps.push({
      order: stepIndex++,
      phase: 'DEPLOY_ROLLBACK',
      action: `Roll back ${deploy.deploymentName} to previous known-good release (${primaryPr?.previousReleaseTag || 'previous revision'})`,
      command: rollbackCmd,
      safety: 'SAFE_VERIFIED',
      estimatedTime: '2m'
    });
  }

  // Step Group C: Post-action SLO verification
  steps.push({
    order: stepIndex++,
    phase: 'VERIFICATION',
    action: 'Verify error budget burn-rate recovery across impacted services for 5 minutes',
    command: `promql-check --query '${deploy.metricsQuery}' --expect-below 0.01 --duration 5m`,
    safety: 'VERIFICATION',
    estimatedTime: '5m'
  });

  const referencedRunbooks = (bundle.confluence || [])
    .filter((d) => d.type === 'runbook' || d.type === 'postmortem')
    .map((d) => ({
      id: d.id,
      title: d.title,
      type: d.type,
      guidance: d.keyGuidance
    }));

  return {
    issueKey: contextGraph.issueKey,
    riskTier: blastRadiusReport.tier,
    riskScore: blastRadiusReport.score,
    mode,
    automatedRollbackAllowed,
    blockedCommands: automatedRollbackAllowed
      ? []
      : [
          'migrate:down',
          `git revert ${primaryPr?.commitSha || 'HEAD'} (without schema compatibility patch)`
        ],
    guardrails,
    preFlightChecks,
    steps,
    referencedRunbooks
  };
}

/**
 * Renders the Safe-Rollback Plan + Context Summary as crisp Markdown for Jira/Confluence/CLI.
 */
export function formatRollbackRunbookMarkdown(plan, contextGraph, blastRadiusReport) {
  const lines = [];
  lines.push(`# ContextGuard Incident & Safe-Rollback Runbook — ${plan.issueKey}`);
  lines.push('');
  lines.push(`- **Risk Tier**: \`${blastRadiusReport.tier}\` (**${blastRadiusReport.score}/100**, env: \`${blastRadiusReport.environment}\`)`);
  lines.push(`- **Rollback Mode**: \`${plan.mode}\``);
  lines.push(`- **Automated Rollback Allowed**: \`${plan.automatedRollbackAllowed ? 'YES' : 'NO (BLOCKED BY GUARDRAIL)'}\``);
  lines.push(`- **Context Graph**: ${contextGraph.summary.nodeCount} nodes, ${contextGraph.summary.edgeCount} edges, completeness ${contextGraph.summary.contextCompletenessScore}/100`);
  lines.push(`- **Impacted Teams (${blastRadiusReport.impactedTeams.length})**: ${blastRadiusReport.impactedTeams.join(', ') || 'None'}`);
  lines.push('');

  lines.push('## Safety Guardrails');
  for (const g of plan.guardrails) {
    lines.push(`- **[${g.status} / ${g.severity}] ${g.title}**: ${g.reason}`);
    lines.push(`  - *Mitigation*: ${g.mitigation}`);
  }
  lines.push('');

  lines.push('## Pre-Flight Health Checks');
  for (const chk of plan.preFlightChecks) {
    lines.push(`- [ ] **${chk.id} — ${chk.title}**`);
    lines.push('  ```bash');
    lines.push(`  ${chk.command}`);
    lines.push('  ```');
  }
  lines.push('');

  lines.push('## Execution Steps');
  for (const st of plan.steps) {
    lines.push(`${st.order}. **[${st.phase}] ${st.action}** *(${st.estimatedTime}, ${st.safety})*`);
    lines.push('   ```bash');
    for (const cmdLine of st.command.split('\n')) {
      lines.push(`   ${cmdLine}`);
    }
    lines.push('   ```');
  }

  if (plan.referencedRunbooks.length > 0) {
    lines.push('');
    lines.push('## Linked Confluence Evidence');
    for (const rb of plan.referencedRunbooks) {
      lines.push(`- **${rb.id}** (${rb.type}): ${rb.title} — *${rb.guidance}*`);
    }
  }

  return lines.join('\n');
}
