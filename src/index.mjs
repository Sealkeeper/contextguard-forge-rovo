/**
 * ContextGuard Atlassian Forge Handler Entry Point
 *
 * Exports every handler referenced in `manifest.yml` (`modules.function[].handler`):
 * - index.rovoAnalyzeContext
 * - index.rovoScoreBlastRadius
 * - index.rovoGenerateSafeRollback
 * - index.rovoPostIncidentBrief
 * - index.jiraPanelResolver
 * - index.confluenceBylineResolver
 */

import {
  handleAnalyzeIncidentContext,
  handleScoreBlastRadius,
  handleGenerateSafeRollback,
  handlePostIncidentBrief,
  handleJiraPanelResolve,
  handleConfluenceBylineResolve
} from './rovoActions.mjs';

export async function rovoAnalyzeContext(payload, context) {
  return handleAnalyzeIncidentContext(payload, context);
}

export async function rovoScoreBlastRadius(payload, context) {
  return handleScoreBlastRadius(payload, context);
}

export async function rovoGenerateSafeRollback(payload, context) {
  return handleGenerateSafeRollback(payload, context);
}

export async function rovoPostIncidentBrief(payload, context) {
  return handlePostIncidentBrief(payload, context);
}

export async function jiraPanelResolver(request) {
  return handleJiraPanelResolve(request);
}

export async function confluenceBylineResolver(request) {
  return handleConfluenceBylineResolve(request);
}

export { buildContextGraph, detectCycles, computeCriticalPaths, computeLinkConfidence } from './contextGraph.mjs';
export { scoreBlastRadius, analyzeMigrationSafety } from './blastRadius.mjs';
export { generateSafeRollbackPlan, formatRollbackRunbookMarkdown } from './rollbackPlanner.mjs';
export { INCIDENT_DATASETS, getIncidentDataset, listDatasetKeys } from './datasets.mjs';
