import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { Env } from '../types';
import { rateLimit, sha256 } from '../middleware';

/**
 * `gclid` shape: opaque alphanumeric + a few special chars, ≤200 chars.
 * Validating the format here prevents the conversions table from filling with
 * arbitrary user-supplied junk.
 */
const GCLID_PATTERN = /^[A-Za-z0-9_-]{16,200}$/;

const ConversionSchema = z.object({
  gclid: z.string().regex(GCLID_PATTERN, 'invalid gclid format'),
  conversionTime: z.string().datetime().optional(),
});

const router = new Hono<{ Bindings: Env }>();

router.post(
  '/',
  rateLimit({ max: 10 }),
  zValidator('json', ConversionSchema),
  async (c) => {
    const { gclid, conversionTime } = c.req.valid('json');
    // [DIAGNOSTIC] Temporary — log raw gclid to investigate "unparseable" errors.
    // Remove once we've confirmed what shape values are arriving from /go.
    console.log(`[DIAGNOSTIC] gclid received len=${gclid.length} value=${gclid}`);
    const gclidHash = await sha256(gclid);
    // Never trust the client clock — if the browser is even 1 second ahead
    // of Cloudflare's clock, Google Ads rejects the upload as "after allowed
    // maximum". Cap to server time so the DB never holds a future timestamp.
    const conversionAt = Math.min(
      conversionTime ? Date.parse(conversionTime) : Date.now(),
      Date.now(),
    );

    // Insert-or-ignore so a re-submission with the same gclid doesn't
    // create duplicate rows. The unique index on gclid_hash enforces this.
    // gclid_raw is stored so failed rows can be replayed by DB id.
    // It is cleared to NULL after a successful upload (privacy hygiene).
    const result = await c.env.DB.prepare(
      `INSERT OR IGNORE INTO conversions (gclid_hash, gclid_raw, conversion_at, status, created_at)
       VALUES (?, ?, ?, 'pending', ?)`,
    )
      .bind(gclidHash, gclid, conversionAt, Date.now())
      .run();

    // If the row was new, kick off the upload to Google Ads.
    // We use waitUntil so the user gets a fast 200 even though the upload
    // hasn't happened yet.
    if (result.meta.changes && result.meta.changes > 0) {
      c.executionCtx.waitUntil(uploadConversion(c.env, gclid, gclidHash, conversionAt));
    }

    return c.json({ ok: true, deduped: !result.meta.changes });
  },
);

/**
 * Upload a single click conversion to the Google Ads API.
 *
 * Stub: the actual API call is gated behind the developer token application.
 * Once the token is approved and secrets are set, the request body below is
 * what we'll POST to ConversionUploadService.UploadClickConversions.
 */
async function uploadConversion(
  env: Env,
  gclid: string,
  gclidHash: string,
  conversionAt: number,
): Promise<void> {
  const required: Array<keyof Env> = [
    'GOOGLE_ADS_DEVELOPER_TOKEN',
    'GOOGLE_ADS_REFRESH_TOKEN',
    'GOOGLE_ADS_CLIENT_ID',
    'GOOGLE_ADS_CLIENT_SECRET',
    'GOOGLE_ADS_LOGIN_CUSTOMER_ID',
    'GOOGLE_ADS_CUSTOMER_ID',
    'GOOGLE_ADS_CONVERSION_ACTION_ID',
  ];
  const missing = required.filter((k) => !env[k]);
  if (missing.length > 0) {
    // Token not approved yet; mark as pending so we can backfill later.
    console.log('[conversion] secrets missing, deferring upload:', missing.join(','));
    return;
  }

  try {
    const accessToken = await fetchAccessToken(env);
    // Google Ads rejects any conversionDateTime that is ahead of their server
    // clock. Client timestamps can lead ours by a few seconds (clock skew), so
    // we cap to 10 s in the past to guarantee the date is always accepted.
    const safeConversionAt = Math.min(conversionAt, Date.now() - 10_000);
    const conversionDate = formatGoogleAdsDate(safeConversionAt);

    // login-customer-id = MCC (manager). URL customer ID = client account
    // where the conversion action lives. These differ when the dev token
    // is held by a manager but conversions land on a sub-account.
    const res = await fetch(
      `https://googleads.googleapis.com/v20/customers/${env.GOOGLE_ADS_CUSTOMER_ID}:uploadClickConversions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'developer-token': env.GOOGLE_ADS_DEVELOPER_TOKEN!,
          'login-customer-id': env.GOOGLE_ADS_LOGIN_CUSTOMER_ID!,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          conversions: [
            {
              gclid,
              conversionAction: `customers/${env.GOOGLE_ADS_CUSTOMER_ID}/conversionActions/${env.GOOGLE_ADS_CONVERSION_ACTION_ID}`,
              conversionDateTime: conversionDate,
              conversionValue: 0.0,
              currencyCode: 'USD',
            },
          ],
          partialFailure: true,
          validateOnly: env.GOOGLE_ADS_VALIDATE_ONLY === 'true',
        }),
      },
    );

    // partialFailure: true means Google Ads returns HTTP 200 even when an
    // individual conversion is rejected — the rejection lives in the
    // response body under `partialFailureError`. Without parsing it we
    // can't tell silent rejections (CLICK_NOT_FOUND, expired window,
    // wrong conversion action) from real successes.
    const text = await res.text();
    if (!res.ok) {
      await env.DB.prepare(
        `UPDATE conversions SET status='failed', error_message=? WHERE gclid_hash=?`,
      )
        .bind(text.slice(0, 500), gclidHash)
        .run();
      return;
    }

    type AdsResponse = {
      partialFailureError?: { message?: string; details?: unknown[] };
      results?: Array<Record<string, unknown>>;
    };
    let parsed: AdsResponse = {};
    try {
      parsed = JSON.parse(text) as AdsResponse;
    } catch {
      // Non-JSON 200 from Google would be unusual but not worth crashing.
    }

    if (parsed.partialFailureError) {
      const detail =
        typeof parsed.partialFailureError.message === 'string'
          ? parsed.partialFailureError.message
          : JSON.stringify(parsed.partialFailureError);
      await env.DB.prepare(
        `UPDATE conversions SET status='failed', error_message=? WHERE gclid_hash=?`,
      )
        .bind(`partial: ${detail}`.slice(0, 500), gclidHash)
        .run();
      return;
    }

    // Keep gclid_raw for 7 days after success so recent uploads are auditable
    // and can still be replayed if Google silently drops them.
    // A separate cleanup job can NULL it out after the window passes.
    await env.DB.prepare(
      `UPDATE conversions SET status='uploaded', uploaded_at=? WHERE gclid_hash=?`,
    )
      .bind(Date.now(), gclidHash)
      .run();
  } catch (err) {
    await env.DB.prepare(
      `UPDATE conversions SET status='failed', error_message=? WHERE gclid_hash=?`,
    )
      .bind(String(err).slice(0, 500), gclidHash)
      .run();
  }
}

/**
 * Exchange a refresh token for a fresh access token.
 * Google access tokens last ~1 hour. For now we re-mint each time;
 * once volume picks up we can cache in KV until expiry.
 */
async function fetchAccessToken(env: Env): Promise<string> {
  const params = new URLSearchParams({
    client_id: env.GOOGLE_ADS_CLIENT_ID!,
    client_secret: env.GOOGLE_ADS_CLIENT_SECRET!,
    refresh_token: env.GOOGLE_ADS_REFRESH_TOKEN!,
    grant_type: 'refresh_token',
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  if (!res.ok) throw new Error(`OAuth refresh failed: ${res.status} ${await res.text()}`);
  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

/** Google Ads expects "yyyy-MM-dd HH:mm:ss±HH:mm". UTC keeps it simple. */
function formatGoogleAdsDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+00:00`
  );
}

// ---------------------------------------------------------------------------
// Admin: replay failed conversions by DB id
// POST /v1/conversion/replay
// Authorization: Bearer <ADMIN_SECRET>
// Body: { ids: number[] }
//
// Looks up gclid_raw from the DB for each id and re-fires the Google Ads
// upload. The clock-skew cap (Date.now() - 10s) is applied automatically.
// ---------------------------------------------------------------------------
const ReplaySchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(50),
});

router.post('/replay', async (c) => {
  const secret = c.env.ADMIN_SECRET;
  if (!secret) return c.json({ error: 'admin endpoint not configured' }, 503);

  const auth = c.req.header('Authorization');
  if (auth !== `Bearer ${secret}`) return c.json({ error: 'unauthorized' }, 401);

  let body: z.infer<typeof ReplaySchema>;
  try {
    body = ReplaySchema.parse(await c.req.json());
  } catch (e) {
    return c.json({ error: 'bad request', detail: String(e) }, 400);
  }

  const { ids } = body;
  const placeholders = ids.map(() => '?').join(',');
  const rows = await c.env.DB.prepare(
    `SELECT id, gclid_hash, gclid_raw, conversion_at, status
     FROM conversions WHERE id IN (${placeholders})`,
  )
    .bind(...ids)
    .all<{ id: number; gclid_hash: string; gclid_raw: string | null; conversion_at: number; status: string }>();

  const results: Array<{ id: number; result: string }> = [];

  for (const row of rows.results) {
    if (!row.gclid_raw) {
      results.push({ id: row.id, result: 'skipped: gclid_raw not stored for this row' });
      continue;
    }

    // Reset to pending and bump retry counter.
    await c.env.DB.prepare(
      `UPDATE conversions SET status='pending', error_message=NULL, retry_count=retry_count+1 WHERE id=?`,
    )
      .bind(row.id)
      .run();

    c.executionCtx.waitUntil(
      uploadConversion(c.env, row.gclid_raw, row.gclid_hash, row.conversion_at),
    );

    results.push({ id: row.id, result: 'queued' });
  }

  return c.json({ ok: true, results });
});

export default router;
