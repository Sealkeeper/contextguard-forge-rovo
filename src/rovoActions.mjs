/**
 * ContextGuard Rovo Agent Actions & Jira/Confluence Forge Resolvers
 *
 * Dual-mode architecture:
 * 1. Live Atlassian Forge runtime mode: dynamically uses `@forge/api` (or injected
 *    `atlassianClient`) to query Jira Cloud REST API v3 & Confluence REST API v2
 *    and post ADF comments — with zero hardcoded keys or external secrets.
 * 2. Deterministic offline/sandbox mode: seamlessly falls back to high-fidelity
 *    enterprise incident datasets (`PAY-4821`, `INV-2194`, `GW-7703`) when running
 *    in local tests, CLI demos, or fresh developer sandboxes.
 */

import { getIncidentDataset, INCIDENT_DATASETS, listDatasetKeys } from './datasets.mjs';
import { buildContextGraph } from './contextGraph.mjs';
import { scoreBlastRadius } from './blastRadius.mjs';
import {
  generateSafeRollbackPlan,
  formatRollbackRunbookMarkdown
} from './rollbackPlanner.mjs';

const ISSUE_KEY_REGEX = /^[A-Z][A-Z0-9]{1,15}-\d+$/;
const VALID_ENVIRONMENTS = new Set(['production', 'staging', 'canary']);

export function validateIssueKey(rawKey) {
  if (typeof rawKey !== 'string' || !rawKey.trim()) {
    return { valid: false, error: 'Missing required input: issueKey (expected format e.g. PAY-4821).' };
  }
  const normalized = rawKey.trim().toUpperCase();
  if (!ISSUE_KEY_REGEX.test(normalized)) {
    return {
      valid: false,
      error: `Invalid Jira issueKey "${rawKey}". Expected uppercase project key and number (e.g. PAY-4821).`
    };
  }
  return { valid: true, issueKey: normalized };
}

export function validateEnvironment(rawEnv) {
  if (rawEnv === undefined || rawEnv === null || rawEnv === '') {
    return { valid: true, environment: 'production' };
  }
  const normalized = String(rawEnv).trim().toLowerCase();
  if (!VALID_ENVIRONMENTS.has(normalized)) {
    return {
      valid: false,
      error: `Invalid environment "${rawEnv}". Allowed values: production, staging, canary.`
    };
  }
  return { valid: true, environment: normalized };
}

/**
 * Dynamically attempts to load @forge/api only when running inside Atlassian Forge runtime.
 */
async function tryLoadForgeApi() {
  try {
    const mod = await import('@forge/api');
    return mod.default || mod;
  } catch {
    return null;
  }
}

/**
 * Converts a live Jira Cloud REST v3 issue payload (+ optional Confluence search hits)
 * into the normalized ContextGuard incident bundle format.
 */
export function normalizeLiveAtlassianPayload(jiraIssue, confluencePages = [], bitbucketPrs = []) {
  const fields = jiraIssue?.fields || {};
  const key = String(jiraIssue?.key || 'UNKNOWN-0').toUpperCase();
  const summary = fields.summary || `Incident ${key}`;
  const priority = fields.priority?.name || 'High';
  const labels = Array.isArray(fields.labels) ? fields.labels : [];
  const rawLinks = Array.isArray(fields.issuelinks) ? fields.issuelinks : [];

  const relatedIssues = rawLinks
    .map((link) => link.outwardIssue || link.inwardIssue)
    .filter(Boolean)
    .map((linked) => ({
      key: linked.key,
      type: linked.fields?.issuetype?.name || 'Issue',
      summary: linked.fields?.summary || linked.key,
      priority: linked.fields?.priority?.name || 'Medium',
      team: linked.fields?.project?.name || 'Engineering',
      status: linked.fields?.status?.name || 'Open'
    }));

  const primaryService =
    fields.components?.[0]?.name ||
    labels.find((l) => l.startsWith('svc:'))?.replace(/^svc:/, '') ||
    `${key.split('-')[0].toLowerCase()}-service`;

  const normalizedConfluence = (confluencePages || []).map((p) => ({
    id: String(p.id || p.content?.id || 'CONF-LIVE'),
    space: p.space?.key || p.spaceId || 'ENG',
    type: /postmortem/i.test(p.title || '')
      ? 'postmortem'
      : /runbook|sop/i.test(p.title || '')
        ? 'runbook'
        : 'adr',
    title: p.title || p.content?.title || 'Linked Confluence Document',
    updatedAt: p.version?.createdAt || new Date().toISOString(),
    referencedKeys: [key],
    services: [primaryService],
    keyGuidance: p.excerpt || 'Referenced Confluence documentation.'
  }));

  return {
    id: key,
    title: summary,
    severity: priority === 'Highest' ? 'SEV-1' : priority === 'High' ? 'SEV-2' : 'SEV-3',
    status: fields.status?.name || 'Open',
    environment: labels.includes('staging') ? 'staging' : 'production',
    createdAt: fields.created || new Date().toISOString(),
    jira: {
      incident: {
        key,
        type: fields.issuetype?.name || 'Incident',
        summary,
        priority,
        team: fields.project?.name || 'Platform Engineering',
        labels,
        linkedKeys: relatedIssues.map((r) => r.key)
      },
      relatedIssues
    },
    confluence: normalizedConfluence,
    bitbucket: {
      pullRequests: bitbucketPrs
    },
    featureFlags: [],
    deployment: {
      platform: 'kubernetes',
      namespace: 'prod',
      deploymentName: primaryService,
      healthEndpoint: `https://${primaryService}.internal.example/healthz`,
      metricsQuery: `sum(rate(http_requests_total{service="${primaryService}",status=~"5.."}[2m]))`
    },
    services: [
      {
        name: primaryService,
        tier: priority === 'Highest' ? 'tier-0' : 'tier-1',
        team: fields.project?.name || 'Platform Engineering',
        sloTarget: priority === 'Highest' ? '99.99%' : '99.9%',
        errorBudgetBurnRate: priority === 'Highest' ? 8.0 : 2.0,
        dependsOn: []
      }
    ]
  };
}

/**
 * Resolves an incident bundle from (in priority order):
 * 1. Explicit injected `options.bundle`
 * 2. Live Atlassian client (`options.atlassianClient` or Forge runtime `@forge/api`)
 * 3. Built-in high-fidelity enterprise incident datasets
 */
export async function resolveIncidentBundle(issueKey, options = {}) {
  if (options.bundle) {
    return { bundle: options.bundle, source: 'injected-bundle' };
  }

  // Try injected Atlassian REST client first (used in live integration & mock tests)
  const client = options.atlassianClient || null;
  if (client && typeof client.getJiraIssue === 'function') {
    const liveIssue = await client.getJiraIssue(issueKey);
    if (liveIssue) {
      const confPages =
        typeof client.searchConfluence === 'function'
          ? await client.searchConfluence(issueKey)
          : [];
      const prs =
        typeof client.getPullRequests === 'function'
          ? await client.getPullRequests(issueKey)
          : [];
      return {
        bundle: normalizeLiveAtlassianPayload(liveIssue, confPages, prs),
        source: 'atlassian-rest-live'
      };
    }
  }

  // Try built-in high-fidelity datasets for instant offline / sandbox demo parity
  const builtIn = getIncidentDataset(issueKey);
  if (builtIn) {
    return { bundle: builtIn, source: 'builtin-enterprise-dataset' };
  }

  // Try live Forge API if running inside Atlassian Forge Cloud
  const forgeApi = await tryLoadForgeApi();
  if (forgeApi && typeof forgeApi.asApp === 'function' && typeof forgeApi.route === 'function') {
    try {
      const jiraResp = await forgeApi
        .asApp()
        .requestJira(forgeApi.route`/rest/api/3/issue/${issueKey}?fields=summary,priority,status,labels,issuelinks,issuetype,project,components,created`);
      if (jiraResp && jiraResp.ok) {
        const liveIssue = await jiraResp.json();
        let confPages = [];
        try {
          const cql = `text ~ "${issueKey}"`;
          const confResp = await forgeApi
            .asApp()
            .requestConfluence(forgeApi.route`/wiki/rest/api/content/search?cql=${cql}&limit=5`);
          if (confResp && confResp.ok) {
            const confJson = await confResp.json();
            confPages = confJson.results || [];
          }
        } catch {
          // Confluence optional if site only has Jira installed
        }
        return {
          bundle: normalizeLiveAtlassianPayload(liveIssue, confPages, []),
          source: 'forge-live-api'
        };
      }
    } catch {
      // Fall through cleanly to not-found
    }
  }

  return { bundle: null, source: 'not-found' };
}

/**
 * Builds an Atlassian Document Format (ADF) payload for Jira REST v3 comment creation.
 */
export function buildJiraAdfComment(markdownText) {
  const lines = String(markdownText || '').split('\n');
  const content = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('# ')) {
      content.push({
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: trimmed.slice(2) }]
      });
    } else if (trimmed.startsWith('## ')) {
      content.push({
        type: 'heading',
        attrs: { level: 3 },
        content: [{ type: 'text', text: trimmed.slice(3) }]
      });
    } else {
      content.push({
        type: 'paragraph',
        content: [{ type: 'text', text: trimmed }]
      });
    }
  }

  return {
    body: {
      type: 'doc',
      version: 1,
      content: content.length > 0 ? content : [{ type: 'paragraph', content: [{ type: 'text', text: 'ContextGuard Incident Brief' }] }]
    }
  };
}

/**
 * Rovo Action 1: analyze-incident-context
 */
export async function handleAnalyzeIncidentContext(payload = {}, context = {}, options = {}) {
  const keyCheck = validateIssueKey(payload.issueKey || context?.extension?.issue?.key);
  if (!keyCheck.valid) {
    return { ok: false, error: keyCheck.error, availableDemoKeys: listDatasetKeys() };
  }

  const { bundle, source } = await resolveIncidentBundle(keyCheck.issueKey, options);
  if (!bundle) {
    return {
      ok: false,
      error: `Incident ${keyCheck.issueKey} was not found in Jira or built-in sample datasets.`,
      availableDemoKeys: listDatasetKeys()
    };
  }

  const graph = buildContextGraph(bundle, {
    includeClosedLinks: payload.includeClosedLinks !== false
  });

  return {
    ok: true,
    action: 'analyze-incident-context',
    dataSource: source,
    issueKey: keyCheck.issueKey,
    incidentTitle: bundle.title,
    severity: bundle.severity,
    summary: graph.summary,
    cycleReport: graph.cycleReport,
    criticalPaths: graph.criticalPaths.slice(0, 5),
    nodes: graph.nodes,
    edges: graph.edges
  };
}

/**
 * Rovo Action 2: score-blast-radius
 */
export async function handleScoreBlastRadius(payload = {}, context = {}, options = {}) {
  const keyCheck = validateIssueKey(payload.issueKey || context?.extension?.issue?.key);
  if (!keyCheck.valid) {
    return { ok: false, error: keyCheck.error, availableDemoKeys: listDatasetKeys() };
  }
  const envCheck = validateEnvironment(payload.environment);
  if (!envCheck.valid) {
    return { ok: false, error: envCheck.error };
  }

  const { bundle, source } = await resolveIncidentBundle(keyCheck.issueKey, options);
  if (!bundle) {
    return {
      ok: false,
      error: `Incident ${keyCheck.issueKey} not found.`,
      availableDemoKeys: listDatasetKeys()
    };
  }

  const graph = buildContextGraph(bundle);
  const blastRadius = scoreBlastRadius(graph, bundle, { environment: envCheck.environment });

  return {
    ok: true,
    action: 'score-blast-radius',
    dataSource: source,
    ...blastRadius
  };
}

/**
 * Rovo Action 3: generate-safe-rollback
 */
export async function handleGenerateSafeRollback(payload = {}, context = {}, options = {}) {
  const keyCheck = validateIssueKey(payload.issueKey || context?.extension?.issue?.key);
  if (!keyCheck.valid) {
    return { ok: false, error: keyCheck.error, availableDemoKeys: listDatasetKeys() };
  }

  const { bundle, source } = await resolveIncidentBundle(keyCheck.issueKey, options);
  if (!bundle) {
    return {
      ok: false,
      error: `Incident ${keyCheck.issueKey} not found.`,
      availableDemoKeys: listDatasetKeys()
    };
  }

  const graph = buildContextGraph(bundle);
  const blastRadius = scoreBlastRadius(graph, bundle);
  const plan = generateSafeRollbackPlan(graph, blastRadius, bundle, {
    allowDestructiveOverride: Boolean(payload.allowDestructiveOverride)
  });
  const markdown = formatRollbackRunbookMarkdown(plan, graph, blastRadius);

  return {
    ok: true,
    action: 'generate-safe-rollback',
    dataSource: source,
    plan,
    markdown
  };
}

/**
 * Rovo Action 4: post-incident-brief (actionVerb: CREATE)
 */
export async function handlePostIncidentBrief(payload = {}, context = {}, options = {}) {
  const keyCheck = validateIssueKey(payload.issueKey || context?.extension?.issue?.key);
  if (!keyCheck.valid) {
    return { ok: false, error: keyCheck.error, availableDemoKeys: listDatasetKeys() };
  }

  const { bundle, source } = await resolveIncidentBundle(keyCheck.issueKey, options);
  if (!bundle) {
    return {
      ok: false,
      error: `Incident ${keyCheck.issueKey} not found.`,
      availableDemoKeys: listDatasetKeys()
    };
  }

  const graph = buildContextGraph(bundle);
  const blastRadius = scoreBlastRadius(graph, bundle);
  const plan = generateSafeRollbackPlan(graph, blastRadius, bundle);
  const includeRollbackCommands = payload.includeRollbackCommands !== false;

  const markdown = includeRollbackCommands
    ? formatRollbackRunbookMarkdown(plan, graph, blastRadius)
    : [
        `# ContextGuard Brief — ${keyCheck.issueKey}`,
        `- Risk Tier: ${blastRadius.tier} (${blastRadius.score}/100)`,
        `- Rollback Mode: ${plan.mode}`,
        `- Automated Rollback Allowed: ${plan.automatedRollbackAllowed ? 'YES' : 'NO (BLOCKED)'}`,
        `- Impacted Teams: ${blastRadius.impactedTeams.join(', ')}`
      ].join('\n');

  const adfPayload = buildJiraAdfComment(markdown);

  // If injected client supports posting comments, execute it
  if (options.atlassianClient && typeof options.atlassianClient.postJiraComment === 'function') {
    const postResult = await options.atlassianClient.postJiraComment(keyCheck.issueKey, adfPayload);
    return {
      ok: true,
      action: 'post-incident-brief',
      postedToJira: true,
      dataSource: source,
      issueKey: keyCheck.issueKey,
      commentId: postResult?.id || 'live-comment',
      riskTier: blastRadius.tier,
      rollbackMode: plan.mode
    };
  }

  // Try Forge API live comment post if running in Forge runtime and issue came from live API
  if (source === 'forge-live-api') {
    const forgeApi = await tryLoadForgeApi();
    if (forgeApi && typeof forgeApi.asApp === 'function' && typeof forgeApi.route === 'function') {
      const resp = await forgeApi
        .asApp()
        .requestJira(forgeApi.route`/rest/api/3/issue/${keyCheck.issueKey}/comment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(adfPayload)
        });
      if (resp && resp.ok) {
        const body = await resp.json();
        return {
          ok: true,
          action: 'post-incident-brief',
          postedToJira: true,
          dataSource: source,
          issueKey: keyCheck.issueKey,
          commentId: body?.id || 'forge-comment',
          riskTier: blastRadius.tier,
          rollbackMode: plan.mode
        };
      }
    }
  }

  return {
    ok: true,
    action: 'post-incident-brief',
    postedToJira: false,
    dryRun: true,
    dataSource: source,
    issueKey: keyCheck.issueKey,
    riskTier: blastRadius.tier,
    rollbackMode: plan.mode,
    adfPayload,
    markdown
  };
}

/**
 * Forge Resolver: jira:issuePanel (contextguard-jira-panel)
 */
export async function handleJiraPanelResolve(request = {}, options = {}) {
  const actionName = request?.payload?.action || 'runFullAnalysis';
  if (actionName === 'listScenarios') {
    return {
      ok: true,
      scenarios: Object.values(INCIDENT_DATASETS).map((d) => ({
        key: d.id,
        title: d.title,
        severity: d.severity,
        status: d.status
      }))
    };
  }

  const issueKey =
    request?.payload?.issueKey ||
    request?.context?.extension?.issue?.key ||
    'PAY-4821';

  if (actionName === 'postBrief') {
    return handlePostIncidentBrief({ issueKey }, request?.context || {}, options);
  }

  const keyCheck = validateIssueKey(issueKey);
  if (!keyCheck.valid) {
    return { ok: false, error: keyCheck.error };
  }

  const { bundle, source } = await resolveIncidentBundle(keyCheck.issueKey, options);
  if (!bundle) {
    return {
      ok: false,
      error: `Issue ${keyCheck.issueKey} not found.`,
      availableDemoKeys: listDatasetKeys()
    };
  }

  const graph = buildContextGraph(bundle);
  const blastRadius = scoreBlastRadius(graph, bundle, {
    environment: request?.payload?.environment || bundle.environment
  });
  const rollbackPlan = generateSafeRollbackPlan(graph, blastRadius, bundle);
  const markdown = formatRollbackRunbookMarkdown(rollbackPlan, graph, blastRadius);

  return {
    ok: true,
    module: 'jira:issuePanel',
    dataSource: source,
    issueKey: keyCheck.issueKey,
    incident: {
      title: bundle.title,
      severity: bundle.severity,
      status: bundle.status
    },
    graph,
    blastRadius,
    rollbackPlan,
    markdown
  };
}

/**
 * Forge Resolver: confluence:contentBylineItem (contextguard-confluence-byline)
 */
export async function handleConfluenceBylineResolve(request = {}, options = {}) {
  const contentId = String(
    request?.payload?.contentId ||
      request?.context?.extension?.content?.id ||
      'CONF-91044'
  ).trim();

  const matches = [];
  for (const dataset of Object.values(INCIDENT_DATASETS)) {
    const doc = (dataset.confluence || []).find(
      (c) => c.id.toUpperCase() === contentId.toUpperCase()
    );
    if (doc) {
      const graph = buildContextGraph(dataset);
      const blast = scoreBlastRadius(graph, dataset);
      const plan = generateSafeRollbackPlan(graph, blast, dataset);
      matches.push({
        confluenceDoc: doc,
        linkedIssueKey: dataset.id,
        incidentTitle: dataset.title,
        riskTier: blast.tier,
        riskScore: blast.score,
        rollbackMode: plan.mode,
        automatedRollbackAllowed: plan.automatedRollbackAllowed
      });
    }
  }

  if (matches.length === 0 && options.bundle) {
    const graph = buildContextGraph(options.bundle);
    const blast = scoreBlastRadius(graph, options.bundle);
    const plan = generateSafeRollbackPlan(graph, blast, options.bundle);
    matches.push({
      confluenceDoc: { id: contentId, title: 'Live Confluence Page', type: 'runbook' },
      linkedIssueKey: options.bundle.id,
      incidentTitle: options.bundle.title,
      riskTier: blast.tier,
      riskScore: blast.score,
      rollbackMode: plan.mode,
      automatedRollbackAllowed: plan.automatedRollbackAllowed
    });
  }

  return {
    ok: true,
    module: 'confluence:contentBylineItem',
    contentId,
    linkedIncidentCount: matches.length,
    linkages: matches
  };
}
