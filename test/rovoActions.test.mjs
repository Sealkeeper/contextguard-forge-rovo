import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateIssueKey,
  validateEnvironment,
  handleAnalyzeIncidentContext,
  handleScoreBlastRadius,
  handleGenerateSafeRollback,
  handlePostIncidentBrief,
  handleJiraPanelResolve,
  handleConfluenceBylineResolve
} from '../src/rovoActions.mjs';
import {
  rovoAnalyzeContext,
  rovoScoreBlastRadius,
  rovoGenerateSafeRollback,
  rovoPostIncidentBrief,
  jiraPanelResolver,
  confluenceBylineResolver
} from '../src/index.mjs';

test('rovoActions: input validation rejects empty/malformed issueKey and invalid environment', () => {
  assert.equal(validateIssueKey('').valid, false);
  assert.equal(validateIssueKey('not-a-key').valid, false);
  assert.equal(validateIssueKey('123-456').valid, false);
  assert.equal(validateIssueKey('pay-4821').issueKey, 'PAY-4821');

  assert.equal(validateEnvironment('production').valid, true);
  assert.equal(validateEnvironment('').environment, 'production');
  assert.equal(validateEnvironment('invalid-env').valid, false);
});

test('rovoActions: rejects bad payload cleanly without throwing', async () => {
  const badKeyRes = await handleAnalyzeIncidentContext({ issueKey: 'bad key!' });
  assert.equal(badKeyRes.ok, false);
  assert.match(badKeyRes.error, /Invalid Jira issueKey/i);

  const badEnvRes = await handleScoreBlastRadius({ issueKey: 'PAY-4821', environment: 'mars' });
  assert.equal(badEnvRes.ok, false);
  assert.match(badEnvRes.error, /Invalid environment/i);

  const missingRes = await handleGenerateSafeRollback({ issueKey: 'NOPE-9999' });
  assert.equal(missingRes.ok, false);
  assert.ok(Array.isArray(missingRes.availableDemoKeys));
});

test('rovoActions: supports live Atlassian REST client ingestion & Jira comment posting', async () => {
  let postedArgs = null;
  const mockAtlassianClient = {
    async getJiraIssue(key) {
      return {
        key,
        fields: {
          summary: 'Live billing webhook latency regression',
          priority: { name: 'Highest' },
          status: { name: 'Investigating' },
          labels: ['billing', 'svc:billing-webhooks'],
          issuetype: { name: 'Incident' },
          project: { name: 'Billing Platform' },
          created: '2026-12-14T09:00:00Z',
          issuelinks: [
            {
              outwardIssue: {
                key: 'BIL-100',
                fields: { summary: 'Webhook retry worker v3', issuetype: { name: 'Epic' }, priority: { name: 'High' }, status: { name: 'In Progress' } }
              }
            }
          ]
        }
      };
    },
    async searchConfluence() {
      return [{ id: '991234', title: 'Billing Webhooks Circuit Breaker Runbook', space: { key: 'BILOPS' }, excerpt: 'Pause worker pool before rollback.' }];
    },
    async postJiraComment(key, adfBody) {
      postedArgs = { key, adfBody };
      return { id: 'comment-7788' };
    }
  };

  const ctx = await handleAnalyzeIncidentContext({ issueKey: 'BIL-501' }, {}, { atlassianClient: mockAtlassianClient });
  assert.equal(ctx.ok, true);
  assert.equal(ctx.dataSource, 'atlassian-rest-live');
  assert.ok(ctx.nodes.some((n) => n.id === 'jira:BIL-100'));
  assert.ok(ctx.nodes.some((n) => n.id === 'confluence:991234'));

  const post = await handlePostIncidentBrief({ issueKey: 'BIL-501' }, {}, { atlassianClient: mockAtlassianClient });
  assert.equal(post.ok, true);
  assert.equal(post.postedToJira, true);
  assert.equal(post.commentId, 'comment-7788');
  assert.equal(postedArgs.key, 'BIL-501');
  assert.equal(postedArgs.adfBody.body.type, 'doc');
  assert.equal(postedArgs.adfBody.body.version, 1);
});

test('rovoActions: offline handlePostIncidentBrief returns valid Jira ADF dry-run payload', async () => {
  const res = await handlePostIncidentBrief({ issueKey: 'PAY-4821', includeRollbackCommands: true });
  assert.equal(res.ok, true);
  assert.equal(res.dryRun, true);
  assert.equal(res.adfPayload.body.type, 'doc');
  assert.equal(res.adfPayload.body.version, 1);
  assert.ok(res.adfPayload.body.content.length >= 5);
});

test('rovoActions: handleJiraPanelResolve handles listScenarios, runFullAnalysis, and postBrief', async () => {
  const list = await handleJiraPanelResolve({ payload: { action: 'listScenarios' } });
  assert.equal(list.ok, true);
  assert.equal(list.scenarios.length, 3);

  const analysis = await handleJiraPanelResolve({
    payload: { action: 'runFullAnalysis', issueKey: 'INV-2194' }
  });
  assert.equal(analysis.ok, true);
  assert.equal(analysis.module, 'jira:issuePanel');
  assert.equal(analysis.blastRadius.tier, 'CRITICAL');
  assert.equal(analysis.rollbackPlan.automatedRollbackAllowed, false);

  const brief = await handleJiraPanelResolve({ payload: { action: 'postBrief', issueKey: 'GW-7703' } });
  assert.equal(brief.ok, true);
  assert.equal(brief.action, 'post-incident-brief');
});

test('rovoActions: handleConfluenceBylineResolve maps Confluence pages back to linked Jira incidents', async () => {
  const res = await handleConfluenceBylineResolve({ payload: { contentId: 'CONF-91044' } });
  assert.equal(res.ok, true);
  assert.equal(res.module, 'confluence:contentBylineItem');
  assert.equal(res.linkedIncidentCount, 1);
  assert.equal(res.linkages[0].linkedIssueKey, 'INV-2194');
  assert.equal(res.linkages[0].automatedRollbackAllowed, false);
});

test('index.mjs: all 6 exported Forge manifest handlers invoke cleanly', async () => {
  const r1 = await rovoAnalyzeContext({ issueKey: 'PAY-4821' }, {});
  const r2 = await rovoScoreBlastRadius({ issueKey: 'PAY-4821' }, {});
  const r3 = await rovoGenerateSafeRollback({ issueKey: 'PAY-4821' }, {});
  const r4 = await rovoPostIncidentBrief({ issueKey: 'PAY-4821' }, {});
  const r5 = await jiraPanelResolver({ context: { extension: { issue: { key: 'GW-7703' } } } });
  const r6 = await confluenceBylineResolver({ context: { extension: { content: { id: 'CONF-88201' } } } });

  for (const res of [r1, r2, r3, r4, r5, r6]) {
    assert.equal(res.ok, true);
  }
  assert.equal(r6.linkages[0].linkedIssueKey, 'PAY-4821');
});
