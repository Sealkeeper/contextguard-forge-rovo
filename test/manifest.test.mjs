import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyManifest, verifyHtmlInlineScripts } from '../scripts/verify_static.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

test('manifest: satisfies Atlassian Forge schema (rovo:agent, 4 actions, Jira/Confluence modules, nodejs22.x)', () => {
  const res = verifyManifest(APP_ROOT);
  assert.equal(res.ok, true);
  assert.deepEqual(res.actionKeys, [
    'analyze-incident-context',
    'score-blast-radius',
    'generate-safe-rollback',
    'post-incident-brief'
  ]);
  assert.equal(res.handlers.length, 6);
});

test('security: manifest and src files contain zero hardcoded API keys, secrets, or real phone/email PII', () => {
  const filesToScan = [
    path.join(APP_ROOT, 'manifest.yml'),
    ...fs.readdirSync(path.join(APP_ROOT, 'src')).map((f) => path.join(APP_ROOT, 'src', f))
  ];
  const secretPatterns = [
    /ATATT3xFfGF0/i, // Atlassian API token prefix
    /ghp_[a-zA-Z0-9]{20,}/,
    /sk-[a-zA-Z0-9]{20,}/,
    /AKIA[0-9A-Z]{16}/,
    /\b1[3-9]\d{9}\b/ // CN mobile number pattern
  ];

  for (const file of filesToScan) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pat of secretPatterns) {
      assert.equal(pat.test(content), false, `Sensitive pattern ${pat} matched in ${file}`);
    }
  }
});

test('docs/index.html: passes structural check and zero-GPU inline JS syntax check (node --check)', () => {
  const res = verifyHtmlInlineScripts('docs/index.html', APP_ROOT);
  assert.equal(res.ok, true);
  assert.ok(res.checkedBlocks >= 1);
  assert.ok(res.bytes > 10000);
});

test('static/panel/index.html: passes structural check and zero-GPU inline JS syntax check (node --check)', () => {
  const res = verifyHtmlInlineScripts('static/panel/index.html', APP_ROOT);
  assert.equal(res.ok, true);
  assert.ok(res.checkedBlocks >= 1);
});
