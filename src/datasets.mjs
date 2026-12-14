/**
 * Synthetic high-fidelity enterprise incident datasets for ContextGuard.
 * Zero PII, zero real company names, zero hardcoded credentials.
 * Mirrors real Atlassian Jira + Confluence + Bitbucket + Service Graph payloads.
 */

export const INCIDENT_DATASETS = {
  'PAY-4821': {
    id: 'PAY-4821',
    title: 'Checkout payment authorization p99 latency spike (>8.4s) after retry-pool tuning',
    severity: 'SEV-1',
    status: 'Investigating',
    environment: 'production',
    createdAt: '2026-12-14T06:15:00Z',
    jira: {
      incident: {
        key: 'PAY-4821',
        type: 'Incident',
        summary: 'Payment gateway timeout storm following PR #1842 deployment',
        priority: 'Highest',
        team: 'Payments Core',
        labels: ['payments', 'timeout', 'sev-1', 'release-regression'],
        linkedKeys: ['PAY-4500', 'CHK-912']
      },
      relatedIssues: [
        {
          key: 'PAY-4500',
          type: 'Epic',
          summary: 'Adaptive retry & connection pool resilience Q4',
          priority: 'High',
          team: 'Payments Core',
          status: 'In Progress'
        },
        {
          key: 'CHK-912',
          type: 'Bug',
          summary: 'Elevated 504 gateway timeouts on international card captures',
          priority: 'High',
          team: 'Checkout Experience',
          status: 'Open'
        }
      ]
    },
    confluence: [
      {
        id: 'CONF-88201',
        space: 'PAYOPS',
        type: 'runbook',
        title: 'Payments Gateway Circuit Breaker & Pool Drain Runbook',
        updatedAt: '2026-12-10T14:20:00Z',
        referencedKeys: ['PAY-4500', 'PAY-4821'],
        services: ['payments-gateway', 'checkout-orchestrator'],
        keyGuidance: 'Disable ff.payments.adaptive_retry_v2 before recycling pods to avoid retry amplification storms.'
      },
      {
        id: 'CONF-74109',
        space: 'SRE',
        type: 'postmortem',
        title: 'Postmortem PM-2026-09: Connection Pool Exhaustion Under Retries',
        updatedAt: '2026-09-22T18:00:00Z',
        referencedKeys: ['PAY-4500'],
        services: ['payments-gateway', 'billing-ledger'],
        hotspotFiles: ['src/payments/gateway_pool.ts', 'src/payments/retry_policy.ts'],
        keyGuidance: 'Retry fan-out >3x without jitter saturates upstream acquirer sockets within 90 seconds.'
      },
      {
        id: 'CONF-69004',
        space: 'ARCH',
        type: 'adr',
        title: 'ADR-041: Bounded Timeout Budgets Across Checkout Mesh',
        updatedAt: '2026-08-11T10:00:00Z',
        referencedKeys: ['PAY-4500'],
        services: ['payments-gateway', 'checkout-orchestrator', 'order-fulfillment'],
        keyGuidance: 'Total downstream timeout sum must remain strictly below 3500ms.'
      }
    ],
    bitbucket: {
      pullRequests: [
        {
          id: 'BB-1842',
          repo: 'acme-cloud/payments-gateway',
          title: 'feat(payments): increase adaptive retry budget & shrink idle pool TTL',
          commitSha: 'a91f4c28d7e1',
          previousReleaseTag: 'v2.41.3',
          currentReleaseTag: 'v2.42.0',
          mergedAt: '2026-12-14T05:48:00Z',
          authorRole: 'Staff Backend Engineer',
          linkedKeys: ['PAY-4500', 'PAY-4821'],
          service: 'payments-gateway',
          files: [
            {
              path: 'src/payments/gateway_pool.ts',
              additions: 142,
              deletions: 68,
              historicalIncidents: 4,
              churn30d: 11
            },
            {
              path: 'src/payments/retry_policy.ts',
              additions: 96,
              deletions: 24,
              historicalIncidents: 3,
              churn30d: 9
            },
            {
              path: 'config/feature_flags.yaml',
              additions: 14,
              deletions: 2,
              historicalIncidents: 1,
              churn30d: 4
            }
          ],
          migrations: [
            {
              file: 'migrations/20261214_add_retry_budget_col.sql',
              sql: 'ALTER TABLE payment_attempts ADD COLUMN retry_budget_ms INTEGER NULL;'
            }
          ]
        }
      ]
    },
    featureFlags: [
      {
        key: 'ff.payments.adaptive_retry_v2',
        currentState: 'enabled (100%)',
        safeFallbackState: 'disabled (0%)',
        toggleCommand: 'flags-cli set ff.payments.adaptive_retry_v2 --env=production --rollout=0 --reason="PAY-4821 containment"'
      }
    ],
    deployment: {
      platform: 'kubernetes',
      namespace: 'payments-prod',
      deploymentName: 'payments-gateway',
      healthEndpoint: 'https://payments-gateway.internal.example/healthz/ready',
      metricsQuery: 'sum(rate(http_requests_total{service="payments-gateway",status=~"5.."}[2m])) / sum(rate(http_requests_total{service="payments-gateway"}[2m]))'
    },
    services: [
      {
        name: 'payments-gateway',
        tier: 'tier-0',
        team: 'Payments Core',
        sloTarget: '99.99%',
        errorBudgetBurnRate: 14.2,
        dependsOn: []
      },
      {
        name: 'checkout-orchestrator',
        tier: 'tier-0',
        team: 'Checkout Experience',
        sloTarget: '99.95%',
        errorBudgetBurnRate: 9.8,
        dependsOn: ['payments-gateway']
      },
      {
        name: 'billing-ledger',
        tier: 'tier-1',
        team: 'Finance Engineering',
        sloTarget: '99.9%',
        errorBudgetBurnRate: 4.5,
        dependsOn: ['payments-gateway']
      },
      {
        name: 'order-fulfillment',
        tier: 'tier-1',
        team: 'Fulfillment Platform',
        sloTarget: '99.9%',
        errorBudgetBurnRate: 3.1,
        dependsOn: ['checkout-orchestrator']
      }
    ]
  },

  'INV-2194': {
    id: 'INV-2194',
    title: 'Inventory write lock contention & destructive legacy SKU column drop',
    severity: 'SEV-1',
    status: 'Critical - Rollback Gated',
    environment: 'production',
    createdAt: '2026-12-14T07:40:00Z',
    jira: {
      incident: {
        key: 'INV-2194',
        type: 'Incident',
        summary: 'PostgreSQL lock wait timeout across inventory_stock after partition cutover PR #934',
        priority: 'Highest',
        team: 'Inventory Platform',
        labels: ['database', 'migration', 'lock-contention', 'sev-1'],
        linkedKeys: ['INV-2010', 'OMS-418']
      },
      relatedIssues: [
        {
          key: 'INV-2010',
          type: 'Epic',
          summary: 'SKU Partition v2 cutover & legacy column retirement',
          priority: 'High',
          team: 'Inventory Platform',
          status: 'In Progress'
        },
        {
          key: 'OMS-418',
          type: 'Incident',
          summary: 'Order reservation queue backlog exceeding 42,000 pending jobs',
          priority: 'Highest',
          team: 'Order Management',
          status: 'Open'
        }
      ]
    },
    confluence: [
      {
        id: 'CONF-91044',
        space: 'DATAENG',
        type: 'runbook',
        title: 'Zero-Downtime PostgreSQL Expand-Contract Migration Standard',
        updatedAt: '2026-11-29T12:00:00Z',
        referencedKeys: ['INV-2010', 'INV-2194'],
        services: ['inventory-ledger', 'order-management'],
        keyGuidance: 'Never execute DROP COLUMN in the same release as application code cutover; use dual-write shadow columns.'
      },
      {
        id: 'CONF-65312',
        space: 'SRE',
        type: 'postmortem',
        title: 'Postmortem PM-2025-11: AccessExclusiveLock Outage During Index Rebuild',
        updatedAt: '2025-11-18T16:30:00Z',
        referencedKeys: ['INV-2010'],
        services: ['inventory-ledger', 'warehouse-dispatch'],
        hotspotFiles: ['src/inventory/stock_lock_manager.ts', 'migrations/schema_registry.sql'],
        keyGuidance: 'Non-concurrent index drops and column drops block concurrent reservation readers.'
      }
    ],
    bitbucket: {
      pullRequests: [
        {
          id: 'BB-934',
          repo: 'acme-cloud/inventory-ledger',
          title: 'chore(db): drop legacy_sku_code column and rebuild primary stock index',
          commitSha: 'd44e8b1039aa',
          previousReleaseTag: 'v4.18.2',
          currentReleaseTag: 'v4.19.0',
          mergedAt: '2026-12-14T07:22:00Z',
          authorRole: 'Principal Data Engineer',
          linkedKeys: ['INV-2010', 'INV-2194'],
          service: 'inventory-ledger',
          files: [
            {
              path: 'src/inventory/stock_lock_manager.ts',
              additions: 185,
              deletions: 112,
              historicalIncidents: 5,
              churn30d: 14
            },
            {
              path: 'migrations/20261214_drop_legacy_sku_idx.sql',
              additions: 28,
              deletions: 6,
              historicalIncidents: 2,
              churn30d: 6
            },
            {
              path: 'src/inventory/reservation_sync.ts',
              additions: 64,
              deletions: 31,
              historicalIncidents: 2,
              churn30d: 8
            }
          ],
          migrations: [
            {
              file: 'migrations/20261214_drop_legacy_sku_idx.sql',
              sql: [
                'ALTER TABLE inventory_stock DROP COLUMN legacy_sku_code;',
                'DROP INDEX idx_inventory_stock_sku_v1;',
                'CREATE INDEX idx_inventory_stock_partition_v2 ON inventory_stock (warehouse_id, partition_sku);'
              ].join('\n')
            }
          ]
        }
      ]
    },
    featureFlags: [
      {
        key: 'ff.inventory.v2_partition_read',
        currentState: 'enabled (100%)',
        safeFallbackState: 'disabled (0%)',
        toggleCommand: 'flags-cli set ff.inventory.v2_partition_read --env=production --rollout=0 --reason="INV-2194 lock containment"'
      }
    ],
    deployment: {
      platform: 'kubernetes',
      namespace: 'inventory-prod',
      deploymentName: 'inventory-ledger',
      healthEndpoint: 'https://inventory-ledger.internal.example/healthz/db',
      metricsQuery: 'pg_stat_activity_blocked_queries{db="inventory_prod"}'
    },
    services: [
      {
        name: 'inventory-ledger',
        tier: 'tier-0',
        team: 'Inventory Platform',
        sloTarget: '99.99%',
        errorBudgetBurnRate: 18.5,
        dependsOn: ['reservation-sync']
      },
      {
        name: 'order-management',
        tier: 'tier-0',
        team: 'Order Management',
        sloTarget: '99.95%',
        errorBudgetBurnRate: 12.1,
        dependsOn: ['inventory-ledger']
      },
      {
        name: 'reservation-sync',
        tier: 'tier-1',
        team: 'Order Management',
        sloTarget: '99.9%',
        errorBudgetBurnRate: 10.4,
        dependsOn: ['order-management']
      },
      {
        name: 'warehouse-dispatch',
        tier: 'tier-1',
        team: 'Logistics Ops',
        sloTarget: '99.9%',
        errorBudgetBurnRate: 6.2,
        dependsOn: ['order-management']
      },
      {
        name: 'catalog-search',
        tier: 'tier-2',
        team: 'Discovery Team',
        sloTarget: '99.5%',
        errorBudgetBurnRate: 2.3,
        dependsOn: ['inventory-ledger']
      }
    ]
  },

  'GW-7703': {
    id: 'GW-7703',
    title: 'Edge API Gateway 401 surge due to strict JWT audience claim drift',
    severity: 'SEV-2',
    status: 'Mitigating',
    environment: 'production',
    createdAt: '2026-12-14T08:05:00Z',
    jira: {
      incident: {
        key: 'GW-7703',
        type: 'Incident',
        summary: 'Partner webhook & mobile BFF requests rejected with HTTP 401 after JWKS policy change',
        priority: 'High',
        team: 'Edge Security',
        labels: ['auth', 'jwt', 'api-gateway', 'sev-2'],
        linkedKeys: ['SEC-1204']
      },
      relatedIssues: [
        {
          key: 'SEC-1204',
          type: 'Epic',
          summary: 'Enforce strict OAuth2 audience validation across edge gateways',
          priority: 'High',
          team: 'Edge Security',
          status: 'In Progress'
        }
      ]
    },
    confluence: [
      {
        id: 'CONF-99210',
        space: 'SECOPS',
        type: 'runbook',
        title: 'Edge JWT Key Rotation & Audience Compatibility Rollback SOP',
        updatedAt: '2026-12-05T09:15:00Z',
        referencedKeys: ['SEC-1204', 'GW-7703'],
        services: ['edge-api-gateway', 'partner-webhook-relay'],
        keyGuidance: 'Switch ff.gateway.strict_aud_enforcement to shadow-log mode while legacy partners rotate issuer claims.'
      },
      {
        id: 'CONF-81502',
        space: 'ARCH',
        type: 'adr',
        title: 'ADR-058: Dual-Audience Grace Period for External OAuth Clients',
        updatedAt: '2026-10-19T11:30:00Z',
        referencedKeys: ['SEC-1204'],
        services: ['edge-api-gateway', 'mobile-bff'],
        hotspotFiles: ['src/gateway/jwks_verifier.ts'],
        keyGuidance: 'Strict audience enforcement requires 14-day audit-only telemetry before hard reject.'
      }
    ],
    bitbucket: {
      pullRequests: [
        {
          id: 'BB-3109',
          repo: 'acme-cloud/edge-api-gateway',
          title: 'fix(auth): enforce single canonical aud claim on bearer tokens',
          commitSha: '7c3b2e91f004',
          previousReleaseTag: 'v3.12.7',
          currentReleaseTag: 'v3.13.0',
          mergedAt: '2026-12-14T07:54:00Z',
          authorRole: 'Security Platform Engineer',
          linkedKeys: ['SEC-1204', 'GW-7703'],
          service: 'edge-api-gateway',
          files: [
            {
              path: 'src/gateway/jwks_verifier.ts',
              additions: 52,
              deletions: 19,
              historicalIncidents: 2,
              churn30d: 7
            },
            {
              path: 'src/gateway/audience_policy.ts',
              additions: 38,
              deletions: 11,
              historicalIncidents: 1,
              churn30d: 5
            },
            {
              path: 'deploy/helm/values-prod.yaml',
              additions: 6,
              deletions: 2,
              historicalIncidents: 0,
              churn30d: 3
            }
          ],
          migrations: []
        }
      ]
    },
    featureFlags: [
      {
        key: 'ff.gateway.strict_aud_enforcement',
        currentState: 'enforce',
        safeFallbackState: 'audit-only',
        toggleCommand: 'flags-cli set ff.gateway.strict_aud_enforcement --env=production --variant=audit-only --reason="GW-7703 partner auth recovery"'
      }
    ],
    deployment: {
      platform: 'helm',
      namespace: 'edge-prod',
      deploymentName: 'edge-api-gateway',
      healthEndpoint: 'https://edge-api-gateway.internal.example/healthz/jwks',
      metricsQuery: 'sum(rate(gateway_auth_rejections_total{reason="aud_mismatch"}[2m]))'
    },
    services: [
      {
        name: 'edge-api-gateway',
        tier: 'tier-0',
        team: 'Edge Security',
        sloTarget: '99.99%',
        errorBudgetBurnRate: 7.4,
        dependsOn: []
      },
      {
        name: 'partner-webhook-relay',
        tier: 'tier-1',
        team: 'Partner Integrations',
        sloTarget: '99.9%',
        errorBudgetBurnRate: 6.1,
        dependsOn: ['edge-api-gateway']
      },
      {
        name: 'mobile-bff',
        tier: 'tier-1',
        team: 'Mobile Platform',
        sloTarget: '99.95%',
        errorBudgetBurnRate: 4.8,
        dependsOn: ['edge-api-gateway']
      },
      {
        name: 'customer-portal',
        tier: 'tier-2',
        team: 'Web Experience',
        sloTarget: '99.5%',
        errorBudgetBurnRate: 1.9,
        dependsOn: ['edge-api-gateway']
      }
    ]
  }
};

export function listDatasetKeys() {
  return Object.keys(INCIDENT_DATASETS);
}

export function getIncidentDataset(issueKey) {
  if (!issueKey || typeof issueKey !== 'string') {
    return null;
  }
  const normalized = issueKey.trim().toUpperCase();
  const data = INCIDENT_DATASETS[normalized];
  return data ? structuredClone(data) : null;
}
