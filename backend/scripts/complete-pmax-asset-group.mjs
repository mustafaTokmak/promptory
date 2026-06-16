#!/usr/bin/env node
/**
 * Recovery script — finishes a partially-created PMax campaign.
 *
 * Context: create-pmax-campaign.mjs succeeded through Stage 6b (asset uploads)
 * but failed at Stage 7 (asset group creation) because of a `partialFailure`
 * field bug. The budget, campaign, language criterion, and all 39 assets
 * (21 text + 18 image) were persisted. Only the asset group + asset group
 * links are missing.
 *
 * This script:
 *   1. Auths
 *   2. Searches all assets in the account to find the ones we just uploaded
 *      (matching them by text content / image name)
 *   3. Creates the asset group on the existing campaign
 *   4. Links every asset with the correct fieldType
 *
 * Safe to re-run: searches for an existing asset group by name before creating.
 *
 * Usage (from backend/):
 *   node scripts/complete-pmax-asset-group.mjs --dry-run    # default
 *   node scripts/complete-pmax-asset-group.mjs --execute    # actually create
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_PATH = join(__dirname, '..', '.dev.vars');

// ─────────────────────────────────────────────────────────────────────────
// CONFIG — must match the campaign that was already created
// ─────────────────────────────────────────────────────────────────────────

const EXISTING_CAMPAIGN_RN = 'customers/1216530725/campaigns/23844382242';

const ASSET_GROUP_NAME = 'Promptory - Main Asset Group';
const FINAL_URL = 'https://promptory.chat/go';
const PATH_1 = 'install';
const PATH_2 = '';

// Same text content from create-pmax-campaign.mjs, used to match assets back
// to their fieldType. The script queries asset.text_asset.text against this
// list to figure out which headline/description each row is.
const HEADLINES = [
  'Save Every AI Prompt',
  'Never Lose a Great Prompt',
  'Auto-Save ChatGPT Prompts',
  'AI Prompt Manager for Chrome',
  'Search All Your AI Chats',
  'Prompt Library for ChatGPT',
  'Free Prompt Library Chrome',
  'Reuse Prompts Instantly',
  'Organize Your AI Prompts',
  'Auto-Capture AI Prompts',
  'Find Any Past Prompt Fast',
  'Your Prompts in One Place',
  'Promptory: Save AI Chats',
];
const LONG_HEADLINES = [
  'Save every prompt you send to ChatGPT, Claude, Gemini — never lose a great one.',
  'The free Chrome extension that auto-saves your AI prompts and responses.',
  'Auto-capture your AI prompts. Search, organize, and reuse them in one click.',
];
const DESCRIPTIONS = [
  'Free Chrome extension. No account. Works in 30 seconds.',
  'Auto-saves every ChatGPT, Claude, and Gemini prompt to your local library.',
  'Search, tag, and reuse any past prompt with one click. Free Chrome extension.',
  'Stop losing your best prompts. Install Promptory free — no signup needed.',
];
const BUSINESS_NAME = 'Promptory';

// Map filename → fieldType for images. Filenames must match what was uploaded.
const IMAGE_FIELD_TYPES = {
  'logo-promptory-p.png':        'LOGO',
  'ad-logo-landscape-4to1.png':  'LANDSCAPE_LOGO',
  'ad-landscape-stitch-191.png': 'MARKETING_IMAGE',
  'ad-landscape-search-191.png': 'MARKETING_IMAGE',
  'cws-marquee-landscape.png':   'MARKETING_IMAGE',
  'cws-marquee2-191.png':        'MARKETING_IMAGE',
  'cws-rose-white-191.png':      'MARKETING_IMAGE',
  'cws-rose-minimal-191.png':    'MARKETING_IMAGE',
  'cws-final-spec-191.png':      'MARKETING_IMAGE',
  'ad-square-stitch-1200.png':   'SQUARE_MARKETING_IMAGE',
  'cws-promo-square.png':        'SQUARE_MARKETING_IMAGE',
  'cws-dashboard-square.png':    'SQUARE_MARKETING_IMAGE',
  'cws-rose-white-square.png':   'SQUARE_MARKETING_IMAGE',
  'cws-rose-minimal-square.png': 'SQUARE_MARKETING_IMAGE',
  'cws-final-spec-square.png':   'SQUARE_MARKETING_IMAGE',
  'ad-portrait-stitch-45.png':   'PORTRAIT_MARKETING_IMAGE',
  'ad-portrait-save-45.png':     'PORTRAIT_MARKETING_IMAGE',
  'ad-portrait-cards-45.png':    'PORTRAIT_MARKETING_IMAGE',
};

// ─────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────

const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const CYAN = '\x1b[36m';
const DIM = '\x1b[2m';
const BOLD = '\x1b[1m';
const RESET = '\x1b[0m';

const ok = (msg) => console.log(`${GREEN}✓${RESET} ${msg}`);
const fail = (msg, detail) => {
  console.log(`${RED}✗${RESET} ${BOLD}${msg}${RESET}`);
  if (detail) console.log(`  ${DIM}${detail}${RESET}`);
  process.exit(1);
};
const info = (msg) => console.log(`${DIM}  ${msg}${RESET}`);
const warn = (msg) => console.log(`${YELLOW}⚠${RESET} ${msg}`);
const stage = (msg) => console.log(`\n${BOLD}${msg}${RESET}`);

function parseDotenv(text) {
  const result = {};
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) value = value.slice(1, -1);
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
  if (!res.ok) fail(`search failed (HTTP ${res.status})`, await res.text());
  return await res.json();
}

/**
 * Multi-resource atomic mutate. This is the PMax canonical endpoint —
 * it lets the asset group and its asset links be created in ONE atomic
 * call, with temp negative-ID references resolving within the envelope.
 *
 * Each mutateOperation is shaped like { <resource>Operation: { create: {...} } }
 * where <resource> is camelCase (e.g. "assetGroup", "assetGroupAsset").
 */
async function googleAdsMutate(env, token, mutateOperations, validateOnly) {
  const res = await fetch(
    `https://googleads.googleapis.com/v20/customers/${env.GOOGLE_ADS_CUSTOMER_ID}/googleAds:mutate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'developer-token': env.GOOGLE_ADS_DEVELOPER_TOKEN,
        'login-customer-id': env.GOOGLE_ADS_LOGIN_CUSTOMER_ID,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ mutateOperations, validateOnly }),
    },
  );
  const text = await res.text();
  if (!res.ok) fail(`googleAds:mutate failed (HTTP ${res.status})`, text);
  return JSON.parse(text);
}

// ─────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes('--execute');
  const dryRun = !execute;

  console.log(`${CYAN}${BOLD}Promptory PMax recovery — asset group + links${RESET}`);
  if (dryRun) {
    console.log(`${YELLOW}DRY-RUN${RESET} — set --execute to mutate.`);
  } else {
    console.log(`${RED}${BOLD}EXECUTE mode${RESET} — will create asset group + links.`);
  }
  console.log(`Existing campaign: ${EXISTING_CAMPAIGN_RN}`);

  const env = parseDotenv(readFileSync(ENV_PATH, 'utf8'));

  stage('Stage 1 — Auth');
  const token = await getAccessToken(env);
  ok('Got access token');

  // ── Stage 2: check whether an asset group with this name already exists ──
  // This makes the script idempotent. If a previous partial run created the
  // asset group (just not the links), we'll find it and skip ahead.
  stage('Stage 2 — Check for existing asset group');
  const existing = await search(env, token, `
    SELECT asset_group.resource_name, asset_group.name
    FROM asset_group
    WHERE asset_group.campaign = '${EXISTING_CAMPAIGN_RN}'
      AND asset_group.name = '${ASSET_GROUP_NAME}'
  `);
  let assetGroupRN = existing.results?.[0]?.assetGroup?.resourceName;
  if (assetGroupRN) {
    ok(`Asset group already exists: ${assetGroupRN}`);
    info('Will only create asset links.');
  } else {
    info('No existing asset group found — will create one.');
  }

  // ── Stage 3: find text + image assets ───────────────────────────────────
  // Search all enabled assets in the account. We match each text asset to its
  // fieldType (HEADLINE / LONG_HEADLINE / DESCRIPTION / BUSINESS_NAME) by
  // exact text. We match each image asset to its fieldType by filename
  // (asset.name was set to the filename at upload time).
  stage('Stage 3 — Locate text + image assets');

  // Text assets
  const textAssetSearch = await search(env, token, `
    SELECT asset.resource_name, asset.text_asset.text, asset.type
    FROM asset
    WHERE asset.type = 'TEXT'
  `);

  const textRows = textAssetSearch.results || [];
  info(`Found ${textRows.length} text assets in account.`);

  const textAssetsByText = new Map();
  for (const r of textRows) {
    const t = r.asset?.textAsset?.text;
    if (t) textAssetsByText.set(t, r.asset.resourceName);
  }

  const matchedText = [];
  for (const t of HEADLINES) {
    const rn = textAssetsByText.get(t);
    if (rn) matchedText.push({ resourceName: rn, fieldType: 'HEADLINE', text: t });
    else warn(`Headline not found: "${t}"`);
  }
  for (const t of LONG_HEADLINES) {
    const rn = textAssetsByText.get(t);
    if (rn) matchedText.push({ resourceName: rn, fieldType: 'LONG_HEADLINE', text: t });
    else warn(`Long headline not found: "${t.slice(0, 40)}..."`);
  }
  for (const t of DESCRIPTIONS) {
    const rn = textAssetsByText.get(t);
    if (rn) matchedText.push({ resourceName: rn, fieldType: 'DESCRIPTION', text: t });
    else warn(`Description not found: "${t.slice(0, 40)}..."`);
  }
  const bizRn = textAssetsByText.get(BUSINESS_NAME);
  if (bizRn) matchedText.push({ resourceName: bizRn, fieldType: 'BUSINESS_NAME', text: BUSINESS_NAME });
  else warn(`Business name not found: "${BUSINESS_NAME}"`);

  ok(`Matched ${matchedText.length} text assets to fieldTypes.`);

  // Image assets — search by name (we set asset.name = filename at upload)
  const imageAssetSearch = await search(env, token, `
    SELECT asset.resource_name, asset.name, asset.type
    FROM asset
    WHERE asset.type = 'IMAGE'
  `);
  const imageRows = imageAssetSearch.results || [];
  info(`Found ${imageRows.length} image assets in account.`);

  const matchedImage = [];
  for (const row of imageRows) {
    const name = row.asset?.name;
    const ft = IMAGE_FIELD_TYPES[name];
    if (ft) matchedImage.push({ resourceName: row.asset.resourceName, fieldType: ft, name });
  }
  ok(`Matched ${matchedImage.length} image assets to fieldTypes.`);

  if (matchedText.length === 0 || matchedImage.length === 0) {
    fail('Could not find enough assets — refusing to create asset group with no assets.');
  }

  // ── Stage 4: atomic asset group + all links via googleAds:mutate ────────
  // PMax requires asset group creation and asset linking in ONE atomic call,
  // because the asset group validates "is this group ready to serve?" at
  // create time (must have a logo, business name, etc. already linked).
  //
  // The trick is the temp negative resource name: assetGroups/-1 is a
  // placeholder that resolves to the real asset group within this call's
  // envelope. assetGroupAssetOperations reference this temp name; on the
  // server side they get rewritten to point at the real new asset group ID.
  const TEMP_ASSET_GROUP_RN = `customers/${env.GOOGLE_ADS_CUSTOMER_ID}/assetGroups/-1`;
  const targetAssetGroupRN = assetGroupRN ?? TEMP_ASSET_GROUP_RN;

  const mutateOperations = [];

  if (!assetGroupRN) {
    stage('Stage 4 — Atomic asset group + link operations');
    mutateOperations.push({
      assetGroupOperation: {
        create: {
          resourceName: TEMP_ASSET_GROUP_RN,
          name: ASSET_GROUP_NAME,
          campaign: EXISTING_CAMPAIGN_RN,
          finalUrls: [FINAL_URL],
          finalMobileUrls: [FINAL_URL],
          status: 'ENABLED',
          path1: PATH_1,
          path2: PATH_2,
        },
      },
    });
  } else {
    stage('Stage 4 — Asset group already exists, only adding links');
  }

  for (const a of matchedText) {
    mutateOperations.push({
      assetGroupAssetOperation: {
        create: { assetGroup: targetAssetGroupRN, asset: a.resourceName, fieldType: a.fieldType },
      },
    });
  }
  for (const a of matchedImage) {
    mutateOperations.push({
      assetGroupAssetOperation: {
        create: { assetGroup: targetAssetGroupRN, asset: a.resourceName, fieldType: a.fieldType },
      },
    });
  }

  info(`Total operations in atomic mutate: ${mutateOperations.length}`);
  info(`  - asset group creates: ${assetGroupRN ? 0 : 1}`);
  info(`  - asset links:         ${matchedText.length + matchedImage.length}`);

  const result = await googleAdsMutate(env, token, mutateOperations, dryRun);
  const ops = result.mutateOperationResponses || [];
  ok(`${ops.length} operation(s) ${dryRun ? 'would be' : 'were'} applied atomically.`);

  // Surface the new asset group RN if it was created in this call.
  if (!assetGroupRN && !dryRun) {
    const agOp = ops.find((o) => o.assetGroupResult);
    if (agOp?.assetGroupResult?.resourceName) {
      assetGroupRN = agOp.assetGroupResult.resourceName;
      info(`New asset group: ${assetGroupRN}`);
    }
  }

  // ── Summary ─────────────────────────────────────────────────────────────
  console.log('');
  console.log(`${CYAN}${BOLD}━━━ Summary ━━━${RESET}`);
  if (dryRun) {
    console.log(`${YELLOW}DRY-RUN — no resources were actually created.${RESET}`);
    console.log(`Pass ${BOLD}--execute${RESET} to finish the campaign.`);
  } else {
    console.log(`${GREEN}Campaign ${EXISTING_CAMPAIGN_RN.split('/').pop()} is complete and PAUSED.${RESET}`);
    console.log('');
    console.log('Next steps:');
    console.log(`  1. Open https://ads.google.com → customer ${env.GOOGLE_ADS_CUSTOMER_ID}`);
    console.log(`  2. Find campaign "Promptory - PMax - Worldwide - Install - 2026-05"`);
    console.log(`  3. Review the asset group — confirm "Excellent" or "Good" strength on most slots`);
    console.log(`  4. Optionally add audience signals to accelerate learning`);
    console.log(`  5. Flip PAUSED → ENABLED when ready to spend`);
  }
}

main().catch((err) => {
  console.error(`${RED}${BOLD}Unhandled error:${RESET}`, err);
  process.exit(1);
});
