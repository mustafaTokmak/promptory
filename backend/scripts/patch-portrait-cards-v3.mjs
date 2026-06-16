#!/usr/bin/env node
/**
 * Upload the cleaned-up portrait-cards image to the v3 asset group.
 *
 * The original ad-portrait-cards-45.png had "Choose how to crop your image"
 * baked into it (OS dialog watermark from a crop tool), which triggered the
 * "Misleading ad design" policy. The file on disk has been replaced with a
 * clean version (no system UI chrome, CTA says "Try Promptory →").
 *
 * This script uploads the new file and links it to the v3 asset group.
 * The old flagged asset stays in the group — Google serves whatever passes.
 *
 * Usage (from backend/):
 *   node scripts/patch-portrait-cards-v3.mjs              # dry-run
 *   node scripts/patch-portrait-cards-v3.mjs --execute    # upload + link
 */

import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_PATH  = join(__dirname, '..', '.dev.vars');

const V3_ASSET_GROUP_RN = 'customers/1216530725/assetGroups/6713122630';
const IMAGE_PATH        = 'ad-assets/ad-portrait-cards-45.png';
const FIELD_TYPE        = 'PORTRAIT_MARKETING_IMAGE';

// ── Helpers ───────────────────────────────────────────────────────────────
const RED='\x1b[31m', GREEN='\x1b[32m', YELLOW='\x1b[33m', CYAN='\x1b[36m',
      DIM='\x1b[2m', BOLD='\x1b[1m', RESET='\x1b[0m';
const ok    = (m) => console.log(`${GREEN}✓${RESET} ${m}`);
const fail  = (m, d) => { console.log(`${RED}✗${RESET} ${BOLD}${m}${RESET}`); if (d) console.log(`  ${DIM}${d}${RESET}`); process.exit(1); };
const info  = (m) => console.log(`${DIM}  ${m}${RESET}`);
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
  if (!res.ok) fail(`${resource}:mutate failed (${res.status})`, text);
  return JSON.parse(text);
}

// ── Main ──────────────────────────────────────────────────────────────────
async function main() {
  const execute = process.argv.includes('--execute');
  const dryRun  = !execute;

  console.log(`${CYAN}${BOLD}Promptory v3 — patch portrait-cards image${RESET}`);
  console.log(`Asset group: ${V3_ASSET_GROUP_RN}`);
  if (dryRun) console.log(`${YELLOW}DRY-RUN${RESET} — pass --execute to apply.`);
  else        console.log(`${RED}${BOLD}EXECUTE${RESET} — will upload + link 1 new portrait image.`);

  stage('Pre-flight — verify image file');
  const abs = resolve(__dirname, IMAGE_PATH);
  const st  = statSync(abs);
  ok(`${IMAGE_PATH.split('/').pop()}  ${DIM}${Math.round(st.size / 1024)} KB${RESET}`);

  const env   = parseDotenv(readFileSync(ENV_PATH, 'utf8'));

  stage('Stage 1 — Auth');
  const token = await getToken(env);
  ok('Got access token');

  // Stage 2 — Upload new image asset
  stage('Stage 2 — Upload portrait-cards image');
  const buf      = readFileSync(abs);
  const uploadOp = {
    create: {
      type: 'IMAGE',
      name: IMAGE_PATH.split('/').pop(),
      imageAsset: { data: buf.toString('base64'), fileSize: st.size, mimeType: 'IMAGE_PNG' },
    },
  };
  const uploadResult = await mutate(env, token, 'assets', [uploadOp], dryRun);
  let assetRN;
  if (dryRun) {
    assetRN = `customers/${env.GOOGLE_ADS_CUSTOMER_ID}/assets/1`;
    ok('Image would be uploaded (dry-run placeholder)');
  } else {
    assetRN = uploadResult.results?.[0]?.resourceName;
    if (!assetRN) fail('Upload succeeded but no resourceName returned', JSON.stringify(uploadResult));
    ok(`Image uploaded: ${assetRN}`);
  }
  info(`${FIELD_TYPE}  →  ${IMAGE_PATH.split('/').pop()}`);

  // Stage 3 — Link to asset group (skipped in dry-run — placeholder RN isn't real)
  stage('Stage 3 — Link image to asset group');
  if (dryRun) {
    console.log(`${YELLOW}⚠${RESET} Skipping link in dry-run (placeholder RN not a real resource).`);
    console.log(`  Re-run with ${BOLD}--execute${RESET} to upload + link in one shot.`);
  } else {
    const linkResult = await mutate(env, token, 'assetGroupAssets', [{
      create: { assetGroup: V3_ASSET_GROUP_RN, asset: assetRN, fieldType: FIELD_TYPE },
    }], false);
    ok(`Image linked to asset group (${linkResult.results?.length ?? 0} link created)`);
  }

  console.log('');
  console.log(`${CYAN}${BOLD}━━━ Summary ━━━${RESET}`);
  if (dryRun) {
    console.log(`${YELLOW}DRY-RUN — no changes made.${RESET}`);
    console.log(`Re-run with ${BOLD}--execute${RESET} to apply.`);
  } else {
    console.log(`${GREEN}Clean portrait-cards image uploaded and linked.${RESET}`);
    console.log('The old flagged asset remains in the group — Google will serve');
    console.log('whichever passes review. New image enters review now (~1 hour).');
  }
}

main().catch((err) => {
  console.error(`${RED}${BOLD}Unhandled error:${RESET}`, err);
  process.exit(1);
});
