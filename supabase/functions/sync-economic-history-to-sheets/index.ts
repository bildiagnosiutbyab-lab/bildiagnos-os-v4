import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";

const ORIGIN = "https://bildiagnosiutbyab-lab.github.io";
const headers = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "access-control-allow-origin": ORIGIN,
  "access-control-allow-methods": "POST,OPTIONS",
  "access-control-allow-headers": "authorization,apikey,content-type,x-client-info",
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
const encoder = new TextEncoder();
const sheetHeaders = [
  "Periodo", "Meta anual sin IVA (kr)", "Meta mensual sin IVA (kr)",
  "Facturación sin IVA (kr)", "IVA (kr)", "Facturación con IVA (kr)",
  "Dinero cobrado (kr)", "Facturas pendientes (kr)", "Meta alcanzada (%)",
  "Horas trabajadas", "Horas facturadas", "Correcciones",
  "Facturación acumulada anual (kr)",
];

function requiredEnv(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error("Missing configuration: " + name);
  return value;
}

function base64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function decodeBase64(value: string) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function googleAccessToken(serviceAccount: Record<string, string>) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const assertionHeader = base64Url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const assertionClaims = base64Url(encoder.encode(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/spreadsheets",
    aud: serviceAccount.token_uri || "https://oauth2.googleapis.com/token",
    iat: issuedAt,
    exp: issuedAt + 3600,
  })));
  const unsignedAssertion = `${assertionHeader}.${assertionClaims}`;
  const pem = String(serviceAccount.private_key || "").replace(/\\n/g, "\n");
  const der = decodeBase64(pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, ""));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsignedAssertion)));
  const response = await fetch(serviceAccount.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsignedAssertion}.${base64Url(signature)}`,
    }),
  });
  const payload = await response.json();
  if (!response.ok || !payload.access_token) throw new Error("Google authorization failed");
  return payload.access_token as string;
}

function validateReport(report: any) {
  const year = Number(report?.year);
  const months = report?.months;
  if (!Number.isInteger(year) || year < 1900 || year > 2200 || !Array.isArray(months) || months.length !== 12) return false;
  return months.every((month: any, index: number) => {
    const key = `${year}-${String(index + 1).padStart(2, "0")}`;
    return month?.key === key && [
      month.monthlyGoal, month.revenue, month.vat, month.grossRevenue,
      month.collected, month.invoicePending, month.percent,
      month.hoursWorked, month.hoursBilled, month.correctionCount,
    ].every((value) => Number.isFinite(Number(value)) && Number(value) >= 0);
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply({ ok: false, error: "Method not allowed" }, 405);
  if (req.headers.get("origin") && req.headers.get("origin") !== ORIGIN) return reply({ ok: false, error: "Origin not allowed" }, 403);

  const authorization = req.headers.get("authorization") || "";
  const accessToken = authorization.replace(/^Bearer\s+/i, "");
  if (!accessToken) return reply({ ok: false, error: "Authentication required" }, 401);

  try {
    const supabase = createClient(requiredEnv("SUPABASE_URL"), requiredEnv("SUPABASE_ANON_KEY"), {
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData, error: userError } = await supabase.auth.getUser(accessToken);
    if (userError || !userData.user) return reply({ ok: false, error: "Authentication required" }, 401);
    const { data: memberships, error: membershipError } = await supabase.from("workshop_members")
      .select("role").eq("user_id", userData.user.id);
    if (membershipError || !memberships?.some((membership) => membership.role === "owner")) {
      return reply({ ok: false, error: "Workshop owner access required" }, 403);
    }

    const body = await req.json();
    const report = body?.report;
    if (!validateReport(report)) return reply({ ok: false, error: "Invalid monthly history payload" }, 400);

    const spreadsheetId = requiredEnv("GOOGLE_SHEETS_SPREADSHEET_ID");
    const serviceAccount = JSON.parse(requiredEnv("GOOGLE_SERVICE_ACCOUNT_JSON"));
    const googleToken = await googleAccessToken(serviceAccount);
    const baseUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values`;
    const readUrl = `${baseUrl}/${encodeURIComponent("'Economía'!G1:S1000")}?majorDimension=ROWS`;
    const existingResponse = await fetch(readUrl, { headers: { Authorization: `Bearer ${googleToken}` } });
    const existingPayload = await existingResponse.json();
    if (!existingResponse.ok) throw new Error("Could not read the economic history sheet");
    const existingRows: unknown[][] = existingPayload.values || [];
    const firstCell = existingRows[0]?.[0];
    const hasHeader = firstCell === sheetHeaders[0];
    const rowsByMonth = new Map<string, number>();
    existingRows.forEach((row, index) => {
      if (index > 0 && typeof row[0] === "string" && /^\d{4}-\d{2}$/.test(row[0])) rowsByMonth.set(row[0], index + 1);
    });
    let appendRow = Math.max(2, existingRows.length + 1);
    const updates: Array<{ range: string; values: unknown[][] }> = [];
    if (!hasHeader) updates.push({ range: "'Economía'!G1:S1", values: [sheetHeaders] });
    let cumulativeRevenue = 0;
    report.months.forEach((month: any, index: number) => {
      cumulativeRevenue += Number(month.revenue || 0);
      const row = [
        month.key, Number(report.annualGoal || 0), Number(month.monthlyGoal || 0),
        Number(month.revenue || 0), Number(month.vat || 0), Number(month.grossRevenue || 0),
        Number(month.collected || 0), Number(month.invoicePending || 0), Number(month.percent || 0),
        Number(month.hoursWorked || 0), Number(month.hoursBilled || 0),
        Number(month.correctionCount || 0), cumulativeRevenue,
      ];
      const rowNumber = rowsByMonth.get(month.key) || appendRow++;
      updates.push({ range: `'Economía'!G${rowNumber}:S${rowNumber}`, values: [row] });
    });
    const writeResponse = await fetch(`${baseUrl}:batchUpdate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${googleToken}`, "content-type": "application/json" },
      body: JSON.stringify({ valueInputOption: "RAW", data: updates }),
    });
    if (!writeResponse.ok) throw new Error("Google Sheets rejected the economic history update");
    return reply({ ok: true, year: report.year, syncedMonths: report.months.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Economic history sync failed";
    const status = message.startsWith("Missing configuration:") ? 503 : 502;
    return reply({ ok: false, error: status === 503 ? "Google Sheets sync is not configured" : message }, status);
  }
});
