import { getDb } from '@/lib/db';
import { SosAlert, SosStatus } from '@/types';
import { haversineDistanceKm } from '@/services/intelligence/persistenceEngine';

export const SOS_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Key',
};

export interface NormalizedSosInput {
  externalId: string | null;
  senderName: string;
  phone: string | null;
  deviceId: string | null;
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  locationName: string;
  emergencyType: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  message: string;
  batteryPct: number | null;
  mediaUrl: string | null;
  status: SosStatus;
  source: string;
  createdAt: string;
  rawPayload: string;
}

function toFiniteNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function normalizeSeverity(raw: unknown): 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' {
  const s = String(raw || '').toUpperCase();
  if (s === 'HIGH' || s === 'URGENT') return 'HIGH';
  if (s === 'MEDIUM' || s === 'MODERATE') return 'MEDIUM';
  if (s === 'LOW' || s === 'INFO') return 'LOW';
  return 'CRITICAL';
}

function normalizeStatus(raw: unknown): SosStatus {
  const s = String(raw || '').toUpperCase();
  if (s === 'ACKNOWLEDGED' || s === 'ACK') return 'ACKNOWLEDGED';
  if (s === 'DISPATCHED') return 'DISPATCHED';
  if (s === 'RESOLVED' || s === 'CLOSED' || s === 'DISMISSED') return 'RESOLVED';
  return 'ACTIVE';
}

function resolveLocationName(lat: number, lon: number): string {
  try {
    const db = getDb();
    const facilities = db
      .prepare(`SELECT name, state, latitude, longitude FROM industrial_facilities`)
      .all() as Array<{ name: string; state: string; latitude: number; longitude: number }>;
    let closest: { name: string; state: string; distKm: number } | null = null;
    for (const f of facilities) {
      const distKm = haversineDistanceKm(lat, lon, f.latitude, f.longitude);
      if (!closest || distKm < closest.distKm) {
        closest = { name: f.name, state: f.state, distKm };
      }
    }
    if (closest && closest.distKm <= 15) {
      return `Near ${closest.name}, ${closest.state} (${closest.distKm.toFixed(1)} km)`;
    }
  } catch {}
  return `${lat.toFixed(4)}°N, ${lon.toFixed(4)}°E`;
}

export function normalizeMobileSosPayload(
  raw: any,
  defaultSource: string = 'MOBILE_HTTP'
): NormalizedSosInput | null {
  if (!raw || typeof raw !== 'object') return null;

  const lat = toFiniteNumber(
    raw.latitude ?? raw.lat ?? raw.coords?.latitude ?? raw.coords?.lat ?? raw.location?.latitude ?? raw.location?.lat
  );
  const lng = toFiniteNumber(
    raw.longitude ??
      raw.lng ??
      raw.lon ??
      raw.coords?.longitude ??
      raw.coords?.lng ??
      raw.coords?.lon ??
      raw.location?.longitude ??
      raw.location?.lng ??
      raw.location?.lon
  );

  if (lat === null || lng === null) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;

  const rawExternalId = raw.external_id ?? raw.externalId ?? raw.id ?? raw.sos_id ?? null;
  const externalId = rawExternalId !== null && String(rawExternalId).trim() ? String(rawExternalId).trim() : null;

  const senderName = String(
    raw.sender_name ?? raw.senderName ?? raw.name ?? raw.user_name ?? raw.userName ?? raw.reporter ?? 'Mobile Reporter'
  ).trim() || 'Mobile Reporter';

  const phoneRaw = raw.phone ?? raw.mobile ?? raw.phone_number ?? raw.contact ?? null;
  const phone = phoneRaw !== null && String(phoneRaw).trim() ? String(phoneRaw).trim() : null;

  const deviceRaw = raw.device_id ?? raw.deviceId ?? raw.device ?? null;
  const deviceId = deviceRaw !== null && String(deviceRaw).trim() ? String(deviceRaw).trim() : null;

  const accuracyMeters = toFiniteNumber(raw.accuracy_m ?? raw.accuracy ?? raw.coords?.accuracy ?? null);
  const batteryRaw = toFiniteNumber(raw.battery_pct ?? raw.battery ?? raw.batteryLevel ?? null);
  const batteryPct = batteryRaw !== null ? Math.max(0, Math.min(100, Math.round(batteryRaw))) : null;

  const mediaRaw = raw.media_url ?? raw.image_url ?? raw.photo_url ?? raw.mediaUrl ?? null;
  const mediaUrl = mediaRaw !== null && String(mediaRaw).trim() ? String(mediaRaw).trim() : null;

  const explicitLoc = raw.location_name ?? raw.locationName ?? raw.address ?? raw.place ?? '';
  const locationName = String(explicitLoc).trim() || resolveLocationName(lat, lng);

  const emergencyType = String(
    raw.emergency_type ?? raw.emergencyType ?? raw.type ?? raw.category ?? 'FIRE_SOS'
  )
    .trim()
    .toUpperCase() || 'FIRE_SOS';

  const severity = normalizeSeverity(raw.severity ?? raw.priority ?? 'CRITICAL');
  const message = String(
    raw.message ?? raw.description ?? raw.note ?? raw.details ?? raw.text ?? 'Emergency SOS triggered from mobile device'
  ).trim() || 'Emergency SOS triggered from mobile device';

  const status = normalizeStatus(raw.status);
  const createdRaw = raw.created_at ?? raw.createdAt ?? raw.timestamp ?? null;
  let createdAt = new Date().toISOString();
  if (createdRaw) {
    const d = new Date(createdRaw);
    if (!isNaN(d.getTime())) {
      createdAt = d.toISOString();
    }
  }

  return {
    externalId,
    senderName,
    phone,
    deviceId,
    latitude: lat,
    longitude: lng,
    accuracyMeters,
    locationName,
    emergencyType,
    severity,
    message,
    batteryPct,
    mediaUrl,
    status,
    source: String(raw.source || defaultSource),
    createdAt,
    rawPayload: JSON.stringify(raw),
  };
}

export function dbRowToSosAlert(row: Record<string, any>): SosAlert {
  return {
    id: String(row.id),
    externalId: row.external_id ?? null,
    sosCode: String(row.sos_code),
    senderName: String(row.sender_name || 'Mobile Reporter'),
    phone: row.phone ?? null,
    deviceId: row.device_id ?? null,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    accuracyMeters: row.accuracy_m !== null && row.accuracy_m !== undefined ? Number(row.accuracy_m) : null,
    locationName: String(row.location_name || `${Number(row.latitude).toFixed(4)}°N, ${Number(row.longitude).toFixed(4)}°E`),
    emergencyType: String(row.emergency_type || 'FIRE_SOS'),
    severity: normalizeSeverity(row.severity),
    message: String(row.message || 'Emergency SOS triggered from mobile device'),
    batteryPct: row.battery_pct !== null && row.battery_pct !== undefined ? Number(row.battery_pct) : null,
    mediaUrl: row.media_url ?? null,
    status: normalizeStatus(row.status),
    source: String(row.source || 'MOBILE_HTTP'),
    createdAt: String(row.created_at),
    acknowledgedAt: row.acknowledged_at ?? null,
    resolvedAt: row.resolved_at ?? null,
  };
}

export function upsertSosAlert(input: NormalizedSosInput): { alert: SosAlert; created: boolean } {
  const db = getDb();

  if (input.externalId) {
    const existing = db
      .prepare(`SELECT * FROM sos_alerts WHERE external_id = ?`)
      .get(input.externalId) as Record<string, any> | undefined;

    if (existing) {
      db.prepare(`
        UPDATE sos_alerts SET
          sender_name = ?,
          phone = ?,
          device_id = ?,
          latitude = ?,
          longitude = ?,
          accuracy_m = ?,
          location_name = ?,
          emergency_type = ?,
          severity = ?,
          message = ?,
          battery_pct = ?,
          media_url = ?,
          raw_payload = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        input.senderName,
        input.phone,
        input.deviceId,
        input.latitude,
        input.longitude,
        input.accuracyMeters,
        input.locationName,
        input.emergencyType,
        input.severity,
        input.message,
        input.batteryPct,
        input.mediaUrl,
        input.rawPayload,
        existing.id
      );

      const updated = db.prepare(`SELECT * FROM sos_alerts WHERE id = ?`).get(existing.id) as Record<string, any>;
      return { alert: dbRowToSosAlert(updated), created: false };
    }
  }

  const rand = Math.floor(100 + Math.random() * 900);
  const tsSuffix = Date.now().toString().slice(-6);
  const id = `SOS-${Date.now()}-${rand}`;
  const sosCode = `SOS-${tsSuffix.slice(-4)}-${rand}`;

  db.prepare(`
    INSERT INTO sos_alerts (
      id, external_id, sos_code, sender_name, phone, device_id,
      latitude, longitude, accuracy_m, location_name, emergency_type,
      severity, message, battery_pct, media_url, status, source,
      raw_payload, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    input.externalId,
    sosCode,
    input.senderName,
    input.phone,
    input.deviceId,
    input.latitude,
    input.longitude,
    input.accuracyMeters,
    input.locationName,
    input.emergencyType,
    input.severity,
    input.message,
    input.batteryPct,
    input.mediaUrl,
    input.status,
    input.source,
    input.rawPayload,
    input.createdAt
  );

  try {
    db.prepare(`
      INSERT INTO audit_logs (id, action, actor, resource_type, resource_id, details)
      VALUES (?, 'SOS_RECEIVED', ?, 'SOS_ALERT', ?, ?)
    `).run(
      `AUD-SOS-${Date.now()}-${rand}`,
      input.source,
      id,
      `Live SOS ${sosCode} (${input.emergencyType}) from ${input.senderName} at ${input.latitude.toFixed(4)}, ${input.longitude.toFixed(4)}`
    );
  } catch {}

  const createdRow = db.prepare(`SELECT * FROM sos_alerts WHERE id = ?`).get(id) as Record<string, any>;
  return { alert: dbRowToSosAlert(createdRow), created: true };
}

export function getConfiguredSosBackendUrl(): string {
  try {
    const db = getDb();
    const row = db
      .prepare(`SELECT sos_backend_url FROM user_settings WHERE id = 'default_user'`)
      .get() as { sos_backend_url?: string } | undefined;
    const dbUrl = (row?.sos_backend_url || '').trim();
    if (dbUrl) return dbUrl;
  } catch {}
  return (process.env.SOS_BACKEND_URL || '').trim();
}

export async function syncExternalSosBackend(overrideUrl?: string): Promise<{
  configured: boolean;
  url: string;
  status: 'CONNECTED' | 'ERROR' | 'UNCONFIGURED';
  syncedCount: number;
  error: string | null;
  lastSync: string | null;
}> {
  const url = (overrideUrl !== undefined ? overrideUrl : getConfiguredSosBackendUrl()).trim();
  if (!url) {
    return {
      configured: false,
      url: '',
      status: 'UNCONFIGURED',
      syncedCount: 0,
      error: null,
      lastSync: null,
    };
  }

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      return {
        configured: true,
        url,
        status: 'ERROR',
        syncedCount: 0,
        error: `Upstream HTTP ${res.status}`,
        lastSync: new Date().toISOString(),
      };
    }

    const data = await res.json();
    let list: any[] = [];
    if (Array.isArray(data)) {
      list = data;
    } else if (Array.isArray(data?.alerts)) {
      list = data.alerts;
    } else if (Array.isArray(data?.sos)) {
      list = data.sos;
    } else if (Array.isArray(data?.data)) {
      list = data.data;
    } else if (Array.isArray(data?.items)) {
      list = data.items;
    } else if (data && typeof data === 'object' && (data.latitude !== undefined || data.lat !== undefined)) {
      list = [data];
    }

    let syncedCount = 0;
    for (const item of list) {
      const normalized = normalizeMobileSosPayload(item, 'EXTERNAL_HTTP_BACKEND');
      if (normalized) {
        upsertSosAlert(normalized);
        syncedCount++;
      }
    }

    return {
      configured: true,
      url,
      status: 'CONNECTED',
      syncedCount,
      error: null,
      lastSync: new Date().toISOString(),
    };
  } catch (err: any) {
    return {
      configured: true,
      url,
      status: 'ERROR',
      syncedCount: 0,
      error: err?.message || 'Failed to reach mobile HTTP backend',
      lastSync: new Date().toISOString(),
    };
  }
}

export function getSosAlertsAndCounts(statusFilter?: string | null, limit = 100) {
  const db = getDb();
  const safeLimit = Math.min(300, Math.max(1, limit));

  let rows: Record<string, any>[];
  if (statusFilter && statusFilter.toUpperCase() !== 'ALL') {
    rows = db
      .prepare(`SELECT * FROM sos_alerts WHERE status = ? ORDER BY created_at DESC LIMIT ?`)
      .all(statusFilter.toUpperCase(), safeLimit) as Record<string, any>[];
  } else {
    rows = db
      .prepare(`SELECT * FROM sos_alerts ORDER BY created_at DESC LIMIT ?`)
      .all(safeLimit) as Record<string, any>[];
  }

  const countRows = db
    .prepare(`SELECT status, count(*) as c FROM sos_alerts GROUP BY status`)
    .all() as Array<{ status: string; c: number }>;

  const counts = {
    total: 0,
    active: 0,
    acknowledged: 0,
    dispatched: 0,
    resolved: 0,
  };

  for (const r of countRows) {
    const s = normalizeStatus(r.status);
    counts.total += r.c;
    if (s === 'ACTIVE') counts.active = r.c;
    else if (s === 'ACKNOWLEDGED') counts.acknowledged = r.c;
    else if (s === 'DISPATCHED') counts.dispatched = r.c;
    else if (s === 'RESOLVED') counts.resolved = r.c;
  }

  return {
    alerts: rows.map(dbRowToSosAlert),
    counts,
  };
}
