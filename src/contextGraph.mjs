/**
 * ContextGuard Causal Context Graph Engine
 *
 * Fuses Jira incidents/epics, Confluence runbooks/postmortems/ADRs, Bitbucket PR diffs,
 * and service topology into a deterministic, auditable causal context graph with:
 * - Cross-product edge confidence scoring
 * - Elementary directed cycle detection & safe DAG cycle-breaking
 * - Risk-weighted critical path ranking
 */

const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

/**
 * Compute confidence score [0.15, 0.99] for a cross-product causal link.
 */
export function computeLinkConfidence(signals = {}) {
  let score = 0.2;
  if (signals.explicitKeyReference) score += 0.35;
  if (signals.commitOrPrLink) score += 0.30;
  if (signals.sharedServiceTag) score += 0.20;
  if (signals.historicalHotspotMatch) score += 0.25;
  if (typeof signals.hoursApart === 'number' && signals.hoursApart >= 0) {
    if (signals.hoursApart <= 2) score += 0.18;
    else if (signals.hoursApart <= 24) score += 0.12;
    else if (signals.hoursApart <= 168) score += 0.05;
  }
  if (signals.declaredServiceDependency) score += 0.65;
  return Number(clamp(score, 0.15, 0.99).toFixed(2));
}

function hoursBetween(isoA, isoB) {
  if (!isoA || !isoB) return null;
  const a = Date.parse(isoA);
  const b = Date.parse(isoB);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.abs(a - b) / 36e5;
}

/**
 * Deterministic DFS cycle detection over directed edges.
 * Returns all unique canonical cycles and identifies lowest-confidence back-edges
 * that can be logically broken to construct a DAG for critical-path ranking.
 */
export function detectCycles(nodes, edges) {
  const adjacency = new Map();
  for (const node of nodes) {
    adjacency.set(node.id, []);
  }
  for (const edge of edges) {
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    adjacency.get(edge.from).push(edge);
  }
  for (const list of adjacency.values()) {
    list.sort((a, b) => a.to.localeCompare(b.to) || a.relation.localeCompare(b.relation));
  }

  const visited = new Set();
  const inStack = new Set();
  const stackNodes = [];
  const stackEdges = [];
  const rawCycles = [];
  const seenSignatures = new Set();

  function dfs(nodeId) {
    visited.add(nodeId);
    inStack.add(nodeId);
    stackNodes.push(nodeId);

    for (const edge of adjacency.get(nodeId) || []) {
      const next = edge.to;
      if (!visited.has(next)) {
        stackEdges.push(edge);
        dfs(next);
        stackEdges.pop();
      } else if (inStack.has(next)) {
        const startIdx = stackNodes.indexOf(next);
        if (startIdx !== -1) {
          const cycleNodes = [...stackNodes.slice(startIdx), next];
          const cycleEdges = [...stackEdges.slice(startIdx), edge];
          const core = cycleNodes.slice(0, -1);
          // Canonical rotation: start from lexicographically smallest node
          let minIdx = 0;
          for (let i = 1; i < core.length; i++) {
            if (core[i] < core[minIdx]) minIdx = i;
          }
          const canonical = [...core.slice(minIdx), ...core.slice(0, minIdx), core[minIdx]];
          const sig = canonical.join('->');
          if (!seenSignatures.has(sig)) {
            seenSignatures.add(sig);
            // Choose lowest confidence edge as deterministic breaker
            const breaker = [...cycleEdges].sort(
              (a, b) => a.confidence - b.confidence || a.id.localeCompare(b.id)
            )[0];
            rawCycles.push({
              nodes: canonical,
              length: core.length,
              breakerEdgeId: breaker.id
            });
          }
        }
      }
    }

    stackNodes.pop();
    inStack.delete(nodeId);
  }

  const sortedNodeIds = [...adjacency.keys()].sort();
  for (const id of sortedNodeIds) {
    if (!visited.has(id)) {
      dfs(id);
    }
  }

  rawCycles.sort((a, b) => a.nodes.join('->').localeCompare(b.nodes.join('->')));
  const breakerEdgeIds = [...new Set(rawCycles.map((c) => c.breakerEdgeId))].sort();

  return {
    hasCycles: rawCycles.length > 0,
    cycleCount: rawCycles.length,
    cycles: rawCycles,
    breakerEdgeIds
  };
}

/**
 * Computes weighted critical paths from startNodeIds through the cycle-broken DAG.
 */
export function computeCriticalPaths(nodes, edges, breakerEdgeIds = [], startNodeIds = []) {
  const breakerSet = new Set(breakerEdgeIds);
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const adj = new Map();
  const inDegree = new Map();

  for (const n of nodes) {
    adj.set(n.id, []);
    inDegree.set(n.id, 0);
  }

  for (const e of edges) {
    if (breakerSet.has(e.id)) continue;
    if (!adj.has(e.from) || !nodeMap.has(e.to)) continue;
    adj.get(e.from).push(e);
    inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
  }

  const roots =
    startNodeIds.length > 0
      ? startNodeIds.filter((id) => nodeMap.has(id))
      : nodes.filter((n) => (inDegree.get(n.id) || 0) === 0).map((n) => n.id);

  const allPaths = [];
  const MAX_DEPTH = 10;

  function traverse(currentId, visitedOnPath, edgeChain, weightSum) {
    const out = adj.get(currentId) || [];
    const validNext = out.filter((e) => !visitedOnPath.has(e.to));

    if (validNext.length === 0 || visitedOnPath.size >= MAX_DEPTH) {
      if (edgeChain.length > 0) {
        const pathNodes = [edgeChain[0].from, ...edgeChain.map((e) => e.to)];
        const minConfidence = Math.min(...edgeChain.map((e) => e.confidence));
        const avgConfidence =
          edgeChain.reduce((acc, e) => acc + e.confidence, 0) / edgeChain.length;
        const terminalNode = nodeMap.get(currentId);
        const tierBoost =
          terminalNode?.meta?.tier === 'tier-0'
            ? 20
            : terminalNode?.meta?.tier === 'tier-1'
              ? 12
              : terminalNode?.type === 'service'
                ? 6
                : 0;
        const impactScore = Number(
          (weightSum * avgConfidence + tierBoost).toFixed(2)
        );
        allPaths.push({
          nodes: pathNodes,
          relations: edgeChain.map((e) => e.relation),
          hops: edgeChain.length,
          minConfidence: Number(minConfidence.toFixed(2)),
          avgConfidence: Number(avgConfidence.toFixed(2)),
          impactScore
        });
      }
      return;
    }

    for (const edge of validNext) {
      const targetNode = nodeMap.get(edge.to);
      const nodeWeight = targetNode?.weight || 10;
      visitedOnPath.add(edge.to);
      edgeChain.push(edge);
      traverse(edge.to, visitedOnPath, edgeChain, weightSum + nodeWeight);
      edgeChain.pop();
      visitedOnPath.delete(edge.to);
    }
  }

  for (const rootId of roots) {
    const rootNode = nodeMap.get(rootId);
    const initialWeight = rootNode?.weight || 10;
    traverse(rootId, new Set([rootId]), [], initialWeight);
  }

  allPaths.sort(
    (a, b) =>
      b.impactScore - a.impactScore ||
      b.hops - a.hops ||
      a.nodes.join('->').localeCompare(b.nodes.join('->'))
  );

  return allPaths.slice(0, 12);
}

/**
 * Builds the complete Cross-Product Causal Context Graph from an incident bundle.
 */
export function buildContextGraph(bundle, options = {}) {
  if (!bundle || typeof bundle !== 'object') {
    throw new Error('buildContextGraph requires a valid incident bundle object.');
  }
  const includeClosedLinks = options.includeClosedLinks !== false;
  const nodesMap = new Map();
  const edgesMap = new Map();

  function addNode(node) {
    if (!nodesMap.has(node.id)) {
      nodesMap.set(node.id, node);
    }
  }

  function addEdge(from, to, relation, confidence, evidence = '') {
    if (!from || !to || from === to) return;
    const id = `${from}__${relation}__${to}`;
    const existing = edgesMap.get(id);
    if (!existing || confidence > existing.confidence) {
      edgesMap.set(id, { id, from, to, relation, confidence, evidence });
    }
  }

  const incident = bundle.jira?.incident;
  if (!incident?.key) {
    throw new Error('Incident bundle must include jira.incident.key.');
  }

  const incidentNodeId = `jira:${incident.key}`;
  addNode({
    id: incidentNodeId,
    product: 'jira',
    type: 'incident',
    label: `${incident.key}: ${incident.summary}`,
    weight: 25,
    meta: {
      key: incident.key,
      priority: incident.priority || 'High',
      team: incident.team || 'Engineering',
      severity: bundle.severity || 'SEV-2'
    }
  });

  // 1. Related Jira issues / epics
  for (const rel of bundle.jira?.relatedIssues || []) {
    if (!includeClosedLinks && rel.status === 'Closed') continue;
    const relId = `jira:${rel.key}`;
    addNode({
      id: relId,
      product: 'jira',
      type: (rel.type || 'issue').toLowerCase(),
      label: `${rel.key}: ${rel.summary}`,
      weight: rel.type === 'Epic' ? 16 : 14,
      meta: {
        key: rel.key,
        priority: rel.priority || 'Medium',
        team: rel.team || 'Engineering',
        status: rel.status || 'Open'
      }
    });
    const isExplicit = (incident.linkedKeys || []).includes(rel.key);
    addEdge(
      relId,
      incidentNodeId,
      rel.type === 'Epic' ? 'SCOPES_CHANGE_FOR' : 'CORRELATES_WITH',
      computeLinkConfidence({ explicitKeyReference: isExplicit, sharedServiceTag: true }),
      `Jira issue link ${rel.key} -> ${incident.key}`
    );
  }

  // 2. Services & downstream dependency graph
  const serviceMap = new Map();
  for (const svc of bundle.services || []) {
    const svcId = `service:${svc.name}`;
    serviceMap.set(svc.name, svc);
    const tierWeight = svc.tier === 'tier-0' ? 28 : svc.tier === 'tier-1' ? 18 : 10;
    addNode({
      id: svcId,
      product: 'topology',
      type: 'service',
      label: svc.name,
      weight: tierWeight,
      meta: {
        tier: svc.tier || 'tier-2',
        team: svc.team || 'Platform',
        sloTarget: svc.sloTarget || '99.9%',
        errorBudgetBurnRate: Number(svc.errorBudgetBurnRate || 0)
      }
    });
  }

  // Causal propagation direction: upstream provider -> downstream consumer
  for (const svc of bundle.services || []) {
    const consumerId = `service:${svc.name}`;
    for (const upstreamName of svc.dependsOn || []) {
      const upstreamId = `service:${upstreamName}`;
      if (!nodesMap.has(upstreamId)) {
        addNode({
          id: upstreamId,
          product: 'topology',
          type: 'service',
          label: upstreamName,
          weight: 12,
          meta: { tier: 'tier-2', team: 'Unknown', sloTarget: '99.5%', errorBudgetBurnRate: 0 }
        });
      }
      addEdge(
        upstreamId,
        consumerId,
        'PROPAGATES_IMPACT_TO',
        computeLinkConfidence({ declaredServiceDependency: true, sharedServiceTag: true }),
        `${svc.name} depends on ${upstreamName}`
      );
    }
  }

  // 3. Bitbucket PRs, changed files, and migrations
  const changedFileSet = new Set();
  const prNodeIds = [];
  for (const pr of bundle.bitbucket?.pullRequests || []) {
    const prId = `pr:${pr.id}`;
    prNodeIds.push(prId);
    const hrs = hoursBetween(bundle.createdAt, pr.mergedAt);
    addNode({
      id: prId,
      product: 'bitbucket',
      type: 'pull_request',
      label: `${pr.id}: ${pr.title}`,
      weight: 22,
      meta: {
        repo: pr.repo,
        commitSha: pr.commitSha,
        previousReleaseTag: pr.previousReleaseTag,
        currentReleaseTag: pr.currentReleaseTag,
        mergedAt: pr.mergedAt,
        service: pr.service
      }
    });

    const explicitToIncident = (pr.linkedKeys || []).includes(incident.key);
    addEdge(
      prId,
      incidentNodeId,
      'TRIGGERED_CANDIDATE',
      computeLinkConfidence({
        explicitKeyReference: explicitToIncident,
        commitOrPrLink: true,
        hoursApart: hrs
      }),
      `PR ${pr.id} merged ${hrs !== null ? `${hrs.toFixed(1)}h` : 'shortly'} before ${incident.key}`
    );

    if (pr.service && nodesMap.has(`service:${pr.service}`)) {
      addEdge(
        prId,
        `service:${pr.service}`,
        'MODIFIES_SERVICE',
        computeLinkConfidence({ commitOrPrLink: true, sharedServiceTag: true }),
        `PR ${pr.id} deploys to ${pr.service}`
      );
      addEdge(
        incidentNodeId,
        `service:${pr.service}`,
        'IMPACTS_PRIMARY_SERVICE',
        computeLinkConfidence({ explicitKeyReference: true, sharedServiceTag: true }),
        `Incident ${incident.key} affects ${pr.service}`
      );
    }

    for (const key of pr.linkedKeys || []) {
      if (key !== incident.key && nodesMap.has(`jira:${key}`)) {
        addEdge(
          `jira:${key}`,
          prId,
          'IMPLEMENTED_BY',
          computeLinkConfidence({ explicitKeyReference: true, commitOrPrLink: true }),
          `Jira ${key} referenced in ${pr.id}`
        );
      }
    }

    for (const file of pr.files || []) {
      changedFileSet.add(file.path);
      const fileId = `file:${file.path}`;
      const isHotspot = (file.historicalIncidents || 0) >= 2;
      addNode({
        id: fileId,
        product: 'bitbucket',
        type: isHotspot ? 'hotspot_file' : 'changed_file',
        label: file.path,
        weight: isHotspot ? 20 : 10,
        meta: {
          additions: file.additions || 0,
          deletions: file.deletions || 0,
          historicalIncidents: file.historicalIncidents || 0,
          churn30d: file.churn30d || 0
        }
      });
      addEdge(
        prId,
        fileId,
        'TOUCHES_FILE',
        computeLinkConfidence({ commitOrPrLink: true }),
        `${file.path} (+${file.additions || 0}/-${file.deletions || 0})`
      );
      if (pr.service && nodesMap.has(`service:${pr.service}`)) {
        addEdge(
          fileId,
          `service:${pr.service}`,
          'BELONGS_TO_SERVICE',
          computeLinkConfidence({ sharedServiceTag: true, historicalHotspotMatch: isHotspot }),
          `File in ${pr.service}`
        );
      }
    }
  }

  // 4. Confluence Runbooks, Postmortems, and ADRs
  for (const doc of bundle.confluence || []) {
    if (!includeClosedLinks && doc.type === 'postmortem') continue;
    const docId = `confluence:${doc.id}`;
    addNode({
      id: docId,
      product: 'confluence',
      type: doc.type || 'page',
      label: `${doc.id}: ${doc.title}`,
      weight: doc.type === 'runbook' ? 16 : 14,
      meta: {
        space: doc.space || 'ENG',
        docType: doc.type || 'page',
        updatedAt: doc.updatedAt,
        keyGuidance: doc.keyGuidance || ''
      }
    });

    const refsIncident = (doc.referencedKeys || []).includes(incident.key);
    const hotspotOverlap = (doc.hotspotFiles || []).filter((f) => changedFileSet.has(f));

    if (refsIncident || hotspotOverlap.length > 0) {
      addEdge(
        docId,
        incidentNodeId,
        doc.type === 'runbook' ? 'GUIDES_MITIGATION_FOR' : 'PROVIDES_HISTORICAL_PRECEDENT',
        computeLinkConfidence({
          explicitKeyReference: refsIncident,
          historicalHotspotMatch: hotspotOverlap.length > 0,
          sharedServiceTag: (doc.services || []).length > 0
        }),
        hotspotOverlap.length > 0
          ? `Shared hotspot files: ${hotspotOverlap.join(', ')}`
          : `Confluence ${doc.type} references ${incident.key}`
      );
    }

    for (const f of hotspotOverlap) {
      addEdge(
        docId,
        `file:${f}`,
        'FLAGS_HOTSPOT_FILE',
        computeLinkConfidence({ historicalHotspotMatch: true, sharedServiceTag: true }),
        `Historical postmortem ${doc.id} flagged ${f}`
      );
    }

    for (const svcName of doc.services || []) {
      const svcId = `service:${svcName}`;
      if (nodesMap.has(svcId)) {
        addEdge(
          docId,
          svcId,
          'DOCUMENTS_SERVICE',
          computeLinkConfidence({ sharedServiceTag: true, explicitKeyReference: refsIncident }),
          `Confluence ${doc.id} covers ${svcName}`
        );
      }
    }
  }

  const nodes = [...nodesMap.values()].sort((a, b) => a.id.localeCompare(b.id));
  const edges = [...edgesMap.values()].sort((a, b) => a.id.localeCompare(b.id));

  const cycleReport = detectCycles(nodes, edges);
  const startSeeds = prNodeIds.length > 0 ? [...prNodeIds, incidentNodeId] : [incidentNodeId];
  const criticalPaths = computeCriticalPaths(nodes, edges, cycleReport.breakerEdgeIds, startSeeds);

  // Per-node centrality & reachability
  const inDeg = new Map(nodes.map((n) => [n.id, 0]));
  const outDeg = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of edges) {
    outDeg.set(e.from, (outDeg.get(e.from) || 0) + 1);
    inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
  }
  const nodeCentrality = nodes
    .map((n) => ({
      id: n.id,
      product: n.product,
      type: n.type,
      inDegree: inDeg.get(n.id) || 0,
      outDegree: outDeg.get(n.id) || 0,
      degree: (inDeg.get(n.id) || 0) + (outDeg.get(n.id) || 0)
    }))
    .sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id));

  const counts = {
    jira: nodes.filter((n) => n.product === 'jira').length,
    confluence: nodes.filter((n) => n.product === 'confluence').length,
    bitbucket: nodes.filter((n) => n.product === 'bitbucket').length,
    services: nodes.filter((n) => n.product === 'topology').length
  };

  const meanConfidence =
    edges.length > 0
      ? Number((edges.reduce((s, e) => s + e.confidence, 0) / edges.length).toFixed(2))
      : 0;

  const pillarsPresent = [
    counts.jira > 0,
    counts.confluence > 0,
    counts.bitbucket > 0,
    counts.services > 0
  ].filter(Boolean).length;

  const contextCompletenessScore = Math.round((pillarsPresent / 4) * 70 + meanConfidence * 30);

  return {
    issueKey: incident.key,
    rootNodeId: incidentNodeId,
    nodes,
    edges,
    cycleReport,
    criticalPaths,
    nodeCentrality,
    summary: {
      nodeCount: nodes.length,
      edgeCount: edges.length,
      counts,
      meanConfidence,
      contextCompletenessScore,
      hasCycles: cycleReport.hasCycles,
      topCriticalPath: criticalPaths[0] || null
    }
  };
}
