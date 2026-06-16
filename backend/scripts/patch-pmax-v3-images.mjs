#!/usr/bin/env node
/**
 * Patch the v3 PMax campaign's asset group:
 *   1. Upload 5 new image assets (policy-safe, no "Free" text / download CTAs)
 *   2. Link them to the v3 asset group
 *
 * Note: flagged images are intentionally left in the asset group. Google
 * will serve whatever passes review; having extra images in the group does
 * not hurt delivery of the approved ones.
 *
 * New images:
 *   ad-landscape-search2-191.png   → MARKETING_IMAGE      (1344×703)
 *   ad-square-dashboard-1200.png   → SQUARE_MARKETING_IMAGE (1024×1024)
 *   ad-square-platforms-1200.png   → SQUARE_MARKETING_IMAGE (1024×1024)
 *   ad-portrait-sidepanel-45.png   → PORTRAIT_MARKETING_IMAGE (832×1040)
 *   ad-portrait-steps-45.png       → PORTRAIT_MARKETING_IMAGE (848×1060)
 *
 * Usage (from backend/):
 *   node scripts/patch-pmax-v3-images.mjs              # dry-run (validates files + auth)
 *   node scripts/patch-pmax-v3-images.mjs --execute    # upload + link
 */

import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_PATH = join(__dirname, '..', '.dev.vars');

// ─────────────────────────────────────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────────────────────────────────────

const V3_ASSET_GROUP_RN = 'customers/1216530725/assetGroups/6713076033';

// Images to ADD. Paths relative to this script.
const ADD_IMAGES = [
  { path: 'ad-assets/ad-landscape-search2-191.png',  fieldType: 'MARKETING_IMAGE' },
  { path: 'ad-assets/ad-square-dashboard-1200.png',  fieldType: 'SQUARE_MARKETING_IMAGE' },
  { path: 'ad-assets/ad-square-platforms-1200.png',  fieldType: 'SQUARE_MARKETING_IMAGE' },
  { path: 'ad-assets/ad-portrait-sidepanel-45.png',  fieldType: 'PORTRAIT_MARKETING_IMAGE' },
  { path: 'ad-assets/ad-portrait-steps-45.png',      fieldType: 'PORTRAIT_MARKETING_IMAGE' },
];

// ─────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────

const RED='\x1b[31m', GREEN='\x1b[32m', YELLOW='\x1b[33m', CYAN='\x1b[36m',
      DIM='\x1b[2m', BOLD='\x1b[1m', RESET='\x1b[0m';
const ok   = (m) => console.log(`${GREEN}✓${RESET} ${m}`);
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

function readImageAsBase64(relPath) {
  const abs = resolve(__dirname, relPath);
  const stat = statSync(abs);
  const buf = readFileSync(abs);
  let mimeType;
  if (relPath.toLowerCase().endsWith('.png')) mimeType = 'IMAGE_PNG';
  else if (relPath.toLowerCase().endsWith('.jpg') || relPath.toLowerCase().endsWith('.jpeg')) mimeType = 'IMAGE_JPEG';
  else fail(`Unsupported image extension: ${relPath}`);
  return { data: buf.toString('base64'), fileSize: stat.size, mimeType, name: relPath.split('/').pop() };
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

// ─────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes('--execute');
  const dryRun = !execute;

  console.log(`${CYAN}${BOLD}Promptory v3 — patch image assets${RESET}`);
  console.log(`Asset group: ${V3_ASSET_GROUP_RN}`);
  if (dryRun) console.log(`${YELLOW}DRY-RUN${RESET} — pass --execute to apply.`);
  else console.log(`${RED}${BOLD}EXECUTE${RESET} — will upload + link 5 new images.`);

  // Verify all ADD_IMAGES files exist before any API call.
  stage('Pre-flight — verify image files');
  for (const img of ADD_IMAGES) {
    const abs = resolve(__dirname, img.path);
    try {
      const st = statSync(abs);
      ok(`${img.path.split('/').pop().padEnd(40)} ${DIM}${Math.round(st.size / 1024)} KB${RESET}`);
    } catch {
      fail(`File not found: ${img.path}`);
    }
  }

  const env = parseDotenv(readFileSync(ENV_PATH, 'utf8'));

  stage('Stage 1 — Auth');
  const token = await getAccessToken(env);
  ok('Got access token');

  // ── Stage 2: upload 5 new image assets ───────────────────────────────
  stage('Stage 2 — Upload 5 new image assets');
  const uploadOps = ADD_IMAGES.map((img) => {
    const { data, fileSize, mimeType, name } = readImageAsBase64(img.path);
    return {
      create: {
        type: 'IMAGE',
        name,
        imageAsset: { data, fileSize, mimeType },
      },
    };
  });
  const uploadResult = await mutate(env, token, 'assets', uploadOps, dryRun);
  let newAssetRNs;
  if (dryRun) {
    newAssetRNs = ADD_IMAGES.map((_, i) => `customers/${env.GOOGLE_ADS_CUSTOMER_ID}/assets/${i + 1}`);
    ok(`${ADD_IMAGES.length} image assets would be uploaded (dry-run placeholders)`);
  } else {
    newAssetRNs = (uploadResult.results || []).map((r) => r.resourceName);
    ok(`${newAssetRNs.length} image assets uploaded`);
  }
  ADD_IMAGES.forEach((img, i) => info(`  ${img.fieldType.padEnd(28)} ${img.path.split('/').pop()}  → ${newAssetRNs[i]}`));

  // ── Stage 3: link new images to asset group ───────────────────────────
  // Skipped in dry-run: assetGroupAssets:mutate references the real asset RNs
  // from Stage 2. In dry-run those are placeholders that don't exist, so the
  // API returns RESOURCE_NOT_FOUND. Only runs in --execute mode.
  stage('Stage 3 — Link new images to asset group');
  if (dryRun) {
    warn('Skipping link stage in dry-run (placeholder asset RNs are not real resources).');
    warn('Re-run with --execute to upload + link in one shot.');
  } else {
    const linkOps = newAssetRNs.map((rn, i) => ({
      create: {
        assetGroup: V3_ASSET_GROUP_RN,
        asset: rn,
        fieldType: ADD_IMAGES[i].fieldType,
      },
    }));
    const linkResult = await mutate(env, token, 'assetGroupAssets', linkOps, false);
    ok(`${linkResult.results?.length ?? 0} image(s) were linked to asset group`);
  }

  // ── Summary ───────────────────────────────────────────────────────────
  console.log('');
  console.log(`${CYAN}${BOLD}━━━ Summary ━━━${RESET}`);
  if (dryRun) {
    console.log(`${YELLOW}DRY-RUN — no changes were made.${RESET}`);
    console.log(`Re-run with ${BOLD}--execute${RESET} to apply.`);
  } else {
    console.log(`${GREEN}Asset group patched:${RESET}`);
    console.log(`  + ${ADD_IMAGES.length} new images uploaded and linked`);
    console.log('');
    console.log('New images will enter Google review — typically clears within 1 hour.');
    console.log('Check ad strength in the Google Ads UI once review completes.');
  }
}

main().catch((err) => {
  console.error(`${RED}${BOLD}Unhandled error:${RESET}`, err);
  process.exit(1);
});
