#!/usr/bin/env node
/**
 * ContextGuard Zero-GPU Pure Node 22 Static Verifier
 *
 * Verifies:
 * 1. `manifest.yml` Atlassian Forge schema compliance (modules, handlers, resources, scopes, runtime)
 * 2. Every handler in `manifest.yml` is genuinely exported by `src/index.mjs`
 * 3. Every resource path & icon referenced in `manifest.yml` exists on disk
 * 4. HTML structure & inline `<script>` syntax validation (`node --check`) for
 *    `docs/index.html` and `static/panel/index.html` with 0 errors and 0 browser launch
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as entryExports from '../src/index.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..');

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`STATIC VERIFY FAILED: ${msg}`);
  }
}

export function verifyManifest(appRoot = APP_ROOT) {
  const manifestPath = path.join(appRoot, 'manifest.yml');
  assert(fs.existsSync(manifestPath), 'manifest.yml missing');
  const raw = fs.readFileSync(manifestPath, 'utf8');

  // Required top-level sections
  for (const section of ['modules:', 'resources:', 'permissions:', 'app:']) {
    assert(raw.includes(section), `manifest.yml missing required section ${section}`);
  }

  // Runtime check
  assert(/runtime:\s*\r?\n\s+name:\s*nodejs22\.x\b/.test(raw), 'app.runtime.name must be nodejs22.x');

  // Module presence checks
  for (const mod of ['rovo:agent:', 'action:', 'jira:issuePanel:', 'confluence:contentBylineItem:', 'function:']) {
    assert(raw.includes(mod), `manifest.yml missing module ${mod}`);
  }

  // Extract defined action keys
  const actionBlockMatch = raw.match(/\n  action:\r?\n([\s\S]*?)\n  jira:issuePanel:/);
  assert(actionBlockMatch, 'Could not isolate action module block');
  const actionKeys = [...actionBlockMatch[1].matchAll(/(?:^|\n)    - key:\s*([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
  assert(actionKeys.length >= 4, `Expected >=4 action modules, found ${actionKeys.length}`);

  // Validate actionVerb values
  const allowedVerbs = new Set(['GET', 'CREATE', 'UPDATE', 'DELETE', 'TRIGGER']);
  const verbs = [...actionBlockMatch[1].matchAll(/actionVerb:\s*([A-Z]+)/g)].map((m) => m[1]);
  assert(verbs.length === actionKeys.length, 'Every action must specify actionVerb');
  for (const v of verbs) {
    assert(allowedVerbs.has(v), `Invalid actionVerb "${v}"`);
  }

  // Verify rovo:agent references valid action keys
  const agentBlockMatch = raw.match(/rovo:agent:\r?\n([\s\S]*?)\n  action:/);
  assert(agentBlockMatch, 'Could not isolate rovo:agent block');
  const referencedActions = [...agentBlockMatch[1].matchAll(/(?:^|\n)        -\s*([a-zA-Z0-9_-]+)/g)]
    .map((m) => m[1])
    .filter((k) => actionKeys.includes(k));
  assert(referencedActions.length === actionKeys.length, 'rovo:agent must reference all defined actions');

  // Verify every function handler exists in src/index.mjs
  const fnBlockMatch = raw.match(/\n  function:\r?\n([\s\S]*?)\nresources:/);
  assert(fnBlockMatch, 'Could not isolate function block');
  const handlers = [...fnBlockMatch[1].matchAll(/handler:\s*index\.([a-zA-Z0-9_]+)/g)].map((m) => m[1]);
  assert(handlers.length >= 6, `Expected >=6 Forge function handlers, found ${handlers.length}`);
  for (const h of handlers) {
    assert(typeof entryExports[h] === 'function', `Handler index.${h} is not exported as a function from src/index.mjs`);
  }

  // Verify resources paths & icons exist
  const resPaths = [...raw.matchAll(/\n    path:\s*([^\r\n]+)/g)].map((m) => m[1].trim());
  assert(resPaths.length >= 1, 'At least one resource path must be defined');
  for (const rel of resPaths) {
    const abs = path.join(appRoot, rel);
    assert(fs.existsSync(abs), `Resource path does not exist: ${rel}`);
  }
  const iconRefs = [...raw.matchAll(/icon:\s*resource:([a-zA-Z0-9_-]+);([^\r\n]+)/g)];
  for (const [, , file] of iconRefs) {
    const iconAbs = path.join(appRoot, resPaths[0], file.trim());
    assert(fs.existsSync(iconAbs), `Referenced icon missing: ${file}`);
  }

  // Verify minimal required scopes
  for (const scope of ['read:jira-work', 'write:jira-work', 'read:confluence-content.summary']) {
    assert(raw.includes(scope), `Missing expected permission scope: ${scope}`);
  }

  return {
    ok: true,
    actionKeys,
    handlers,
    resourcePaths: resPaths
  };
}

export function verifyHtmlInlineScripts(relHtmlPath, appRoot = APP_ROOT) {
  const fullPath = path.join(appRoot, relHtmlPath);
  assert(fs.existsSync(fullPath), `HTML file missing: ${relHtmlPath}`);
  const html = fs.readFileSync(fullPath, 'utf8');

  assert(/<!DOCTYPE html>/i.test(html), `${relHtmlPath} missing <!DOCTYPE html>`);
  assert(/<html[\s>]/i.test(html) && /<\/html>/i.test(html), `${relHtmlPath} unbalanced <html>`);
  assert(/<body[\s>]/i.test(html) && /<\/body>/i.test(html), `${relHtmlPath} unbalanced <body>`);

  const scriptMatches = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
  assert(scriptMatches.length >= 1, `${relHtmlPath} expected at least one inline <script> block`);

  let checkedBlocks = 0;
  for (let i = 0; i < scriptMatches.length; i++) {
    const code = scriptMatches[i][1].trim();
    if (!code) continue;
    const tmpFile = path.join(
      os.tmpdir(),
      `contextguard_check_${process.pid}_${Date.now()}_${i}.mjs`
    );
    try {
      fs.writeFileSync(tmpFile, code, 'utf8');
      execFileSync(process.execPath, ['--check', tmpFile], { stdio: 'pipe' });
      checkedBlocks++;
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  }

  return { ok: true, file: relHtmlPath, checkedBlocks, bytes: Buffer.byteLength(html, 'utf8') };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const manifestRes = verifyManifest();
  const docsRes = verifyHtmlInlineScripts('docs/index.html');
  const demoRes = verifyHtmlInlineScripts('docs/demo.html');
  const panelRes = verifyHtmlInlineScripts('static/panel/index.html');
  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        manifest: manifestRes,
        htmlChecks: [docsRes, demoRes, panelRes]
      },
      null,
      2
    )
  );
}
