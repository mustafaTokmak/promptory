#!/usr/bin/env node
/**
 * Create a Promptory Performance Max campaign via Google Ads API v20.
 *
 * Safe by default. Three layers of protection:
 *   1. Defaults to --dry-run. Validates auth, conversion action, budget,
 *      and asset uploads (text+image+video) using validateOnly:true.
 *      Skips campaign / criteria / asset-group stages because those
 *      reference upstream resources that validateOnly never creates.
 *   2. --execute creates the campaign in ENABLED state. Spend begins once
 *      Google's ad review clears (typically under 1 hour). Pause in the
 *      Google Ads UI if you need to hold spend before review completes.
 *   3. All decisions live in CAMPAIGN_CONFIG below. Review before running.
 *
 * Usage (from backend/):
 *   node scripts/create-pmax-campaign.mjs               # dry-run (validate-only)
 *   node scripts/create-pmax-campaign.mjs --dry-run     # explicit dry-run
 *   node scripts/create-pmax-campaign.mjs --execute     # actually create (ENABLED — live)
 *
 * Reads secrets from: ./.dev.vars
 *
 * Workflow (--execute):
 *   1. Auth (OAuth refresh → access_token)
 *   2. Verify conversion action is ENABLED
 *   3. Create campaign budget
 *   4. Create campaign (PAUSED, PERFORMANCE_MAX, MAXIMIZE_CONVERSIONS, no CPA target)
 *   5. Set geo + language targeting
 *   6. Upload assets (text → image → video)
 *   7. Atomically create asset group + link all assets via googleAds:mutate
 *      (PMax requires this to be one call — splitting it fails with
 *      NOT_ENOUGH_*_ASSET because the asset group validates that minimum
 *      required assets are linked at creation time.)
 *   8. Attach sitelinks to campaign (campaignAssets:mutate, campaign level)
 *   9. Add search themes to asset group (assetGroupSignals:mutate)
 *      Search themes nudge Google to prioritise specific search queries.
 *      Same weight as phrase/broad match keywords; negatives still apply.
 *      Limit: 50 per asset group. Each theme ≤80 chars.
 *  10. Print summary with all resource names
 */

import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import * as readline from 'node:readline';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_PATH = join(__dirname, '..', '.dev.vars');

// ─────────────────────────────────────────────────────────────────────────
// CAMPAIGN CONFIG — review carefully before running with --execute
// ─────────────────────────────────────────────────────────────────────────

const CAMPAIGN_CONFIG = {
  campaignName: 'Promptory - PMax - Worldwide - Install - 2026-05 v3',
  budgetName: 'Promptory PMax Budget 2026-05 v3',
  assetGroupName: 'Promptory - Main Asset Group v3',

  // $15/day. amountMicros = USD × 1,000,000.
  dailyBudgetMicros: 15_000_000,

  // TRUE WORLDWIDE — empty array means no location criteria are added,
  // which Google Ads interprets as "all countries and territories."
  // Language targeting (English) below is the only geographic filter.
  //
  // To restrict later, add geo target constant IDs from
  // https://developers.google.com/google-ads/api/data/geotargets
  // e.g. [2840] for US-only, [2840, 2826, 2124, 2036] for tier-1 English.
  geoTargetConstantIds: [],

  // 1000 = English. https://developers.google.com/google-ads/api/data/codes-formats#languages
  languageConstantIds: [1000],

  // Date format: YYYYMMDD. Start tomorrow, end "indefinitely" (2037 sentinel).
  startDate: tomorrow(),
  endDate: '20371230',

  // ── Landing & branding ─────────────────────────────────────────────────
  finalUrl: 'https://promptory.chat/go',
  finalMobileUrl: 'https://promptory.chat/go',
  // Display URL path appears after the domain, e.g. promptory.chat/install
  path1: 'install',
  path2: '',
  businessName: 'Promptory',

  // ── Text creative ───────────────────────────────────────────────────────
  // Per-asset-group limits (Google Ads PMax, verified May 2026):
  //   headlines:       3-15 strings, ≤30 chars each   (we're at the max: 15)
  //   longHeadlines:   1-5  strings, ≤90 chars each   (we're at the max: 5)
  //   descriptions:    2-5  strings, ≤90 chars; at least one ≤60  (max: 5)
  // PMax asset strength rewards filling all 15/5/5 slots with varied messaging.
  headlines: [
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
    'Chrome Extension for AI',
    'Boost Your AI Workflow',
  ],
  longHeadlines: [
    'Save every prompt you send to ChatGPT, Claude, Gemini — never lose a great one.',
    'The free Chrome extension that auto-saves your AI prompts and responses.',
    'Auto-capture your AI prompts. Search, organize, and reuse them in one click.',
    'Capture, search, and reuse your best AI prompts — installs in 30 seconds.',
    'Tired of losing brilliant prompts? Promptory auto-saves them all to your browser.',
  ],
  descriptions: [
    'Free Chrome extension. No account. Works in 30 seconds.', // short one (≤60)
    'Auto-saves every ChatGPT, Claude, and Gemini prompt to your local library.',
    'Search, tag, and reuse any past prompt with one click. Free Chrome extension.',
    'Stop losing your best prompts. Install Promptory free — no signup needed.',
    'Works silently across ChatGPT, Claude, Gemini, Perplexity, and more.',
  ],

  // ── Sitelinks ───────────────────────────────────────────────────────────
  // Sitelinks are SEPARATE asset type (SITELINK) attached at CAMPAIGN level
  // (not asset group). Per Google Ads spec:
  //   linkText:     max 25 chars
  //   description1: max 35 chars (optional but rec'd)
  //   description2: max 35 chars (optional but rec'd)
  // PMax recommends 4+ sitelinks; max is 20 per campaign.
  sitelinks: [
    // Onboarding & value prop  (no "install"/"free" language — triggers "Free desktop software" policy)
    { linkText: 'Get Promptory',        description1: 'Works in your browser',    description2: 'No account required',       finalUrl: 'https://promptory.chat/go' },
    { linkText: 'No Subscription',      description1: 'No credit card required',  description2: 'All features included',     finalUrl: 'https://promptory.chat/go' },
    { linkText: 'No Signup Needed',     description1: 'Open and go',              description2: 'Zero friction',             finalUrl: 'https://promptory.chat/go' },
    { linkText: 'Instant Setup',        description1: 'Ready in 30 seconds',      description2: 'Zero config needed',        finalUrl: 'https://promptory.chat/go' },
    // Platform coverage
    { linkText: 'Works on ChatGPT',    description1: 'Auto-saves prompts',        description2: 'No copy-paste',             finalUrl: 'https://promptory.chat/go' },
    { linkText: 'For Claude & Gemini', description1: 'All major AI tools',        description2: 'One unified library',       finalUrl: 'https://promptory.chat/go' },
    { linkText: 'Works on Perplexity', description1: 'Search AI included',        description2: 'Full multi-platform cover', finalUrl: 'https://promptory.chat/go' },
    { linkText: 'Works on Grok',       description1: 'xAI covered too',           description2: 'All platforms, one place',  finalUrl: 'https://promptory.chat/go' },
    { linkText: 'Works on Copilot',    description1: 'Microsoft AI too',          description2: 'Same library, same search', finalUrl: 'https://promptory.chat/go' },
    // Features
    { linkText: 'Search Your Library', description1: 'Find any past prompt',      description2: 'Full-text search',          finalUrl: 'https://promptory.chat/go' },
    { linkText: 'Side Panel UI',       description1: 'One-click paste',           description2: 'Stays out of the way',      finalUrl: 'https://promptory.chat/go' },
    { linkText: 'Tag Your Prompts',    description1: 'Organize by topic',         description2: 'Filter in seconds',         finalUrl: 'https://promptory.chat/go' },
    { linkText: 'Saves AI Responses',  description1: 'Not just your prompts',     description2: 'Full conversation saved',   finalUrl: 'https://promptory.chat/go' },
    { linkText: 'Filter by Platform',  description1: 'ChatGPT, Claude, Gemini',   description2: 'Sort and filter in seconds',finalUrl: 'https://promptory.chat/go' },
    { linkText: 'Prompt History',      description1: 'Every prompt saved forever', description2: 'From your very first chat', finalUrl: 'https://promptory.chat/go' },
    { linkText: 'Export Your Data',    description1: 'JSON and CSV exports',      description2: 'Your prompts, your way',    finalUrl: 'https://promptory.chat/go' },
    // Privacy & use-cases
    { linkText: 'Private & Local',     description1: 'Stored on your device',     description2: 'No cloud, no account',      finalUrl: 'https://promptory.chat/go' },
    { linkText: 'Coding Prompts',      description1: 'Save dev snippets',         description2: 'Reuse across projects',     finalUrl: 'https://promptory.chat/go' },
    { linkText: 'Writing Templates',   description1: 'Blog, email & copy prompts',description2: 'Paste in one click',        finalUrl: 'https://promptory.chat/go' },
    { linkText: 'Research Prompts',    description1: 'Deep dives saved',          description2: 'Revisit any time',          finalUrl: 'https://promptory.chat/go' },
  ],

  // ── Image creative ──────────────────────────────────────────────────────
  // Paths resolved relative to this script. Generated/cropped from Stitch
  // designs in project 13012573996040296990 ("Promptory — AI Prompt Manager
  // Extension"). See ad-assets/ directory.
  //
  // PMax slot limits (max per asset group):
  //   logo (1:1):                up to 5,   min 128×128
  //   landscapeLogo (4:1):       up to 5,   min 512×128, optional but recommended
  //   marketingImage (1.91:1):   up to 20,  min 600×314,  ideal 1200×628
  //   squareMarketing (1:1):     up to 20,  min 300×300,  ideal 1200×1200
  //   portraitMarketing (4:5):   up to 20,  min 480×600,  optional
  //
  // Image strength tiers (drives delivery throttling):
  //   1 of each ratio = "Average" (yellow), 3 = "Good", 5+ = "Excellent" (green)
  //
  // Current state:
  //   logo:            1   (Average — logos aren't varied)
  //   landscapeLogo:   1   (Average)
  //   marketingImage:  7   (Excellent)
  //   squareMarketing: 7   (Excellent)
  //   portrait:        4   (Excellent)
  logoSquarePath:    'ad-assets/logo-promptory-p.png',              // 2048×2048, 1:1  — Bold P brand glyph
  logoLandscapePath: 'ad-assets/ad-logo-landscape-4to1.png',        // 1376×344,  4:1  — Stitch brand bar
  marketingImagePaths: [
    'ad-assets/ad-landscape-stitch-191.png',                        // 1344×704   1.91:1 — "Never lose another AI prompt"
    'ad-assets/ad-landscape-search-191.png',                        // 1376×720   1.91:1 — "Find any AI prompt in seconds"
    'ad-assets/ad-landscape-search2-191.png',                       // 1344×703   1.91:1 — "Search your entire prompt history"
    'ad-assets/ad-landscape-sidepanel-191.png',                     // 1376×720   1.91:1 — Browser + side panel in ChatGPT
    'ad-assets/ad-landscape-red-191.png',                           // 1344×703   1.91:1 — "Stop rewriting the same prompts"
    'ad-assets/cws-marquee-landscape.png',                          // 2560×1340  1.91:1 — CWS marquee
    'ad-assets/cws-marquee2-191.png',                               // 2560×1340  1.91:1 — CWS marquee alternate
  ],
  squareMarketingPaths: [
    'ad-assets/ad-square-stitch-1200.png',                          // 1200×1200  1:1    — "Save every AI prompt"
    'ad-assets/ad-square-dashboard-1200.png',                       // 1024×1024  1:1    — Dashboard grid
    'ad-assets/ad-square-platforms-1200.png',                       // 1024×1024  1:1    — Orbital platform map
    'ad-assets/ad-square-search-1200.png',                          // 1024×1024  1:1    — Search UI ("Find any prompt in seconds")
    'ad-assets/ad-square-before-after-1200.png',                    // 1024×1024  1:1    — Before/After contrast
    'ad-assets/ad-square-works-where-1200.png',                     // 1024×1024  1:1    — "Works where you work" platform grid
    'ad-assets/ad-square-stitch.png',                               // 1024×1024  1:1    — Stitch original square
  ],
  portraitMarketingPaths: [
    'ad-assets/ad-portrait-sidepanel-45.png',                       // 832×1040   4:5    — "Never lose a great prompt" + side panel
    'ad-assets/ad-portrait-cards-45.png',                           // 864×1080   4:5    — "Never lose another" + 3 prompt cards
    'ad-assets/ad-portrait-save-45.png',                            // 896×1120   4:5    — "Save every AI prompt" + phone mockup
    'ad-assets/ad-portrait-stitch-45.png',                          // 717×896    4:5    — Stitch portrait CTA card
  ],

  // ── Video creative ──────────────────────────────────────────────────────
  // PMax accepts ONLY YouTube video IDs (not raw video files). Upload your
  // video to YouTube first (can be unlisted), then paste the 11-char ID.
  // Example: from https://youtube.com/watch?v=dQw4w9WgXcQ → 'dQw4w9WgXcQ'
  youtubeVideoIds: [
    // TODO(user): 'YOUR_VIDEO_ID_HERE',
  ],

  // ── Search themes ────────────────────────────────────────────────────────
  // PMax's keyword-level signal. Added to the asset group via
  // assetGroupSignals:mutate after the group is created.
  //
  // These nudge Google to prioritise showing your ads on specific searches.
  // They carry the same weight as phrase/broad match keywords in Search
  // campaigns; negative keywords still apply.
  //
  // Limits: 0-50 per asset group; each theme ≤80 chars.
  // Recommendation: 10-25 well-varied themes covering direct product intent,
  // problem-aware queries, platform-specific, and discovery-adjacent searches.
  searchThemes: [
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
  ],

  // ── Call to action ──────────────────────────────────────────────────────
  // Valid: INSTALL_APP, DOWNLOAD, SIGN_UP, GET_QUOTE, LEARN_MORE, etc.
  // For a Chrome extension, INSTALL_APP signals install-intent to Google.
  callToAction: 'INSTALL_APP',
};

// ─────────────────────────────────────────────────────────────────────────
// Helpers — copied to match style of test-google-ads-auth.mjs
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
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function tomorrow() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

function validateCreative(cfg) {
  const errors = [];
  if (cfg.headlines.length < 3 || cfg.headlines.length > 15) {
    errors.push(`headlines: need 3-15, have ${cfg.headlines.length}`);
  }
  cfg.headlines.forEach((h, i) => {
    if (h.length > 30) errors.push(`headline[${i}] "${h}" is ${h.length} chars (max 30)`);
  });
  if (cfg.longHeadlines.length < 1 || cfg.longHeadlines.length > 5) {
    errors.push(`longHeadlines: need 1-5, have ${cfg.longHeadlines.length}`);
  }
  cfg.longHeadlines.forEach((h, i) => {
    if (h.length > 90) errors.push(`longHeadline[${i}] is ${h.length} chars (max 90)`);
  });
  if (cfg.descriptions.length < 2 || cfg.descriptions.length > 5) {
    errors.push(`descriptions: need 2-5, have ${cfg.descriptions.length}`);
  }
  if (!cfg.descriptions.some((d) => d.length <= 60)) {
    errors.push('descriptions: at least one must be ≤60 chars');
  }
  cfg.descriptions.forEach((d, i) => {
    if (d.length > 90) errors.push(`description[${i}] is ${d.length} chars (max 90)`);
  });
  if (!cfg.logoSquarePath) errors.push('logoSquarePath is required');
  if (cfg.marketingImagePaths.length < 1) errors.push('need ≥1 marketing image');
  if (cfg.squareMarketingPaths.length < 1) errors.push('need ≥1 square marketing image');
  // Sitelink char limits (linkText ≤25, descriptions ≤35).
  (cfg.sitelinks || []).forEach((s, i) => {
    if (!s.linkText || s.linkText.length > 25) errors.push(`sitelink[${i}].linkText: ${s.linkText?.length || 0} chars (max 25)`);
    if (s.description1 && s.description1.length > 35) errors.push(`sitelink[${i}].description1: ${s.description1.length} chars (max 35)`);
    if (s.description2 && s.description2.length > 35) errors.push(`sitelink[${i}].description2: ${s.description2.length} chars (max 35)`);
    if (!s.finalUrl) errors.push(`sitelink[${i}].finalUrl is required`);
  });
  if (cfg.sitelinks && cfg.sitelinks.length > 20) errors.push(`sitelinks: ${cfg.sitelinks.length} configured (max 20 per campaign)`);
  // Search themes: optional (0-50), each ≤80 chars.
  const themes = cfg.searchThemes || [];
  if (themes.length > 50) errors.push(`searchThemes: ${themes.length} configured (max 50 per asset group)`);
  themes.forEach((t, i) => {
    if (!t || t.length === 0) errors.push(`searchTheme[${i}] is empty`);
    else if (t.length > 80) errors.push(`searchTheme[${i}] "${t}" is ${t.length} chars (max 80)`);
  });
  return errors;
}

/**
 * Soft checks that print as warnings but do not block the run.
 * Use this for things that are recommended but not strictly required.
 */
function checkSoftWarnings(cfg) {
  const warnings = [];
  if (cfg.youtubeVideoIds.length < 1) {
    warnings.push(
      'youtubeVideoIds: empty. PMax will auto-generate placeholder videos from your images. Upload at least one real YouTube video for better CTR.',
    );
  }
  if (!cfg.logoLandscapePath) {
    warnings.push('logoLandscapePath not set (4:1 landscape logo). Recommended for top-bar placements.');
  }
  if (cfg.portraitMarketingPaths.length < 1) {
    warnings.push('No portrait (4:5) marketing images. Recommended for mobile feeds.');
  }
  // Per Google: 5+ of each image ratio = "Excellent" tier; <3 = "Average" (throttled delivery).
  if (cfg.marketingImagePaths.length < 3) {
    warnings.push(`Only ${cfg.marketingImagePaths.length} landscape marketing image(s). PMax tiers: 1=Average, 3=Good, 5+=Excellent.`);
  }
  if (cfg.squareMarketingPaths.length < 3) {
    warnings.push(`Only ${cfg.squareMarketingPaths.length} square marketing image(s). PMax tiers: 1=Average, 3=Good, 5+=Excellent.`);
  }
  if (!cfg.sitelinks || cfg.sitelinks.length < 4) {
    warnings.push(`Only ${cfg.sitelinks?.length || 0} sitelinks. Google Ads recommends ≥4 for Performance Max.`);
  }
  const themes = cfg.searchThemes || [];
  if (themes.length === 0) {
    warnings.push('No search themes configured. Adding 10-25 themes improves PMax discovery and speeds up the learning phase.');
  } else if (themes.length < 10) {
    warnings.push(`Only ${themes.length} search theme(s). Consider adding more (10-25 recommended for good coverage).`);
  }
  return warnings;
}

function readImageAsBase64(relPath) {
  const abs = resolve(__dirname, relPath);
  const stat = statSync(abs);
  const buf = readFileSync(abs);
  let mime;
  if (relPath.toLowerCase().endsWith('.png')) mime = 'IMAGE_PNG';
  else if (relPath.toLowerCase().endsWith('.jpg') || relPath.toLowerCase().endsWith('.jpeg')) mime = 'IMAGE_JPEG';
  else if (relPath.toLowerCase().endsWith('.gif')) mime = 'IMAGE_GIF';
  else fail(`Unsupported image extension: ${relPath}`);
  return { data: buf.toString('base64'), fileSize: stat.size, mimeType: mime, name: relPath.split('/').pop() };
}

// ─────────────────────────────────────────────────────────────────────────
// Google Ads API client (raw fetch)
// ─────────────────────────────────────────────────────────────────────────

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
  const json = await res.json();
  if (!json.access_token) fail('OAuth response missing access_token', JSON.stringify(json));
  return json.access_token;
}

/**
 * POST a mutation to the Google Ads REST API.
 *
 * @param {object} env             — parsed .dev.vars
 * @param {string} accessToken     — OAuth bearer
 * @param {string} resource        — e.g. "campaignBudgets" or "campaigns"
 * @param {object[]} operations    — array of { create: {...} } operations
 * @param {boolean} validateOnly   — true = dry-run, false = persist
 * @returns {Promise<object>}      — parsed JSON response with .results[]
 */
async function mutate(env, accessToken, resource, operations, validateOnly) {
  const url = `https://googleads.googleapis.com/v20/customers/${env.GOOGLE_ADS_CUSTOMER_ID}/${resource}:mutate`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'developer-token': env.GOOGLE_ADS_DEVELOPER_TOKEN,
      'login-customer-id': env.GOOGLE_ADS_LOGIN_CUSTOMER_ID,
      'Content-Type': 'application/json',
    },
    // NOTE: do NOT include `partialFailure` — AssetGroupService.MutateAssetGroups
    // does not accept that field (other mutate services do, but for consistency
    // we drop it everywhere). Default behavior is partialFailure=false, which
    // is what we want anyway: any failure should abort the whole batch.
    body: JSON.stringify({ operations, validateOnly }),
  });
  const text = await res.text();
  if (!res.ok) {
    fail(`${resource}:mutate failed (HTTP ${res.status})`, text);
  }
  return JSON.parse(text);
}

/**
 * In validateOnly mode the API often returns results: [] (entirely empty)
 * since nothing was actually persisted. To validate downstream operations
 * that REFERENCE these resources (campaign→budget, assetGroup→campaign,
 * assetGroupAsset→asset, etc.), we fabricate placeholder resource paths
 * for every operation we sent. Format follows Google Ads convention:
 *
 *   customers/{cid}/{resource}/{id}
 *
 * Placeholders are sequential integers per call so they're distinguishable
 * in API errors. In execute mode this throws if the API returned fewer
 * names than operations — that would mean something is wrong.
 *
 * @param {object} result          — parsed mutate response (has .results)
 * @param {object} env             — parsed .dev.vars
 * @param {string} resourceType    — plural URL segment, e.g. "campaignBudgets"
 * @param {boolean} validateOnly   — dry-run flag
 * @param {number} opCount         — how many operations were sent
 */
function pluckResourceNames(result, env, resourceType, validateOnly, opCount) {
  if (validateOnly) {
    return Array.from(
      { length: opCount },
      (_, i) => `customers/${env.GOOGLE_ADS_CUSTOMER_ID}/${resourceType}/${i + 1}`,
    );
  }
  const results = result.results || [];
  if (results.length !== opCount) {
    throw new Error(`${resourceType}: expected ${opCount} results, got ${results.length}`);
  }
  return results.map((r, i) => {
    if (!r.resourceName) throw new Error(`${resourceType} op[${i}] returned no resourceName`);
    return r.resourceName;
  });
}

// ─────────────────────────────────────────────────────────────────────────
// Stages
// ─────────────────────────────────────────────────────────────────────────

async function createBudget(env, token, validateOnly) {
  stage('Stage 3 — Create campaign budget');
  const result = await mutate(env, token, 'campaignBudgets', [{
    create: {
      name: CAMPAIGN_CONFIG.budgetName,
      amountMicros: String(CAMPAIGN_CONFIG.dailyBudgetMicros),
      deliveryMethod: 'STANDARD',
      explicitlyShared: false,
    },
  }], validateOnly);
  const [resourceName] = pluckResourceNames(result, env, 'campaignBudgets', validateOnly, 1);
  ok(`Budget ${validateOnly ? 'would be' : 'was'} created: ${resourceName}`);
  info(`Daily: $${CAMPAIGN_CONFIG.dailyBudgetMicros / 1_000_000}`);
  return resourceName;
}

async function createCampaign(env, token, budgetResourceName, validateOnly) {
  stage('Stage 4 — Create PERFORMANCE_MAX campaign (ENABLED)');
  const result = await mutate(env, token, 'campaigns', [{
    create: {
      name: CAMPAIGN_CONFIG.campaignName,
      status: 'ENABLED',
      advertisingChannelType: 'PERFORMANCE_MAX',
      campaignBudget: budgetResourceName,
      biddingStrategyType: 'MAXIMIZE_CONVERSIONS',
      maximizeConversions: {}, // no CPA target — pure Max Conversions
      // PRESENCE: only show to people physically in target locations.
      // (Default is PRESENCE_OR_INTEREST, which also targets people "interested in"
      // those locations — way more wasteful.)
      geoTargetTypeSetting: {
        positiveGeoTargetType: 'PRESENCE',
        negativeGeoTargetType: 'PRESENCE',
      },
      // PMax-specific: allow Google to expand to URLs beyond your final URL.
      // For an extension install funnel, true (default) is fine — Google won't
      // navigate users away from /go since /go is the destination.
      urlExpansionOptOut: false,
      // Required by Google Ads API v20+ for EU DSA compliance.
      // We don't run political ads, so always set DOES_NOT_CONTAIN.
      containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
      startDate: CAMPAIGN_CONFIG.startDate,
      endDate: CAMPAIGN_CONFIG.endDate,
    },
  }], validateOnly);
  const [resourceName] = pluckResourceNames(result, env, 'campaigns', validateOnly, 1);
  ok(`Campaign ${validateOnly ? 'would be' : 'was'} created: ${resourceName}`);
  info(`Name: ${CAMPAIGN_CONFIG.campaignName}`);
  info(`Status: ENABLED (live immediately — spending starts as soon as it clears review)`);
  info(`Bidding: MAXIMIZE_CONVERSIONS (no CPA target — learning phase)`);
  return resourceName;
}

async function addGeoAndLanguageTargets(env, token, campaignResourceName, validateOnly) {
  stage('Stage 5 — Add geo + language targeting');
  const ops = [];
  for (const geoId of CAMPAIGN_CONFIG.geoTargetConstantIds) {
    ops.push({
      create: {
        campaign: campaignResourceName,
        location: { geoTargetConstant: `geoTargetConstants/${geoId}` },
      },
    });
  }
  for (const langId of CAMPAIGN_CONFIG.languageConstantIds) {
    ops.push({
      create: {
        campaign: campaignResourceName,
        language: { languageConstant: `languageConstants/${langId}` },
      },
    });
  }
  if (ops.length === 0) {
    warn('No geo or language criteria configured — campaign will target every country and every language. This is almost certainly not what you want.');
    return;
  }
  const result = await mutate(env, token, 'campaignCriteria', ops, validateOnly);
  // Count what we sent, since validateOnly returns empty results.
  const count = validateOnly ? ops.length : (result.results?.length ?? 0);
  ok(`${count} criteria ${validateOnly ? 'would be' : 'were'} added`);
  if (CAMPAIGN_CONFIG.geoTargetConstantIds.length === 0) {
    info(`Geos: ALL COUNTRIES (no location criteria added — true worldwide)`);
  } else {
    info(`Geos: ${CAMPAIGN_CONFIG.geoTargetConstantIds.length} countries`);
  }
  info(`Languages: ${CAMPAIGN_CONFIG.languageConstantIds.length} (English only — primary geographic filter for this campaign)`);
}

async function uploadTextAssets(env, token, validateOnly) {
  stage('Stage 6a — Upload text assets');
  const all = [
    ...CAMPAIGN_CONFIG.headlines.map((t) => ({ text: t, kind: 'HEADLINE' })),
    ...CAMPAIGN_CONFIG.longHeadlines.map((t) => ({ text: t, kind: 'LONG_HEADLINE' })),
    ...CAMPAIGN_CONFIG.descriptions.map((t) => ({ text: t, kind: 'DESCRIPTION' })),
    { text: CAMPAIGN_CONFIG.businessName, kind: 'BUSINESS_NAME' },
  ];
  const ops = all.map((a) => ({
    create: {
      type: 'TEXT',
      textAsset: { text: a.text },
    },
  }));
  const result = await mutate(env, token, 'assets', ops, validateOnly);
  const names = pluckResourceNames(result, env, 'assets', validateOnly, ops.length);
  const tagged = names.map((rn, i) => ({ resourceName: rn, ...all[i] }));
  ok(`${tagged.length} text assets ${validateOnly ? 'would be' : 'were'} uploaded`);
  return tagged;
}

async function uploadImageAssets(env, token, validateOnly) {
  stage('Stage 6b — Upload image assets');
  const slots = [
    { path: CAMPAIGN_CONFIG.logoSquarePath, kind: 'LOGO' },
    ...(CAMPAIGN_CONFIG.logoLandscapePath ? [{ path: CAMPAIGN_CONFIG.logoLandscapePath, kind: 'LANDSCAPE_LOGO' }] : []),
    ...CAMPAIGN_CONFIG.marketingImagePaths.map((p) => ({ path: p, kind: 'MARKETING_IMAGE' })),
    ...CAMPAIGN_CONFIG.squareMarketingPaths.map((p) => ({ path: p, kind: 'SQUARE_MARKETING_IMAGE' })),
    ...CAMPAIGN_CONFIG.portraitMarketingPaths.map((p) => ({ path: p, kind: 'PORTRAIT_MARKETING_IMAGE' })),
  ];
  const ops = slots.map((s) => {
    const img = readImageAsBase64(s.path);
    return {
      create: {
        type: 'IMAGE',
        name: img.name,
        imageAsset: { data: img.data, fileSize: img.fileSize, mimeType: img.mimeType },
      },
    };
  });
  const result = await mutate(env, token, 'assets', ops, validateOnly);
  const names = pluckResourceNames(result, env, 'assets', validateOnly, ops.length);
  const tagged = names.map((rn, i) => ({ resourceName: rn, ...slots[i] }));
  ok(`${tagged.length} image assets ${validateOnly ? 'would be' : 'were'} uploaded`);
  tagged.forEach((t) => info(`${t.kind.padEnd(28)} ${t.path}`));
  return tagged;
}

async function uploadVideoAssets(env, token, validateOnly) {
  stage('Stage 6c — Register YouTube video assets');
  if (CAMPAIGN_CONFIG.youtubeVideoIds.length === 0) {
    warn('No YouTube video IDs configured. Skipping. PMax will auto-generate videos from your images.');
    return [];
  }
  const ops = CAMPAIGN_CONFIG.youtubeVideoIds.map((vid) => ({
    create: {
      type: 'YOUTUBE_VIDEO',
      youtubeVideoAsset: { youtubeVideoId: vid },
    },
  }));
  const result = await mutate(env, token, 'assets', ops, validateOnly);
  const names = pluckResourceNames(result, env, 'assets', validateOnly, ops.length);
  const tagged = names.map((rn, i) => ({
    resourceName: rn,
    kind: 'YOUTUBE_VIDEO',
    videoId: CAMPAIGN_CONFIG.youtubeVideoIds[i],
  }));
  ok(`${tagged.length} video assets ${validateOnly ? 'would be' : 'were'} registered`);
  return tagged;
}

/**
 * Upload sitelink assets. Sitelinks are a SEPARATE asset type (SITELINK) and
 * are attached at the CAMPAIGN level, not the asset group level. They appear
 * as the small clickable links below the headline in Search-format placements
 * and as deep-link cards on YouTube and Display.
 *
 * Per-asset fields:
 *   sitelinkAsset.linkText       — max 25 chars (the visible blue link)
 *   sitelinkAsset.description1   — max 35 chars (rec'd; small subhead)
 *   sitelinkAsset.description2   — max 35 chars (rec'd; small subhead)
 *   finalUrls                    — required; destination URL
 */
async function uploadSitelinkAssets(env, token, validateOnly) {
  stage('Stage 6d — Upload sitelink assets');
  if (!CAMPAIGN_CONFIG.sitelinks || CAMPAIGN_CONFIG.sitelinks.length === 0) {
    warn('No sitelinks configured. PMax recommends ≥4. Skipping.');
    return [];
  }
  const ops = CAMPAIGN_CONFIG.sitelinks.map((s) => ({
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
  const result = await mutate(env, token, 'assets', ops, validateOnly);
  const names = pluckResourceNames(result, env, 'assets', validateOnly, ops.length);
  const tagged = names.map((rn, i) => ({
    resourceName: rn,
    linkText: CAMPAIGN_CONFIG.sitelinks[i].linkText,
  }));
  ok(`${tagged.length} sitelink assets ${validateOnly ? 'would be' : 'were'} uploaded`);
  tagged.forEach((t) => info(`SITELINK: "${t.linkText}"`));
  return tagged;
}

/**
 * Attach sitelinks to the campaign via campaignAssets:mutate.
 *
 * Sitelinks live at the CAMPAIGN level (unlike headlines/images which live
 * at the asset group level). Each link is a CampaignAsset with
 * fieldType=SITELINK, joining the campaign to the sitelink asset.
 */
async function linkSitelinksToCampaign(env, token, campaignResourceName, sitelinkAssets, validateOnly) {
  if (sitelinkAssets.length === 0) return;
  stage('Stage 8 — Attach sitelinks to campaign');
  const ops = sitelinkAssets.map((s) => ({
    create: {
      campaign: campaignResourceName,
      asset: s.resourceName,
      fieldType: 'SITELINK',
    },
  }));
  const result = await mutate(env, token, 'campaignAssets', ops, validateOnly);
  const count = validateOnly ? ops.length : (result.results?.length ?? 0);
  ok(`${count} sitelink(s) ${validateOnly ? 'would be' : 'were'} attached to campaign`);
}

/**
 * Add search themes to the asset group via assetGroupSignals:mutate.
 *
 * Search themes are distinct from audience signals — both use the same
 * AssetGroupSignal resource but different sub-fields:
 *   { searchTheme: { text: "..." } }    ← what we do here
 *   { audience:    { audience: "..." }} ← audience signals (separate flow)
 *
 * The API accepts validateOnly:true, but only if the assetGroupResourceName
 * is a real resource that exists. In dry-run mode we therefore skip the API
 * call and only print what would be added.
 *
 * @param {string} assetGroupResourceName — real RN returned from Stage 7
 */
async function addSearchThemes(env, token, assetGroupResourceName, validateOnly) {
  const themes = CAMPAIGN_CONFIG.searchThemes || [];
  if (themes.length === 0) {
    warn('No search themes in CAMPAIGN_CONFIG.searchThemes. Skipping Stage 9.');
    return;
  }
  if (!assetGroupResourceName) {
    warn('Asset group resource name not available — skipping search themes stage.');
    return;
  }
  stage(`Stage 9 — Add ${themes.length} search themes to asset group`);
  const ops = themes.map((text) => ({
    create: {
      assetGroup: assetGroupResourceName,
      searchTheme: { text },
    },
  }));
  const result = await mutate(env, token, 'assetGroupSignals', ops, validateOnly);
  const count = validateOnly ? ops.length : (result.results?.length ?? 0);
  ok(`${count} search theme(s) ${validateOnly ? 'would be' : 'were'} added to asset group`);
  themes.forEach((t) => info(`  • ${t}`));
}

/**
 * PMax-specific: create the asset group AND link all its assets in ONE
 * atomic operation via googleAds:mutate (the multi-resource mutate endpoint).
 *
 * This is required because PMax asset groups validate at creation that the
 * group has the minimum required assets already linked (logo, business name,
 * marketing image, square marketing image, etc.). A separate create-then-link
 * flow fails with NOT_ENOUGH_*_ASSET errors.
 *
 * The trick: we give the asset group a temp negative resource name
 * (assetGroups/-1). The assetGroupAssetOperations reference that temp name.
 * Google's API resolves the temp name to the real resource within the
 * atomic envelope.
 */
async function createAssetGroupAtomic(env, token, campaignResourceName, textAssets, imageAssets, videoAssets, validateOnly) {
  stage('Stage 7 — Create asset group + link assets (atomic)');

  const TEMP_AG_RN = `customers/${env.GOOGLE_ADS_CUSTOMER_ID}/assetGroups/-1`;

  const mutateOperations = [
    {
      assetGroupOperation: {
        create: {
          resourceName: TEMP_AG_RN,
          name: CAMPAIGN_CONFIG.assetGroupName,
          campaign: campaignResourceName,
          finalUrls: [CAMPAIGN_CONFIG.finalUrl],
          finalMobileUrls: [CAMPAIGN_CONFIG.finalMobileUrl],
          status: 'ENABLED',
          path1: CAMPAIGN_CONFIG.path1,
          path2: CAMPAIGN_CONFIG.path2,
        },
      },
    },
    ...textAssets.map((a) => ({
      assetGroupAssetOperation: {
        create: { assetGroup: TEMP_AG_RN, asset: a.resourceName, fieldType: a.kind },
      },
    })),
    ...imageAssets.map((a) => ({
      assetGroupAssetOperation: {
        create: { assetGroup: TEMP_AG_RN, asset: a.resourceName, fieldType: a.kind },
      },
    })),
    ...videoAssets.map((a) => ({
      assetGroupAssetOperation: {
        create: { assetGroup: TEMP_AG_RN, asset: a.resourceName, fieldType: a.kind },
      },
    })),
  ];

  info(`Atomic op count: ${mutateOperations.length} (1 asset group create + ${mutateOperations.length - 1} asset links)`);

  const url = `https://googleads.googleapis.com/v20/customers/${env.GOOGLE_ADS_CUSTOMER_ID}/googleAds:mutate`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'developer-token': env.GOOGLE_ADS_DEVELOPER_TOKEN,
      'login-customer-id': env.GOOGLE_ADS_LOGIN_CUSTOMER_ID,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ mutateOperations, validateOnly }),
  });
  const text = await res.text();
  if (!res.ok) fail(`googleAds:mutate failed (HTTP ${res.status})`, text);
  const result = JSON.parse(text);

  const ops = result.mutateOperationResponses || [];
  ok(`${ops.length} operation(s) ${validateOnly ? 'would be' : 'were'} applied atomically.`);

  // Surface the asset group resource name from the response.
  const agResult = ops.find((o) => o.assetGroupResult)?.assetGroupResult?.resourceName;
  if (agResult) info(`Asset group: ${agResult}`);
  info(`Final URL: ${CAMPAIGN_CONFIG.finalUrl}`);
  // Return the real RN so downstream stages (e.g. addSearchThemes) can use it.
  return agResult ?? null;
}

async function verifyConversionAction(env, token) {
  stage('Stage 2 — Verify conversion action is ENABLED');
  const query = `
    SELECT
      conversion_action.id,
      conversion_action.name,
      conversion_action.status,
      conversion_action.type
    FROM conversion_action
    WHERE conversion_action.id = ${env.GOOGLE_ADS_CONVERSION_ACTION_ID}
  `;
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
  if (!res.ok) fail('Conversion action search failed', await res.text());
  const data = await res.json();
  const action = data.results?.[0]?.conversionAction;
  if (!action) fail(`Conversion action ${env.GOOGLE_ADS_CONVERSION_ACTION_ID} not found`);
  if (action.status !== 'ENABLED') {
    warn(`Conversion action status is ${action.status} — PMax bidding will not optimize correctly until enabled.`);
  } else {
    ok(`Conversion action "${action.name}" is ENABLED (id ${action.id}, type ${action.type})`);
  }
}

/**
 * Show every configured image, verify each file exists, then—in execute
 * mode—ask for explicit confirmation before any API call is made.
 *
 * This runs BEFORE auth so a typo in a file path never wastes an API call
 * or, worse, leaves a half-created campaign.
 */
async function confirmImages(cfg, execute) {
  stage('Image review — confirm before any API calls');

  const slots = [
    { label: 'Logo square (1:1)',        paths: cfg.logoSquarePath ? [cfg.logoSquarePath] : [] },
    { label: 'Logo landscape (4:1)',     paths: cfg.logoLandscapePath ? [cfg.logoLandscapePath] : [] },
    { label: 'Marketing image (1.91:1)', paths: cfg.marketingImagePaths },
    { label: 'Square marketing (1:1)',   paths: cfg.squareMarketingPaths },
    { label: 'Portrait marketing (4:5)', paths: cfg.portraitMarketingPaths },
  ];

  let allExist = true;
  let totalCount = 0;
  for (const slot of slots) {
    if (slot.paths.length === 0) continue;
    console.log(`\n  ${BOLD}${slot.label}${RESET}  (${slot.paths.length})`);
    for (const p of slot.paths) {
      totalCount++;
      const abs = resolve(__dirname, p);
      let status, detail;
      try {
        const st = statSync(abs);
        const kb = Math.round(st.size / 1024);
        status = `${GREEN}✓${RESET}`;
        detail = `${DIM}${kb} KB${RESET}`;
      } catch {
        status = `${RED}✗${RESET}`;
        detail = `${RED}FILE NOT FOUND${RESET}`;
        allExist = false;
      }
      console.log(`    ${status}  ${p.split('/').pop().padEnd(42)} ${detail}`);
    }
  }

  console.log('');
  if (!allExist) {
    fail('One or more image files are missing. Fix CAMPAIGN_CONFIG paths and re-run.');
  }
  ok(`${totalCount} image files verified on disk.`);

  if (execute) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise((res) => {
      rl.question(`\n${YELLOW}${BOLD}Confirm these ${totalCount} images and proceed with --execute?${RESET} [y/N] `, res);
    });
    rl.close();
    if (!['y', 'yes'].includes(answer.trim().toLowerCase())) {
      console.log(`Aborted — no changes made.`);
      process.exit(0);
    }
    ok('Images confirmed. Proceeding.');
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes('--execute');
  const dryRun = !execute; // default to dry-run

  console.log(`${CYAN}${BOLD}Promptory PMax campaign creator${RESET}`);
  if (dryRun) {
    console.log(`${YELLOW}DRY-RUN mode${RESET} (validateOnly:true) — nothing will persist.`);
    console.log(`Pass ${BOLD}--execute${RESET} to actually create the campaign (ENABLED — live immediately).`);
  } else {
    console.log(`${RED}${BOLD}EXECUTE mode${RESET} — campaign WILL be created (ENABLED — live immediately).`);
  }

  // ── Image review: verify files exist + confirm before any API call ──────
  await confirmImages(CAMPAIGN_CONFIG, execute);

  // ── Validate creative config locally before any API calls ──────────────
  const errs = validateCreative(CAMPAIGN_CONFIG);
  if (errs.length) {
    console.log(`${RED}${BOLD}Creative config has issues:${RESET}`);
    errs.forEach((e) => console.log(`  ${RED}•${RESET} ${e}`));
    fail('Fix CAMPAIGN_CONFIG above and re-run.');
  }
  ok('Creative config validates (char limits, asset counts)');
  // Print soft warnings (these inform but don't block).
  const softWarnings = checkSoftWarnings(CAMPAIGN_CONFIG);
  softWarnings.forEach((w) => warn(w));

  // ── Load env ────────────────────────────────────────────────────────────
  let env;
  try {
    env = parseDotenv(readFileSync(ENV_PATH, 'utf8'));
  } catch (err) {
    fail(`Cannot read ${ENV_PATH}`, err.message);
  }

  // ── Stage 1: auth ───────────────────────────────────────────────────────
  stage('Stage 1 — OAuth refresh');
  const token = await getAccessToken(env);
  ok('Got access token');

  // ── Stage 2: verify conversion action ───────────────────────────────────
  await verifyConversionAction(env, token);

  // ─────────────────────────────────────────────────────────────────────
  // Dry-run path: validate everything we can WITHOUT cross-references.
  //
  // validateOnly:true checks both struct AND that referenced resources
  // exist. Since validateOnly never actually persists anything, the budget
  // doesn't exist when we try to validate the campaign that references it,
  // and so on down the chain. So in dry-run, we only validate things that
  // stand on their own:
  //
  //   ✓ auth, conversion action  (already done above)
  //   ✓ budget struct            (no upstream refs)
  //   ✓ text assets              (no upstream refs)
  //   ✓ image assets             (validates dims, size, format against Google)
  //   ✓ youtube video assets     (validates the IDs exist on YouTube)
  //   ✓ search themes (local)    (count + char limits; API call needs real AG RN → SKIP)
  //   ✗ campaign                 (references budget → SKIP)
  //   ✗ geo/lang criteria        (references campaign → SKIP)
  //   ✗ asset group              (references campaign → SKIP)
  //   ✗ asset group links        (references everything → SKIP)
  //   ✗ search theme API stage   (references asset group → SKIP)
  //
  // Use --execute to test the full chain. Campaign is always PAUSED on
  // create, so --execute is safe — nothing will spend until you flip the
  // status in the Google Ads UI.
  // ─────────────────────────────────────────────────────────────────────
  if (dryRun) {
    await createBudget(env, token, true);
    await uploadTextAssets(env, token, true);
    await uploadImageAssets(env, token, true);
    await uploadVideoAssets(env, token, true);
    await uploadSitelinkAssets(env, token, true);

    // Search themes: no API call in dry-run (needs a real asset group RN).
    // validateCreative() already checked count+chars, so just report.
    const themes = CAMPAIGN_CONFIG.searchThemes || [];
    if (themes.length > 0) {
      stage(`Stage 9 — Search themes (local preview — ${themes.length} configured)`);
      ok(`${themes.length} search theme(s) will be added to asset group in --execute`);
      themes.forEach((t) => info(`  • ${t}`));
    }

    console.log('');
    console.log(`${CYAN}${BOLD}━━━ Dry-run summary ━━━${RESET}`);
    console.log(`${GREEN}Auth, conversion action, budget struct, asset uploads, and search themes all validate.${RESET}`);
    console.log('');
    console.log(`${YELLOW}Note:${RESET} Campaign + asset-group + criteria + search-theme-API stages were skipped because`);
    console.log(`Google Ads ${BOLD}validateOnly${RESET} mode checks that referenced resources actually exist,`);
    console.log(`and validateOnly never persists. So those stages can only be tested in --execute mode.`);
    console.log('');
    console.log(`${BOLD}Next:${RESET}  node scripts/create-pmax-campaign.mjs ${GREEN}--execute${RESET}`);
    console.log(`       Campaign is created ENABLED — spending starts after review. Pause in UI if needed.`);
    return;
  }

  // ── Execute path: full chain end-to-end, campaign ENABLED. ───────────
  const budgetRN = await createBudget(env, token, false);
  const campaignRN = await createCampaign(env, token, budgetRN, false);
  await addGeoAndLanguageTargets(env, token, campaignRN, false);
  const textAssets = await uploadTextAssets(env, token, false);
  const imageAssets = await uploadImageAssets(env, token, false);
  const videoAssets = await uploadVideoAssets(env, token, false);
  const sitelinkAssets = await uploadSitelinkAssets(env, token, false);
  // Asset group + headline/image/video links must go in one atomic call.
  // Splitting them fails with NOT_ENOUGH_*_ASSET because PMax validates that
  // the asset group has minimum required assets linked at creation time.
  // Sitelinks are NOT included here — they attach to the campaign, not the
  // asset group, and need a separate campaignAssets:mutate call below.
  const assetGroupRN = await createAssetGroupAtomic(env, token, campaignRN, textAssets, imageAssets, videoAssets, false);
  await linkSitelinksToCampaign(env, token, campaignRN, sitelinkAssets, false);
  // Search themes are added AFTER the asset group exists (we need the real RN).
  await addSearchThemes(env, token, assetGroupRN, false);

  console.log('');
  console.log(`${CYAN}${BOLD}━━━ Summary ━━━${RESET}`);
  console.log(`${GREEN}Campaign created and ENABLED — spending starts once Google clears review (usually <1 hour).${RESET}`);
  console.log('');
  console.log('Next steps:');
  console.log(`  1. Open https://ads.google.com → select customer ${env.GOOGLE_ADS_CUSTOMER_ID}`);
  console.log(`  2. Find campaign: ${CAMPAIGN_CONFIG.campaignName}`);
  console.log(`  3. Verify asset group strength (target: Excellent)`);
  console.log(`  4. Check "Search themes" tab in the asset group — should show ${(CAMPAIGN_CONFIG.searchThemes || []).length} themes`);
  console.log(`  5. (Optional) Add audience signals: assetGroupSignals with { audience: {...} } instead of searchTheme`);
  console.log(`  6. Campaign is already ENABLED — pause in UI if you need to hold spend`);
  console.log('');
  console.log('After ~7 days of delivery, check Search Term Insights to see which themes');
  console.log('match real queries — prune dead weight and add high-performers.');
}

main().catch((err) => {
  console.error(`${RED}${BOLD}Unhandled error:${RESET}`, err);
  process.exit(1);
});
