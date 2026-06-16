#!/usr/bin/env node
/**
 * Add Performance Max search themes to v2's asset group.
 *
 * Search themes are PMax's keyword-level signal — they nudge Google to
 * prioritize showing your ad on specific search queries. Limit: 50 per
 * asset group (doubled from 25 in 2025). Same priority as phrase/broad
 * match keywords in Search campaigns; negative keywords still apply.
 *
 * The API resource is AssetGroupSignal. Same resource is also used for
 * audience signals — the difference is the sub-field:
 *   { searchTheme: { text: "..." } }    — what we use here
 *   { audience:    { audience: "..." }} — audience signals (separate flow)
 *
 * Usage (from backend/):
 *   node scripts/add-search-themes-v2.mjs              # dry-run
 *   node scripts/add-search-themes-v2.mjs --execute    # actually add
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_PATH = join(__dirname, '..', '.dev.vars');

const V2_ASSET_GROUP_RN = 'customers/1216530725/assetGroups/6713074545';

// 18 search themes for Promptory. Mix of high-intent product-match,
// problem-aware searches, platform-specific, and adjacent/discovery.
// Max 80 chars per theme. Up to 50 per asset group.
const SEARCH_THEMES = [
  // Direct product-match (high intent)
  'chatgpt prompt library',
  'save chatgpt prompts',
  'chatgpt history extension',
  'prompt manager chrome',
  'ai prompt manager',
  'prompt organizer',
  // Problem-aware
  'lost my chatgpt prompts',
  'backup chatgpt history',
  'save my ai prompts',
  'chatgpt conversation backup',
  // Platform-specific
  'chrome extension chatgpt',
  'claude prompt save',
  'save gemini prompts',
  'perplexity prompt history',
  // Adjacent / discovery
  'best ai prompt tools',
  'ai workflow productivity tool',
  'prompt engineering library',
  'store ai conversations',
];

// ─────────────────────────────────────────────────────────────────────────
// Helpers (same pattern as other scripts)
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

// ─────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes('--execute');
  const dryRun = !execute;

  console.log(`${CYAN}${BOLD}Promptory v2 — add ${SEARCH_THEMES.length} search themes${RESET}`);
  console.log(`Target asset group: ${V2_ASSET_GROUP_RN}`);
  if (dryRun) console.log(`${YELLOW}DRY-RUN${RESET} — set --execute to mutate.`);
  else console.log(`${RED}${BOLD}EXECUTE${RESET} — will add ${SEARCH_THEMES.length} search themes.`);

  // Local validation: each theme ≤80 chars, count ≤50.
  const errors = [];
  if (SEARCH_THEMES.length > 50) errors.push(`Too many themes: ${SEARCH_THEMES.length} (max 50 per asset group)`);
  SEARCH_THEMES.forEach((t, i) => {
    if (!t || t.length === 0) errors.push(`theme[${i}] is empty`);
    if (t.length > 80) errors.push(`theme[${i}] "${t}" is ${t.length} chars (max 80)`);
  });
  if (errors.length) {
    errors.forEach((e) => console.log(`  ${RED}•${RESET} ${e}`));
    fail('Fix the above and re-run.');
  }
  ok(`${SEARCH_THEMES.length} themes validate locally.`);

  const env = parseDotenv(readFileSync(ENV_PATH, 'utf8'));

  stage('Stage 1 — Auth');
  const token = await getAccessToken(env);
  ok('Got access token');

  // ── Stage 2: create AssetGroupSignal rows, one per theme ──────────────
  // The same `assetGroupSignals:mutate` endpoint handles both search themes
  // and audience signals. We use the `searchTheme` sub-field; setting
  // `audience` instead would create an audience signal.
  stage(`Stage 2 — Create ${SEARCH_THEMES.length} AssetGroupSignal rows (search themes)`);
  const ops = SEARCH_THEMES.map((text) => ({
    create: {
      assetGroup: V2_ASSET_GROUP_RN,
      searchTheme: { text },
    },
  }));
  const result = await mutate(env, token, 'assetGroupSignals', ops, dryRun);
  const count = dryRun ? ops.length : (result.results?.length ?? 0);
  ok(`${count} search theme(s) ${dryRun ? 'would be' : 'were'} added to asset group`);

  // Print which themes were added.
  console.log('');
  console.log(`${DIM}Themes added:${RESET}`);
  SEARCH_THEMES.forEach((t) => info(`  • ${t}`));

  // ── Summary ───────────────────────────────────────────────────────────
  console.log('');
  console.log(`${CYAN}${BOLD}━━━ Summary ━━━${RESET}`);
  if (dryRun) {
    console.log(`${YELLOW}DRY-RUN — no themes were actually added.${RESET}`);
    console.log(`Re-run with ${BOLD}--execute${RESET} to apply.`);
  } else {
    console.log(`${GREEN}${SEARCH_THEMES.length} search themes added to v2's asset group.${RESET}`);
    console.log('');
    console.log('You can verify in the Google Ads UI:');
    console.log('  Campaign → asset group → "Search themes" section');
    console.log('');
    console.log('After ~7 days of delivery, check the Search Term Insights report');
    console.log('to see which themes are matching real queries and which are dead weight.');
  }
}

main().catch((err) => {
  console.error(`${RED}${BOLD}Unhandled error:${RESET}`, err);
  process.exit(1);
});
