#!/usr/bin/env node
/**
 * Amend v2 PMax campaign — add the assets we forgot.
 *
 * The v2 campaign was created with:
 *   - 13 headlines  (max is 15 — add 2 more)
 *   - 3  long headlines (max is 5 — add 2 more)
 *   - 4  descriptions   (max is 5 — add 1 more)
 *   - 0  sitelinks     (rec'd ≥4 — add 6)
 *
 * This script:
 *   1. Uploads 5 new text assets
 *   2. Links them to v2's existing asset group
 *   3. Uploads 6 sitelink assets
 *   4. Attaches sitelinks to v2's campaign
 *
 * Idempotent-ish: re-running would create duplicate assets (Google doesn't
 * dedup text assets that have the same content but were uploaded separately).
 * Don't run twice. If you need to, query existing assets first.
 *
 * Usage (from backend/):
 *   node scripts/amend-pmax-v2.mjs              # dry-run
 *   node scripts/amend-pmax-v2.mjs --execute    # actually mutate
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_PATH = join(__dirname, '..', '.dev.vars');

// ─────────────────────────────────────────────────────────────────────────
// CONFIG — IDs from the v2 campaign we already created
// ─────────────────────────────────────────────────────────────────────────

const V2_CAMPAIGN_RN    = 'customers/1216530725/campaigns/23844389706';
const V2_ASSET_GROUP_RN = 'customers/1216530725/assetGroups/6713074545';

// New text assets to add. Filling out to PMax maximums (15/5/5).
const NEW_HEADLINES = [
  'Chrome Extension for AI',
  'Boost Your AI Workflow',
];
const NEW_LONG_HEADLINES = [
  'Capture, search, and reuse your best AI prompts — installs in 30 seconds.',
  'Tired of losing brilliant prompts? Promptory auto-saves them all to your browser.',
];
const NEW_DESCRIPTIONS = [
  'Works silently across ChatGPT, Claude, Gemini, Perplexity, and more.',
];

// Sitelinks — 4+ recommended for PMax. Limits: linkText ≤25, descs ≤35.
const SITELINKS = [
  { linkText: 'Add to Chrome',       description1: 'Install in 30 seconds',  description2: 'Free forever',          finalUrl: 'https://promptory.chat/go' },
  { linkText: 'Works on ChatGPT',    description1: 'Auto-saves prompts',     description2: 'No copy-paste',         finalUrl: 'https://promptory.chat/go' },
  { linkText: 'Search Your Library', description1: 'Find any past prompt',   description2: 'Full-text search',      finalUrl: 'https://promptory.chat/go' },
  { linkText: 'Export Your Data',    description1: 'JSON and CSV exports',   description2: 'Your prompts, your way',finalUrl: 'https://promptory.chat/go' },
  { linkText: 'Side Panel UI',       description1: 'One-click paste',        description2: 'Stays out of the way',  finalUrl: 'https://promptory.chat/go' },
  { linkText: 'For Claude & Gemini', description1: 'All major AI tools',     description2: 'One unified library',   finalUrl: 'https://promptory.chat/go' },
];

// ─────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────

const RED='\x1b[31m', GREEN='\x1b[32m', YELLOW='\x1b[33m', CYAN='\x1b[36m',
      DIM='\x1b[2m', BOLD='\x1b[1m', RESET='\x1b[0m';
const ok = (m) => console.log(`${GREEN}✓${RESET} ${m}`);
const fail = (m, d) => { console.log(`${RED}✗${RESET} ${BOLD}${m}${RESET}`); if (d) console.log(`  ${DIM}${d}${RESET}`); process.exit(1); };
const info = (m) => console.log(`${DIM}  ${m}${RESET}`);
const warn = (m) => console.log(`${YELLOW}⚠${RESET} ${m}`);
const stage = (m) => console.log(`\n${BOLD}${m}${RESET}`);

function parseDotenv(text) {
  const result = {};
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    result[key] = value;
  }
  return result;
}

async function getAccessToken(env) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_ADS_CLIENT_ID,
      client_secret: env.GOOGLE_ADS_CLIENT_SECRET,
      refresh_token: env.GOOGLE_ADS_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }).toString(),
  });
  if (!res.ok) fail(`OAuth refresh failed (HTTP ${res.status})`, await res.text());
  return (await res.json()).access_token;
}

async function mutate(env, token, resource, operations, validateOnly) {
  const res = await fetch(
    `https://googleads.googleapis.com/v20/customers/${env.GOOGLE_ADS_CUSTOMER_ID}/${resource}:mutate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'developer-token': env.GOOGLE_ADS_DEVELOPER_TOKEN,
        'login-customer-id': env.GOOGLE_ADS_LOGIN_CUSTOMER_ID,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ operations, validateOnly }),
    },
  );
  const text = await res.text();
  if (!res.ok) fail(`${resource}:mutate failed (HTTP ${res.status})`, text);
  return JSON.parse(text);
}

function pluckResourceNames(result, env, resourceType, validateOnly, opCount) {
  if (validateOnly) {
    return Array.from({ length: opCount }, (_, i) =>
      `customers/${env.GOOGLE_ADS_CUSTOMER_ID}/${resourceType}/${i + 1}`);
  }
  const results = result.results || [];
  if (results.length !== opCount) throw new Error(`${resourceType}: expected ${opCount} results, got ${results.length}`);
  return results.map((r, i) => {
    if (!r.resourceName) throw new Error(`${resourceType} op[${i}] no resourceName`);
    return r.resourceName;
  });
}

// ─────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes('--execute');
  const dryRun = !execute;

  console.log(`${CYAN}${BOLD}Promptory PMax v2 amendment${RESET}`);
  console.log(`Target campaign:    ${V2_CAMPAIGN_RN}`);
  console.log(`Target asset group: ${V2_ASSET_GROUP_RN}`);
  if (dryRun) console.log(`${YELLOW}DRY-RUN${RESET} — set --execute to mutate.`);
  else console.log(`${RED}${BOLD}EXECUTE${RESET} — will add 5 text assets + 6 sitelinks.`);

  // Local validation of char limits.
  const errors = [];
  for (const h of NEW_HEADLINES) if (h.length > 30) errors.push(`headline "${h}" is ${h.length} chars (max 30)`);
  for (const h of NEW_LONG_HEADLINES) if (h.length > 90) errors.push(`long headline is ${h.length} chars (max 90)`);
  for (const d of NEW_DESCRIPTIONS) if (d.length > 90) errors.push(`description is ${d.length} chars (max 90)`);
  SITELINKS.forEach((s, i) => {
    if (s.linkText.length > 25) errors.push(`sitelink[${i}].linkText: ${s.linkText.length} chars (max 25)`);
    if (s.description1?.length > 35) errors.push(`sitelink[${i}].description1: ${s.description1.length} chars (max 35)`);
    if (s.description2?.length > 35) errors.push(`sitelink[${i}].description2: ${s.description2.length} chars (max 35)`);
  });
  if (errors.length) {
    errors.forEach((e) => console.log(`  ${RED}•${RESET} ${e}`));
    fail('Fix the above and re-run.');
  }
  ok('All char limits validate.');

  const env = parseDotenv(readFileSync(ENV_PATH, 'utf8'));

  stage('Stage 1 — Auth');
  const token = await getAccessToken(env);
  ok('Got access token');

  // ── Stage 2: upload 5 new text assets ────────────────────────────────
  // Independent of existing resources — safe to validate in dry-run.
  stage('Stage 2 — Upload 5 new text assets');
  const newTextSlots = [
    ...NEW_HEADLINES.map((t) => ({ text: t, kind: 'HEADLINE' })),
    ...NEW_LONG_HEADLINES.map((t) => ({ text: t, kind: 'LONG_HEADLINE' })),
    ...NEW_DESCRIPTIONS.map((t) => ({ text: t, kind: 'DESCRIPTION' })),
  ];
  const textOps = newTextSlots.map((s) => ({
    create: { type: 'TEXT', textAsset: { text: s.text } },
  }));
  const textResult = await mutate(env, token, 'assets', textOps, dryRun);
  const textRNs = pluckResourceNames(textResult, env, 'assets', dryRun, textOps.length);
  ok(`${textRNs.length} text assets ${dryRun ? 'would be' : 'were'} uploaded`);
  newTextSlots.forEach((s) => info(`${s.kind.padEnd(14)} "${s.text.slice(0, 60)}${s.text.length > 60 ? '…' : ''}"`));

  // ── Stage 4: upload 6 sitelink assets ────────────────────────────────
  // Independent of existing resources — safe to validate in dry-run.
  stage('Stage 4 — Upload 6 sitelink assets');
  const sitelinkOps = SITELINKS.map((s) => ({
    create: {
      type: 'SITELINK',
      sitelinkAsset: {
        linkText: s.linkText,
        description1: s.description1,
        description2: s.description2,
      },
      finalUrls: [s.finalUrl],
    },
  }));
  const sitelinkResult = await mutate(env, token, 'assets', sitelinkOps, dryRun);
  const sitelinkRNs = pluckResourceNames(sitelinkResult, env, 'assets', dryRun, sitelinkOps.length);
  ok(`${sitelinkRNs.length} sitelink asset(s) ${dryRun ? 'would be' : 'were'} uploaded`);
  SITELINKS.forEach((s) => info(`SITELINK "${s.linkText}" → "${s.description1}" / "${s.description2}"`));

  // ── Stages 3 + 5: link assets to asset group + campaign ─────────────
  // These reference real resources (the v2 asset group + campaign), AND
  // the just-uploaded assets. In dry-run mode the asset RNs we'd pass are
  // placeholders that don't actually exist — Google would reject them.
  // So we run these stages only in execute mode.
  if (dryRun) {
    warn('Skipping link stages in dry-run (validateOnly rejects placeholder asset RNs).');
    warn('Re-run with --execute to actually upload + link.');
  } else {
    stage('Stage 3 — Link new text assets to v2 asset group');
    const linkOps = textRNs.map((rn, i) => ({
      create: {
        assetGroup: V2_ASSET_GROUP_RN,
        asset: rn,
        fieldType: newTextSlots[i].kind,
      },
    }));
    const linkResult = await mutate(env, token, 'assetGroupAssets', linkOps, false);
    ok(`${linkResult.results?.length ?? 0} asset link(s) were created`);

    stage('Stage 5 — Attach sitelinks to v2 campaign');
    const campaignAssetOps = sitelinkRNs.map((rn) => ({
      create: {
        campaign: V2_CAMPAIGN_RN,
        asset: rn,
        fieldType: 'SITELINK',
      },
    }));
    const caResult = await mutate(env, token, 'campaignAssets', campaignAssetOps, false);
    ok(`${caResult.results?.length ?? 0} sitelink(s) were attached to campaign`);
  }

  // ── Summary ──────────────────────────────────────────────────────────
  console.log('');
  console.log(`${CYAN}${BOLD}━━━ Summary ━━━${RESET}`);
  if (dryRun) {
    console.log(`${YELLOW}DRY-RUN — no resources were actually created.${RESET}`);
    console.log(`Re-run with ${BOLD}--execute${RESET} to apply the amendment.`);
  } else {
    console.log(`${GREEN}v2 campaign amended.${RESET}`);
    console.log('');
    console.log(`Final asset counts for v2 asset group:`);
    console.log(`  Headlines:      15 (was 13, max)`);
    console.log(`  Long headlines:  5 (was 3, max)`);
    console.log(`  Descriptions:    5 (was 4, max)`);
    console.log(`  Sitelinks:       6 (was 0)`);
    console.log('');
    console.log('Open the campaign in Google Ads UI to verify asset strength jumped to Excellent.');
  }
}

main().catch((err) => {
  console.error(`${RED}${BOLD}Unhandled error:${RESET}`, err);
  process.exit(1);
});
