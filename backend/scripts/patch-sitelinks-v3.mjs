#!/usr/bin/env node
/**
 * Fix "Free desktop software" policy violations on v3 sitelinks.
 *
 * Four sitelinks were disapproved because their link text or descriptions
 * contained "install", "free", or "free forever" — language that triggers
 * Google's Free Desktop Software policy for Chrome extensions.
 *
 * This script:
 *   1. Queries the v3 campaign's current sitelink campaignAssets
 *   2. Finds the 4 flagged ones by their link text
 *   3. Removes those campaignAsset links (the underlying assets stay in the
 *      account — they just get de-linked from the campaign)
 *   4. Creates 4 replacement sitelink assets with policy-safe copy
 *   5. Attaches the replacements to the campaign
 *
 * Flagged → Replacement:
 *   "Add to Chrome"    ("Install in 30 seconds" / "Free forever")
 *       → "Get Promptory"     ("Works in your browser" / "No account required")
 *   "Free Forever"     ("No paid plans, ever" / "All features included")
 *       → "No Subscription"   ("No credit card required" / "All features included")
 *   "No Signup Needed" ("Install and go" / "Zero friction")
 *       → "No Signup Needed"  ("Open and go"  / "Zero friction")  ← desc1 only
 *   "Instant Setup"    ("30 seconds to install" / "Zero config needed")
 *       → "Instant Setup"     ("Ready in 30 seconds" / "Zero config needed")  ← desc1 only
 *
 * Usage (from backend/):
 *   node scripts/patch-sitelinks-v3.mjs              # dry-run
 *   node scripts/patch-sitelinks-v3.mjs --execute    # apply
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_PATH  = join(__dirname, '..', '.dev.vars');

const V3_CAMPAIGN_RN    = 'customers/1216530725/campaigns/23844546399';
const V3_CUSTOMER_ID    = '1216530725';

// Link texts of the 4 sitelinks to remove (exact match)
const FLAGGED_LINK_TEXTS = new Set([
  'Add to Chrome',
  'Free Forever',
  'No Signup Needed',
  'Instant Setup',
]);

// Their policy-safe replacements
const REPLACEMENTS = [
  { linkText: 'Get Promptory',    description1: 'Works in your browser',    description2: 'No account required',   finalUrl: 'https://promptory.chat/go' },
  { linkText: 'No Subscription',  description1: 'No credit card required',  description2: 'All features included', finalUrl: 'https://promptory.chat/go' },
  { linkText: 'No Signup Needed', description1: 'Open and go',              description2: 'Zero friction',         finalUrl: 'https://promptory.chat/go' },
  { linkText: 'Instant Setup',    description1: 'Ready in 30 seconds',      description2: 'Zero config needed',    finalUrl: 'https://promptory.chat/go' },
];

// ── Helpers ───────────────────────────────────────────────────────────────
const RED='\x1b[31m', GREEN='\x1b[32m', YELLOW='\x1b[33m', CYAN='\x1b[36m',
      DIM='\x1b[2m', BOLD='\x1b[1m', RESET='\x1b[0m';
const ok    = (m) => console.log(`${GREEN}✓${RESET} ${m}`);
const fail  = (m, d) => { console.log(`${RED}✗${RESET} ${BOLD}${m}${RESET}`); if (d) console.log(`  ${DIM}${d}${RESET}`); process.exit(1); };
const info  = (m) => console.log(`${DIM}  ${m}${RESET}`);
const warn  = (m) => console.log(`${YELLOW}⚠${RESET} ${m}`);
const stage = (m) => console.log(`\n${BOLD}${m}${RESET}`);

function parseDotenv(text) {
  const result = {};
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    result[key] = val;
  }
  return result;
}

async function getToken(env) {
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
  if (!res.ok) fail(`OAuth refresh failed (${res.status})`, await res.text());
  return (await res.json()).access_token;
}

async function search(env, token, query) {
  const res = await fetch(
    `https://googleads.googleapis.com/v20/customers/${env.GOOGLE_ADS_CUSTOMER_ID}/googleAds:search`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'developer-token': env.GOOGLE_ADS_DEVELOPER_TOKEN,
        'login-customer-id': env.GOOGLE_ADS_LOGIN_CUSTOMER_ID,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query }),
    },
  );
  const text = await res.text();
  if (!res.ok) fail(`googleAds:search failed (${res.status})`, text);
  return JSON.parse(text);
}

async function mutate(env, token, resource, operations, validateOnly = false) {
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
  if (!res.ok) fail(`${resource}:mutate failed (${res.status})`, text);
  return JSON.parse(text);
}

// ── Main ──────────────────────────────────────────────────────────────────
async function main() {
  const execute = process.argv.includes('--execute');
  const dryRun  = !execute;

  console.log(`${CYAN}${BOLD}Promptory v3 — fix flagged sitelinks${RESET}`);
  console.log(`Campaign: ${V3_CAMPAIGN_RN}`);
  if (dryRun) console.log(`${YELLOW}DRY-RUN${RESET} — pass --execute to apply.`);
  else        console.log(`${RED}${BOLD}EXECUTE${RESET} — will remove 4 flagged + add 4 replacement sitelinks.`);

  // Local validation of replacement copy
  const errors = [];
  REPLACEMENTS.forEach((s, i) => {
    if (s.linkText.length > 25)    errors.push(`replacement[${i}].linkText: ${s.linkText.length} chars (max 25)`);
    if (s.description1?.length > 35) errors.push(`replacement[${i}].description1: ${s.description1.length} chars (max 35)`);
    if (s.description2?.length > 35) errors.push(`replacement[${i}].description2: ${s.description2.length} chars (max 35)`);
  });
  if (errors.length) { errors.forEach((e) => console.log(`  ${RED}•${RESET} ${e}`)); fail('Fix char limits above.'); }
  ok('Replacement copy validates (char limits)');

  console.log('');
  console.log(`${DIM}Replacements:${RESET}`);
  REPLACEMENTS.forEach((s) => {
    info(`  "${s.linkText}" — "${s.description1}" / "${s.description2}"`);
  });

  const env   = parseDotenv(readFileSync(ENV_PATH, 'utf8'));

  stage('Stage 1 — Auth');
  const token = await getToken(env);
  ok('Got access token');

  // ── Stage 2: find the 4 flagged campaignAsset RNs ────────────────────
  stage('Stage 2 — Query sitelink campaignAssets for v3 campaign');
  const queryResult = await search(env, token, `
    SELECT
      campaign_asset.resource_name,
      asset.sitelink_asset.link_text
    FROM campaign_asset
    WHERE campaign_asset.campaign = '${V3_CAMPAIGN_RN}'
      AND campaign_asset.field_type = 'SITELINK'
  `);

  const rows = queryResult.results || [];
  ok(`Found ${rows.length} sitelink campaign assets`);

  const toRemove = [];
  for (const row of rows) {
    const linkText = row.asset?.sitelinkAsset?.linkText;
    const rn       = row.campaignAsset?.resourceName;
    if (FLAGGED_LINK_TEXTS.has(linkText)) {
      toRemove.push({ linkText, rn });
      info(`  ${RED}FLAGGED${RESET}  "${linkText}"  →  ${DIM}${rn}${RESET}`);
    } else {
      info(`  ${GREEN}OK${RESET}       "${linkText}"`);
    }
  }

  if (toRemove.length === 0) {
    warn('No flagged sitelinks found in campaign. They may already have been removed.');
    warn('Nothing to do — exiting.');
    process.exit(0);
  }
  ok(`${toRemove.length} flagged campaign asset link(s) identified for removal`);

  if (dryRun) {
    warn('DRY-RUN — skipping remove + replace stages.');
    warn(`Re-run with ${BOLD}--execute${RESET} to apply.`);
    console.log('');
    console.log(`${CYAN}${BOLD}━━━ Dry-run summary ━━━${RESET}`);
    console.log(`Would remove: ${toRemove.length} campaignAsset links`);
    console.log(`Would create: ${REPLACEMENTS.length} new sitelink assets`);
    console.log(`Would attach: ${REPLACEMENTS.length} new sitelinks to campaign`);
    return;
  }

  // ── Stage 3: remove flagged campaignAsset links ───────────────────────
  stage(`Stage 3 — Remove ${toRemove.length} flagged campaignAsset links`);
  const removeOps = toRemove.map((t) => ({ remove: t.rn }));
  await mutate(env, token, 'campaignAssets', removeOps);
  ok(`${toRemove.length} campaignAsset link(s) removed`);
  toRemove.forEach((t) => info(`  removed "${t.linkText}"`));

  // ── Stage 4: create 4 replacement sitelink assets ────────────────────
  stage(`Stage 4 — Create ${REPLACEMENTS.length} replacement sitelink assets`);
  const createOps = REPLACEMENTS.map((s) => ({
    create: {
      type: 'SITELINK',
      sitelinkAsset: { linkText: s.linkText, description1: s.description1, description2: s.description2 },
      finalUrls: [s.finalUrl],
    },
  }));
  const createResult = await mutate(env, token, 'assets', createOps);
  const newRNs = (createResult.results || []).map((r) => r.resourceName);
  if (newRNs.length !== REPLACEMENTS.length) fail(`Expected ${REPLACEMENTS.length} results, got ${newRNs.length}`);
  ok(`${newRNs.length} sitelink asset(s) created`);
  REPLACEMENTS.forEach((s, i) => info(`  "${s.linkText}"  →  ${newRNs[i]}`));

  // ── Stage 5: attach new sitelinks to campaign ─────────────────────────
  stage('Stage 5 — Attach replacement sitelinks to campaign');
  const attachOps = newRNs.map((rn) => ({
    create: { campaign: V3_CAMPAIGN_RN, asset: rn, fieldType: 'SITELINK' },
  }));
  const attachResult = await mutate(env, token, 'campaignAssets', attachOps);
  ok(`${attachResult.results?.length ?? 0} sitelink(s) attached to campaign`);

  console.log('');
  console.log(`${CYAN}${BOLD}━━━ Summary ━━━${RESET}`);
  console.log(`${GREEN}Sitelinks patched.${RESET}`);
  console.log('');
  console.log('Removed (disapproved):');
  toRemove.forEach((t) => console.log(`  ${RED}−${RESET} "${t.linkText}"`));
  console.log('');
  console.log('Added (policy-safe):');
  REPLACEMENTS.forEach((s) => console.log(`  ${GREEN}+${RESET} "${s.linkText}" — "${s.description1}" / "${s.description2}"`));
  console.log('');
  console.log('New sitelinks enter review now — typically clears within 1 hour.');
}

main().catch((err) => {
  console.error(`${RED}${BOLD}Unhandled error:${RESET}`, err);
  process.exit(1);
});
