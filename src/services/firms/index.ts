import { getDb } from '@/lib/db';
import { processThermalAnomalyPipeline, RawHotspotInput, EnrichedContextInput } from '@/services/intelligence/pipeline';
import { HistoricalObservation, haversineDistanceKm } from '@/services/intelligence/persistenceEngine';
import { LandCoverType } from '@/types';
import {
  getEligibleKeys,
  recordKeySuccess,
  recordKeyFailure,
  maskKey,
  getKeyPoolTelemetry,
  getAllFirmsKeys,
} from './keyManager';

export { getKeyPoolTelemetry, getAllFirmsKeys };

export interface FirmsDetection {
  latitude: number;
  longitude: number;
  bright_ti4: number;
  bright_ti5?: number;
  scan?: number;
  track?: number;
  acq_date: string;
  acq_time: string;
  satellite: string;
  instrument: string;
  confidence: number;
  version?: string;
  bright_t31?: number;
  frp: number;
  daynight: string;
}

export interface IngestionResult {
  success: boolean;
  source: 'NASA_FIRMS_LIVE' | 'CACHED_DATABASE' | 'DEMO_DATASET' | 'OFFLINE';
  status: 'LIVE_NRT' | 'CACHED' | 'STALE' | 'DEGRADED' | 'OFFLINE';
  provider: string;
  dataAgeMinutes: number;
  acquisitionTime: string;
  ingestionTime: string;
  records: FirmsDetection[];
  ingestedCount: number;
  deduplicatedCount: number;
  error?: string;
}

// Bounding box for India
const INDIA_BBOX = {
  minLon: 68.0,
  minLat: 6.5,
  maxLon: 97.5,
  maxLat: 37.5,
};

// Supported NASA FIRMS satellite sensor endpoints
export type FirmsSourceSensor = 'VIIRS_NOAA20_NRT' | 'VIIRS_NOAA21_NRT' | 'VIIRS_SNPP_NRT' | 'MODIS_NRT';

interface FacilityRow {
  id: string;
  name: string;
  facility_type: string;
  sector: string;
  hazard_rating: string;
  state: string;
  district: string;
  latitude: number;
  longitude: number;
  typical_frp: number;
}

export function resolveFacilityContext(lat: number, lon: number) {
  const db = getDb();
  const facilities = db.prepare(`SELECT * FROM industrial_facilities`).all() as FacilityRow[];

  let closest: FacilityRow | undefined = facilities[0];
  let minDistanceKm = 999999;

  for (const fac of facilities) {
    const dKm = haversineDistanceKm(lat, lon, fac.latitude, fac.longitude);
    if (dKm < minDistanceKm) {
      minDistanceKm = dKm;
      closest = fac;
    }
  }

  const distKm = Math.round(minDistanceKm * 100) / 100;
  const distMeters = Math.round(minDistanceKm * 1000);

  if (closest && distMeters <= 5000) {
    const facTypeLower = `${closest.facility_type} ${closest.sector}`.toLowerCase();
    const isForest = facTypeLower.includes('forest');
    const isAgri = facTypeLower.includes('agri') || facTypeLower.includes('farm');
    const isMining = facTypeLower.includes('mine') || facTypeLower.includes('coal') || facTypeLower.includes('lignite');
    const isRefinery = facTypeLower.includes('refinery') || facTypeLower.includes('petro') || facTypeLower.includes('oil') || facTypeLower.includes('lng');
    const isPower = facTypeLower.includes('power') || facTypeLower.includes('thermal');
    const isSteel = facTypeLower.includes('steel') || facTypeLower.includes('metallurg') || facTypeLower.includes('smelter');

    const landCover: LandCoverType = isForest
      ? 'Dense Forest / Woodland'
      : isAgri
      ? 'Cropland / Agriculture'
      : isMining && !isPower && !isSteel
      ? 'Mining / Bare Soil'
      : 'Industrial / Built-up';

    return {
      location: `${closest.name}, ${closest.state}`,
      state: closest.state,
      district: closest.district || 'Industrial Belt',
      facilityId: closest.id,
      facilityName: closest.name,
      facilityType: closest.facility_type,
      facilityDistanceMeters: distMeters,
      facilityDistanceKm: distKm,
      refineryDistanceKm: isRefinery ? distKm : 45.0,
      oilGasDistanceKm: isRefinery ? distKm : 35.0,
      powerPlantDistanceKm: isPower ? distKm : 40.0,
      steelPlantDistanceKm: isSteel ? distKm : 60.0,
      mineDistanceKm: isMining ? distKm : 80.0,
      withinIndustrialArea: distKm <= 3.5,
      baselineFrp: closest.typical_frp || 25.0,
      landCover,
      forestDistanceKm: isForest ? 0 : 10.0,
      urbanDistanceKm: isForest ? 35.0 : 3.0,
      populationDistanceMeters: isForest ? 4500 : isAgri ? 2500 : 650,
      ndvi: isForest ? 0.72 : isAgri ? 0.38 : 0.14,
    };
  }

  // Regional Indian geographic context when outside industrial facility radius
  let estimatedState = 'India';
  let estimatedDistrict = 'Regional Sector';
  let estimatedLandCover: LandCoverType = 'Cropland / Agriculture';
  let estimatedType = 'Agricultural Farmland';
  let forestDist = 12.0;
  let urbanDist = 15.0;
  let ndvi = 0.34;
  let mineDist = 70.0;

  if (lat >= 30.8 && lon <= 79.0) {
    estimatedState = lat >= 32.5 ? 'Jammu & Kashmir' : 'Himachal Pradesh';
    estimatedDistrict = 'Himalayan Forest Belt';
    estimatedLandCover = 'Dense Forest / Woodland';
    estimatedType = 'Mountain Forest Reserve';
    forestDist = 0.8;
    urbanDist = 28.0;
    ndvi = 0.68;
  } else if (lat >= 28.8 && lat < 31.2 && lon >= 77.5 && lon <= 81.2) {
    estimatedState = 'Uttarakhand';
    estimatedDistrict = 'Foothill Forest Tract';
    estimatedLandCover = 'Dense Forest / Woodland';
    estimatedType = 'Sub-Himalayan Forest';
    forestDist = 0.6;
    urbanDist = 22.0;
    ndvi = 0.70;
  } else if (lon > 88.0 && lat > 21.8) {
    estimatedState = lat > 26.8 ? 'Arunachal Pradesh' : lat > 25.4 ? 'Assam' : lat > 24.5 ? 'Meghalaya' : lon > 92.2 ? 'Mizoram' : 'West Bengal';
    estimatedDistrict = lat > 24.5 ? 'Northeast Forest Tract' : 'Eastern Plains';
    estimatedLandCover = lat > 24.5 ? 'Dense Forest / Woodland' : 'Cropland / Agriculture';
    estimatedType = lat > 24.5 ? 'Forested Woodland' : 'Agricultural Plains';
    forestDist = lat > 24.5 ? 0.5 : 14.0;
    urbanDist = lat > 24.5 ? 30.0 : 10.0;
    ndvi = lat > 24.5 ? 0.74 : 0.42;
  } else if (lat >= 26.5 && lat <= 32.5 && lon >= 73.8 && lon <= 84.0) {
    estimatedState = lon < 76.4 && lat >= 29.5 ? 'Punjab' : lon < 77.6 && lat >= 27.8 ? 'Haryana' : 'Uttar Pradesh';
    estimatedDistrict = 'Indo-Gangetic Agri Belt';
    estimatedLandCover = 'Cropland / Agriculture';
    estimatedType = 'Stubble / Crop Burning Zone';
    forestDist = 26.0;
    urbanDist = 9.0;
    ndvi = 0.40;
  } else if (lat >= 19.5 && lat <= 24.8 && lon >= 80.2 && lon <= 87.8) {
    estimatedState = lon >= 84.0 && lat <= 22.6 ? 'Odisha' : lon >= 83.2 && lat > 22.6 ? 'Jharkhand' : 'Chhattisgarh';
    estimatedDistrict = 'Mineral & Forest Corridor';
    estimatedLandCover = distKm <= 25.0 ? 'Mining / Bare Soil' : 'Dense Forest / Woodland';
    estimatedType = distKm <= 25.0 ? 'Open-cast Colliery Buffer' : 'Central Forest Tract';
    forestDist = distKm <= 25.0 ? 6.0 : 1.2;
    mineDist = distKm <= 25.0 ? Math.min(12.0, distKm) : 35.0;
    urbanDist = 18.0;
    ndvi = distKm <= 25.0 ? 0.24 : 0.62;
  } else if (lat >= 16.0 && lat <= 22.0 && lon >= 78.0 && lon <= 84.5) {
    estimatedState = lon > 80.5 && lat < 19.0 ? 'Andhra Pradesh' : 'Telangana';
    estimatedDistrict = 'Deccan Plateau Sector';
    estimatedLandCover = 'Cropland / Agriculture';
    estimatedType = 'Agricultural Farmland';
    forestDist = 14.0;
    urbanDist = 15.0;
    ndvi = 0.36;
  } else if (lat < 15.5) {
    estimatedState = lon < 76.2 && lat < 12.6 ? 'Kerala' : lon < 77.6 && lat >= 12.0 ? 'Karnataka' : 'Tamil Nadu';
    estimatedDistrict = 'Southern Basin';
    estimatedLandCover = 'Cropland / Agriculture';
    estimatedType = 'Farmland / Scrub';
    forestDist = 11.0;
    urbanDist = 12.0;
    ndvi = 0.43;
  } else if (lon < 75.5 && lat >= 20.5) {
    estimatedState = lat > 24.4 ? 'Rajasthan' : 'Gujarat';
    estimatedDistrict = 'Western Semi-Arid Belt';
    estimatedLandCover = 'Cropland / Agriculture';
    estimatedType = 'Dry Scrubland / Agri';
    forestDist = 28.0;
    urbanDist = 16.0;
    ndvi = 0.20;
  } else if (lat >= 21.0 && lat <= 26.5 && lon >= 74.0 && lon <= 82.0) {
    estimatedState = 'Madhya Pradesh';
    estimatedDistrict = 'Central Uplands';
    estimatedLandCover = 'Cropland / Agriculture';
    estimatedType = 'Agricultural Farmland';
    forestDist = 12.0;
    urbanDist = 16.0;
    ndvi = 0.35;
  } else if (lat >= 15.5 && lat <= 21.5 && lon >= 72.5 && lon <= 80.5) {
    estimatedState = 'Maharashtra';
    estimatedDistrict = 'Western Deccan';
    estimatedLandCover = 'Cropland / Agriculture';
    estimatedType = 'Agricultural Farmland';
    forestDist = 14.0;
    urbanDist = 14.0;
    ndvi = 0.33;
  }

  return {
    location: `${estimatedState} (${lat.toFixed(2)}°N, ${lon.toFixed(2)}°E)`,
    state: estimatedState,
    district: estimatedDistrict,
    facilityId: null,
    facilityName: null,
    facilityType: estimatedType,
    facilityDistanceMeters: distMeters,
    facilityDistanceKm: distKm,
    refineryDistanceKm: 65.0,
    oilGasDistanceKm: 60.0,
    powerPlantDistanceKm: 45.0,
    steelPlantDistanceKm: 55.0,
    mineDistanceKm: mineDist,
    withinIndustrialArea: false,
    baselineFrp: 12.0,
    landCover: estimatedLandCover,
    forestDistanceKm: forestDist,
    urbanDistanceKm: urbanDist,
    populationDistanceMeters: estimatedLandCover === 'Dense Forest / Woodland' ? 4200 : 1800,
    ndvi,
  };
}

/**
 * Parses raw CSV telemetry from NASA FIRMS API, handling both VIIRS (375m) and MODIS (1km) schemas.
 */
export function parseFirmsCsv(csvText: string, defaultSensor = 'VIIRS_NOAA20_NRT'): FirmsDetection[] {
  const lines = csvText.trim().split('\n');
  if (lines.length < 2) return [];

  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const latIdx = headers.indexOf('latitude');
  const lonIdx = headers.indexOf('longitude');
  const bright4Idx = headers.findIndex((h) => h.includes('bright_ti4') || h.includes('brightness'));
  const bright5Idx = headers.findIndex((h) => h.includes('bright_ti5') || h.includes('bright_t31'));
  const frpIdx = headers.indexOf('frp');
  const confIdx = headers.indexOf('confidence');
  const dateIdx = headers.indexOf('acq_date');
  const timeIdx = headers.indexOf('acq_time');
  const satIdx = headers.indexOf('satellite');
  const instIdx = headers.indexOf('instrument');
  const daynightIdx = headers.indexOf('daynight');
  const scanIdx = headers.indexOf('scan');
  const trackIdx = headers.indexOf('track');

  if (latIdx === -1 || lonIdx === -1) return [];

  const detections: FirmsDetection[] = [];

  for (let i = 1; i < lines.length; i++) {
    const row = lines[i].split(',').map((c) => c.trim());
    if (row.length <= Math.max(latIdx, lonIdx)) continue;

    const lat = parseFloat(row[latIdx]);
    const lon = parseFloat(row[lonIdx]);
    if (isNaN(lat) || isNaN(lon)) continue;

    // Filter within India bounding box
    if (
      lat < INDIA_BBOX.minLat ||
      lat > INDIA_BBOX.maxLat ||
      lon < INDIA_BBOX.minLon ||
      lon > INDIA_BBOX.maxLon
    ) {
      continue;
    }

    const bright4 = bright4Idx !== -1 ? parseFloat(row[bright4Idx]) : 350.0;
    const bright5 = bright5Idx !== -1 ? parseFloat(row[bright5Idx]) : 300.0;
    const frp = frpIdx !== -1 ? parseFloat(row[frpIdx]) : 15.0;
    const scan = scanIdx !== -1 ? parseFloat(row[scanIdx]) : 0.4;
    const track = trackIdx !== -1 ? parseFloat(row[trackIdx]) : 0.4;

    // Normalize sensor confidence differences
    // MODIS returns 0-100 numeric; VIIRS returns low ('l'), nominal ('n'), high ('h') or numeric
    let conf = 80;
    if (confIdx !== -1) {
      const cStr = row[confIdx].toLowerCase();
      if (cStr === 'l' || cStr === 'low') conf = 35;
      else if (cStr === 'n' || cStr === 'nominal') conf = 75;
      else if (cStr === 'h' || cStr === 'high') conf = 95;
      else {
        const parsedConf = parseFloat(cStr);
        if (!isNaN(parsedConf)) conf = Math.max(0, Math.min(100, parsedConf));
      }
    }

    const satName = satIdx !== -1 && row[satIdx] ? row[satIdx] : defaultSensor.includes('MODIS') ? 'Terra' : 'NOAA-20';
    const instName = instIdx !== -1 && row[instIdx] ? row[instIdx] : defaultSensor.includes('MODIS') ? 'MODIS' : 'VIIRS';

    detections.push({
      latitude: lat,
      longitude: lon,
      bright_ti4: isNaN(bright4) ? 350.0 : bright4,
      bright_ti5: isNaN(bright5) ? 300.0 : bright5,
      frp: isNaN(frp) || frp <= 0 ? 10.0 : frp,
      confidence: conf,
      scan: isNaN(scan) ? 0.4 : scan,
      track: isNaN(track) ? 0.4 : track,
      acq_date: dateIdx !== -1 ? row[dateIdx] : new Date().toISOString().slice(0, 10),
      acq_time: timeIdx !== -1 ? row[timeIdx] : '0930',
      satellite: satName,
      instrument: instName,
      daynight: daynightIdx !== -1 ? row[daynightIdx].toUpperCase() : 'D',
    });
  }

  return detections;
}

/**
 * Fetches active thermal anomalies from NASA FIRMS API supporting multi-satellite feeds:
 * VIIRS NOAA-20, VIIRS NOAA-21, VIIRS S-NPP, and MODIS.
 */
export async function fetchLiveFirmsData(sensor: FirmsSourceSensor = 'VIIRS_NOAA20_NRT'): Promise<IngestionResult> {
  const startTime = Date.now();
  const candidateKeys = getEligibleKeys();

  // If no NASA FIRMS map keys available in pool, query local durable database
  if (candidateKeys.length === 0) {
    const db = getDb();
    const rows = db.prepare(`SELECT * FROM thermal_events ORDER BY timestamp DESC LIMIT 50`).all() as Array<Record<string, unknown>>;

    const latestTimestamp = (rows[0]?.timestamp as string) || new Date().toISOString();
    const dataAgeMs = Date.now() - new Date(latestTimestamp.replace(' ', 'T')).getTime();
    const dataAgeMinutes = Math.max(0, Math.round(dataAgeMs / (1000 * 60)));

    return {
      success: true,
      source: 'CACHED_DATABASE',
      status: 'CACHED',
      provider: `NASA FIRMS ${sensor} (Durable Storage Cache)`,
      dataAgeMinutes,
      acquisitionTime: latestTimestamp,
      ingestionTime: new Date().toISOString(),
      records: [],
      ingestedCount: rows.length,
      deduplicatedCount: 0,
    };
  }

  const bboxStr = `${INDIA_BBOX.minLon},${INDIA_BBOX.minLat},${INDIA_BBOX.maxLon},${INDIA_BBOX.maxLat}`;
  let activeSensor = sensor;
  let csvText = '';
  let activeKeyUsed = '';
  let lastFailureReason = '';

  // Automatic Key-Switching & Failover Pool
  for (let k = 0; k < candidateKeys.length; k++) {
    const currentKey = candidateKeys[k];
    const url = `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${currentKey}/${activeSensor}/${bboxStr}/1`;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 12000);

      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'FlareX-Geospatial-Intelligence/1.0',
        },
      });
      clearTimeout(timeoutId);

      if (response.ok) {
        const text = await response.text();
        const lower = text.toLowerCase();
        const isErrorBody =
          lower.includes('invalid map_key') ||
          lower.includes('limit exceeded') ||
          lower.includes('quota') ||
          lower.includes('rate limit') ||
          lower.startsWith('error:');

        if (!isErrorBody && text.includes('latitude') && text.includes('longitude')) {
          recordKeySuccess(currentKey);
          csvText = text;
          activeKeyUsed = currentKey;
          break; // Key succeeded!
        } else {
          const isRateLimit = lower.includes('limit') || lower.includes('quota');
          recordKeyFailure(currentKey, `Invalid/Quota body: ${text.slice(0, 80)}`, isRateLimit);
          lastFailureReason = `Key ${maskKey(currentKey)} quota exceeded`;
          continue; // Auto-switch to next key!
        }
      } else {
        const isRateLimit = response.status === 429 || response.status === 403;
        const errText = await response.text().catch(() => '');
        recordKeyFailure(currentKey, `HTTP ${response.status}: ${errText.slice(0, 60)}`, isRateLimit);
        lastFailureReason = `Key ${maskKey(currentKey)} HTTP ${response.status}`;
        continue; // Auto-switch to next key!
      }
    } catch (err: any) {
      recordKeyFailure(currentKey, err.message || 'Fetch timeout', false);
      lastFailureReason = `Key ${maskKey(currentKey)}: ${err.message || 'Timeout'}`;
      continue; // Auto-switch to next key!
    }
  }

  const latencyMs = Date.now() - startTime;

  // If all keys in the pool failed, return degraded status with cache fallback
  if (!csvText || !activeKeyUsed) {
    logIngestionRun('NASA_FIRMS_API', activeSensor, 0, 0, 'FAILED', latencyMs, lastFailureReason || 'All keys in pool rate-limited');
    return {
      success: false,
      source: 'OFFLINE',
      status: 'DEGRADED',
      provider: `NASA FIRMS API (All Keys Degraded/Rate Limited)`,
      dataAgeMinutes: 999,
      acquisitionTime: new Date().toISOString(),
      ingestionTime: new Date().toISOString(),
      records: [],
      ingestedCount: 0,
      deduplicatedCount: 0,
      error: `All NASA FIRMS keys exhausted: ${lastFailureReason}`,
    };
  }

  // Parse detections from successful key
  let detections = parseFirmsCsv(csvText, activeSensor);

  // Combine with VIIRS S-NPP for richer pan-India live coverage when NOAA-20 yields fewer than 20 points
  if (detections.length < 20 && activeSensor === 'VIIRS_NOAA20_NRT') {
    const altSensor: FirmsSourceSensor = 'VIIRS_SNPP_NRT';
    const altUrl = `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${activeKeyUsed}/${altSensor}/${bboxStr}/1`;
    try {
      const altRes = await fetch(altUrl, {
        headers: { 'User-Agent': 'FlareX-Geospatial-Intelligence/1.0' },
      });
      if (altRes.ok) {
        const altText = await altRes.text();
        const altDets = parseFirmsCsv(altText, altSensor);
        if (altDets.length > 0) {
          detections = [...detections, ...altDets];
          if (detections.length === altDets.length) {
            activeSensor = altSensor;
          }
        }
      }
    } catch {}
  }

  const { ingestedCount, deduplicatedCount } = await ingestFirmsDetections(detections);
  logIngestionRun('NASA_FIRMS_API', activeSensor, ingestedCount, deduplicatedCount, 'SUCCESS', latencyMs);

  // Compute actual latency and acquisition timestamp from live telemetry
  let dataAgeMinutes = 35;
  let acquisitionTime = new Date().toISOString();
  if (detections.length > 0) {
    const topDet = detections[0];
    const cleanTime = topDet.acq_time.padStart(4, '0');
    const detDate = new Date(`${topDet.acq_date}T${cleanTime.slice(0, 2)}:${cleanTime.slice(2, 4)}:00Z`);
    if (!isNaN(detDate.getTime())) {
      dataAgeMinutes = Math.max(5, Math.round((Date.now() - detDate.getTime()) / (1000 * 60)));
      acquisitionTime = `${topDet.acq_date} ${cleanTime.slice(0, 2)}:${cleanTime.slice(2, 4)} UTC`;
    }
  }

  return {
    success: true,
    source: 'NASA_FIRMS_LIVE',
    status: 'LIVE_NRT',
    provider: `NASA FIRMS ${activeSensor} (Live Stream [Key: ${maskKey(activeKeyUsed)}])`,
    dataAgeMinutes,
    acquisitionTime,
    ingestionTime: new Date().toISOString(),
    records: detections,
    ingestedCount,
    deduplicatedCount,
  };
}

/**
 * Ingests and classifies FIRMS detections using the two-stage intelligence pipeline.
 * Employs deterministic IDs to prevent duplicate ingestion.
 */
export async function ingestFirmsDetections(detections: FirmsDetection[]): Promise<{ ingestedCount: number; deduplicatedCount: number }> {
  if (!detections || detections.length === 0) {
    return { ingestedCount: 0, deduplicatedCount: 0 };
  }

  const db = getDb();
  let ingested = 0;
  let deduplicated = 0;

  const insertEventStmt = db.prepare(`
    INSERT OR REPLACE INTO thermal_events (
      id, event_id, latitude, longitude, timestamp, acquisition_time, satellite, instrument,
      brightness_t4, brightness_t5, frp, baseline_frp, baseline_ratio, confidence,
      daynight, classification, classification_confidence, risk_score, risk_level,
      abnormality_status, persistence_score, persistence_days_ratio, land_cover,
      distance_to_forest_m, distance_to_agri_m, location_name, state, district,
      nearest_facility_name, nearest_facility_type, nearest_facility_distance_m,
      class_probabilities, explainability_reasons, source_provider,
      behaviour_status, thermal_abnormality_score, robust_z_score, surge_ratio,
      historical_percentile, mad_frp_30d, unknown_flag
    ) VALUES (
      @id, @event_id, @latitude, @longitude, @timestamp, @acquisition_time, @satellite, @instrument,
      @brightness_t4, @brightness_t5, @frp, @baseline_frp, @baseline_ratio, @confidence,
      @daynight, @classification, @classification_confidence, @risk_score, @risk_level,
      @abnormality_status, @persistence_score, @persistence_days_ratio, @land_cover,
      @distance_to_forest_m, @distance_to_agri_m, @location_name, @state, @district,
      @nearest_facility_name, @nearest_facility_type, @nearest_facility_distance_m,
      @class_probabilities, @explainability_reasons, @source_provider,
      @behaviour_status, @thermal_abnormality_score, @robust_z_score, @surge_ratio,
      @historical_percentile, @mad_frp_30d, @unknown_flag
    )
  `);

  const upsertPersistentStmt = db.prepare(`
    INSERT OR REPLACE INTO persistent_sources (
      id, source_name, facility_id, cluster_latitude, cluster_longitude,
      first_seen, last_seen, last_detected, active_days_30d, active_days_90d,
      total_detections, mean_frp, peak_frp, current_frp, frp_variance,
      persistence_score, is_operational_flare, operational_status, classification
    ) VALUES (
      @id, @source_name, @facility_id, @cluster_latitude, @cluster_longitude,
      @first_seen, @last_seen, @last_detected, @active_days_30d, @active_days_90d,
      @total_detections, @mean_frp, @peak_frp, @current_frp, @frp_variance,
      @persistence_score, @is_operational_flare, @operational_status, @classification
    )
  `);

  const checkDuplicateStmt = db.prepare(`
    SELECT id FROM thermal_events WHERE id = ?
  `);
  const checkEventCodeStmt = db.prepare(`
    SELECT id FROM thermal_events WHERE event_id = ?
  `);

  const insertAlertStmt = db.prepare(`
    INSERT OR REPLACE INTO alerts (
      id, thermal_event_id, event_id, location_name, classification, severity, alert_type, status,
      frp, baseline_multiple, created_at, message, explanation_summary, latitude, longitude
    ) VALUES (
      @id, @thermal_event_id, @event_id, @location_name, @classification, @severity, @alert_type, @status,
      @frp, @baseline_multiple, @created_at, @message, @explanation_summary, @latitude, @longitude
    )
  `);

  // Load historical observations from DB for rolling Stage A persistence calculations
  let historyObs: HistoricalObservation[] = [];
  try {
    const historyRows = db.prepare(`SELECT * FROM historical_observations ORDER BY datetime DESC LIMIT 200`).all() as Array<Record<string, unknown>>;
    historyObs = historyRows.map((r) => ({
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      acqDate: String(r.acq_date || ''),
      acqTime: String(r.acq_time || ''),
      datetime: String(r.datetime || ''),
      frp: Number(r.frp || 0),
      brightness: Number(r.brightness || 0),
      satellite: String(r.satellite || ''),
      confidence: Number(r.confidence || 0),
      daynight: (r.daynight === 'N' ? 'N' : 'D') as 'D' | 'N',
    }));
  } catch {}

  const transaction = db.transaction((dets: FirmsDetection[]) => {
    for (let i = 0; i < dets.length; i++) {
      const det = dets[i];
      // Deterministic unique ID to prevent duplicate ingestion
      const cleanDate = det.acq_date.replace(/-/g, '');
      const cleanTime = det.acq_time.padStart(4, '0');
      const detId = `FIRMS-${det.satellite.replace(/[^a-zA-Z0-9]/g, '')}-${cleanDate}-${cleanTime}-${Math.round(det.latitude * 1000)}-${Math.round(det.longitude * 1000)}`;

      const existing = checkDuplicateStmt.get(detId);
      if (existing) {
        deduplicated++;
        continue;
      }

      let eventCode = `FL-${cleanDate.slice(4)}${cleanTime.slice(0, 2)}-${String(i + 1).padStart(3, '0')}`;
      if (checkEventCodeStmt.get(eventCode)) {
        eventCode = `FL-${cleanDate.slice(4)}-${Math.abs(Math.round(det.latitude * 1000 + det.longitude * 1000)) % 80000 + 10000}-${i + 1}`;
      }

      const geo = resolveFacilityContext(det.latitude, det.longitude);

      const timestamp = `${det.acq_date}T${cleanTime.slice(0, 2)}:${cleanTime.slice(2, 4)}:00Z`;

      // 1. Prepare inputs for Two-Stage Intelligence Pipeline
      const rawHotspot: RawHotspotInput = {
        id: detId,
        latitude: det.latitude,
        longitude: det.longitude,
        frp: det.frp,
        brightnessT4: det.bright_ti4,
        brightnessT5: det.bright_ti5,
        confidence: det.confidence,
        satellite: det.satellite,
        instrument: det.instrument,
        daynight: det.daynight,
        scan: det.scan,
        track: det.track,
        timestamp,
        acqDate: det.acq_date,
        acqTime: det.acq_time,
      };

      const enrichedContext: EnrichedContextInput = {
        nearestFacilityName: geo.facilityName || 'Regional Natural Sector',
        nearestFacilityType: geo.facilityType,
        nearestFacilityDistanceKm: geo.facilityDistanceKm,
        refineryDistanceKm: geo.refineryDistanceKm,
        oilGasDistanceKm: geo.oilGasDistanceKm,
        powerPlantDistanceKm: geo.powerPlantDistanceKm,
        steelPlantDistanceKm: geo.steelPlantDistanceKm,
        mineDistanceKm: geo.mineDistanceKm,
        withinIndustrialArea: geo.withinIndustrialArea,
        landCover: geo.landCover,
        forestDistanceKm: geo.forestDistanceKm,
        urbanDistanceKm: geo.urbanDistanceKm,
        ndvi: geo.ndvi,
        populationDistanceMeters: geo.populationDistanceMeters,
        historicalObservations: historyObs,
      };

      // 2. Execute Stage A Persistence Analysis & Stage B ML Fire-Type Classifier
      const pipelineResult = processThermalAnomalyPipeline(rawHotspot, enrichedContext);

      const normalizedProbs = {
        industrialFire: Math.round(pipelineResult.classProbabilities.industrialFire * 100),
        gasFlare: Math.round(pipelineResult.classProbabilities.persistentSource * 100),
        wildfire: Math.round(pipelineResult.classProbabilities.wildfire * 100),
        agriculturalBurn: Math.round(pipelineResult.classProbabilities.agriculturalBurn * 100),
        mining: Math.round(pipelineResult.classProbabilities.mining * 100),
        unknown: Math.round(pipelineResult.classProbabilities.otherUnknown * 100),
      };

      const abnormalityStatus =
        pipelineResult.finalClassification === 'Industrial Fire' || pipelineResult.riskLevel === 'CRITICAL'
          ? 'CRITICAL_FIRE'
          : pipelineResult.isPersistentSource || pipelineResult.riskLevel === 'LOW'
          ? 'NORMAL'
          : 'ABNORMAL';

      // 3. Persist enriched event
      insertEventStmt.run({
        id: detId,
        event_id: eventCode,
        latitude: det.latitude,
        longitude: det.longitude,
        timestamp,
        acquisition_time: `${det.acq_date} ${cleanTime.slice(0, 2)}:${cleanTime.slice(2, 4)} UTC`,
        satellite: det.satellite,
        instrument: det.instrument,
        brightness_t4: det.bright_ti4,
        brightness_t5: det.bright_ti5 || 300.0,
        frp: det.frp,
        baseline_frp: pipelineResult.stageAPersistence.baselineFrp,
        baseline_ratio: pipelineResult.baselineRatio,
        confidence: det.confidence,
        daynight: det.daynight,
        classification: pipelineResult.finalClassification,
        classification_confidence: Math.round(pipelineResult.primaryConfidence * 100),
        risk_score: pipelineResult.operationalRiskScore,
        risk_level: pipelineResult.riskLevel,
        abnormality_status: abnormalityStatus,
        persistence_score: Math.round(pipelineResult.persistenceScore * 100),
        persistence_days_ratio: `${pipelineResult.stageAPersistence.rollingFeatures.activeDays30d} / 30 days`,
        land_cover: geo.landCover,
        distance_to_forest_m: geo.forestDistanceKm * 1000,
        distance_to_agri_m: 5000,
        location_name: geo.location,
        state: geo.state,
        district: geo.district,
        nearest_facility_name: geo.facilityName,
        nearest_facility_type: geo.facilityType,
        nearest_facility_distance_m: geo.facilityDistanceMeters,
        class_probabilities: JSON.stringify(normalizedProbs),
        explainability_reasons: JSON.stringify(
          pipelineResult.evidence.map((e) => ({
            text: e.text,
            type: e.category,
            verified: e.verified,
          }))
        ),
        source_provider: `NASA_FIRMS_${det.satellite}`,
        behaviour_status: pipelineResult.behaviourAnalysis.behaviourStatus,
        thermal_abnormality_score: pipelineResult.behaviourAnalysis.thermalAbnormalityScore,
        robust_z_score: pipelineResult.behaviourAnalysis.robustZScore,
        surge_ratio: pipelineResult.behaviourAnalysis.surgeRatio,
        historical_percentile: pipelineResult.behaviourAnalysis.historicalPercentile,
        mad_frp_30d: pipelineResult.behaviourAnalysis.madFrp30d,
        unknown_flag: pipelineResult.unknownFlag ? 1 : 0,
      });

      // 3b. Upsert into persistent_sources if classified persistent or recurring near facility
      if (pipelineResult.isPersistentSource || (pipelineResult.persistenceScore >= 0.5 && geo.facilityName)) {
        upsertPersistentStmt.run({
          id: `PS-${geo.facilityId || eventCode}`,
          source_name: geo.facilityName || geo.location,
          facility_id: geo.facilityId || null,
          cluster_latitude: det.latitude,
          cluster_longitude: det.longitude,
          first_seen: timestamp,
          last_seen: timestamp,
          last_detected: timestamp,
          active_days_30d: pipelineResult.stageAPersistence.rollingFeatures.activeDays30d,
          active_days_90d: pipelineResult.stageAPersistence.rollingFeatures.activeDays90d,
          total_detections: pipelineResult.stageAPersistence.rollingFeatures.detectionCount30d,
          mean_frp: pipelineResult.stageAPersistence.baselineFrp,
          peak_frp: Math.max(det.frp, pipelineResult.stageAPersistence.rollingFeatures.maxFrp90d || det.frp),
          current_frp: det.frp,
          frp_variance: pipelineResult.behaviourAnalysis.madFrp30d,
          persistence_score: Math.round(pipelineResult.persistenceScore * 100),
          is_operational_flare: pipelineResult.isPersistentSource ? 1 : 0,
          operational_status: abnormalityStatus,
          classification: pipelineResult.finalClassification,
        });
      }

      // 4. Create emergency alert for high-risk or industrial fire events
      if (pipelineResult.riskLevel === 'CRITICAL' || pipelineResult.riskLevel === 'HIGH' || pipelineResult.finalClassification === 'Industrial Fire') {
        insertAlertStmt.run({
          id: `ALT-${cleanDate}-${eventCode}`,
          thermal_event_id: detId,
          event_id: eventCode,
          location_name: geo.location,
          classification: pipelineResult.finalClassification,
          severity: pipelineResult.riskLevel,
          alert_type: pipelineResult.finalClassification === 'Industrial Fire' ? 'CRITICAL_INDUSTRIAL_FIRE' : 'THERMAL_SURGE',
          status: 'ACTIVE',
          frp: det.frp,
          baseline_multiple: pipelineResult.baselineRatio,
          created_at: timestamp,
          message: `${pipelineResult.finalClassification.toUpperCase()} DETECTED: Radiance ${det.frp.toFixed(1)} MW (${pipelineResult.baselineRatio.toFixed(1)}× baseline) at ${geo.location}`,
          explanation_summary: pipelineResult.explanationSummary,
          latitude: det.latitude,
          longitude: det.longitude,
        });
      }

      ingested++;
    }
  });

  transaction(detections);
  return { ingestedCount: ingested, deduplicatedCount: deduplicated };
}

export function reclassifyStoredFirmsEvents(): { reclassified: number } {
  const db = getDb();
  // Detect legacy FIRMS rows lacking normalized keys (gasFlare/unknown) or using old otherUnknown key
  const legacyCount = (
    db
      .prepare(
        `SELECT count(*) as c FROM thermal_events
         WHERE id LIKE 'FIRMS-%'
           AND (
             class_probabilities LIKE '%"otherUnknown"%'
             OR class_probabilities LIKE '%"persistentSource"%'
             OR class_probabilities IS NULL
             OR behaviour_status IS NULL
           )`
      )
      .get() as { c: number }
  ).c;

  if (legacyCount === 0) return { reclassified: 0 };

  const rows = db
    .prepare(`SELECT * FROM thermal_events WHERE id LIKE 'FIRMS-%'`)
    .all() as Array<Record<string, any>>;

  let historyObs: HistoricalObservation[] = [];
  try {
    const historyRows = db.prepare(`SELECT * FROM historical_observations ORDER BY datetime DESC LIMIT 200`).all() as Array<Record<string, unknown>>;
    historyObs = historyRows.map((r) => ({
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      acqDate: String(r.acq_date || ''),
      acqTime: String(r.acq_time || ''),
      datetime: String(r.datetime || ''),
      frp: Number(r.frp || 0),
      brightness: Number(r.brightness || 0),
      satellite: String(r.satellite || ''),
      confidence: Number(r.confidence || 0),
      daynight: (r.daynight === 'N' ? 'N' : 'D') as 'D' | 'N',
    }));
  } catch {}

  const updateEventStmt = db.prepare(`
    UPDATE thermal_events SET
      baseline_frp = @baseline_frp,
      baseline_ratio = @baseline_ratio,
      classification = @classification,
      classification_confidence = @classification_confidence,
      risk_score = @risk_score,
      risk_level = @risk_level,
      abnormality_status = @abnormality_status,
      persistence_score = @persistence_score,
      persistence_days_ratio = @persistence_days_ratio,
      land_cover = @land_cover,
      distance_to_forest_m = @distance_to_forest_m,
      location_name = @location_name,
      state = @state,
      district = @district,
      nearest_facility_name = @nearest_facility_name,
      nearest_facility_type = @nearest_facility_type,
      nearest_facility_distance_m = @nearest_facility_distance_m,
      class_probabilities = @class_probabilities,
      explainability_reasons = @explainability_reasons,
      behaviour_status = @behaviour_status,
      thermal_abnormality_score = @thermal_abnormality_score,
      robust_z_score = @robust_z_score,
      surge_ratio = @surge_ratio,
      historical_percentile = @historical_percentile,
      mad_frp_30d = @mad_frp_30d,
      unknown_flag = @unknown_flag,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = @id
  `);

  const upsertAlertStmt = db.prepare(`
    INSERT OR REPLACE INTO alerts (
      id, thermal_event_id, event_id, location_name, classification, severity, alert_type, status,
      frp, baseline_multiple, created_at, message, explanation_summary, latitude, longitude
    ) VALUES (
      @id, @thermal_event_id, @event_id, @location_name, @classification, @severity, @alert_type, @status,
      @frp, @baseline_multiple, @created_at, @message, @explanation_summary, @latitude, @longitude
    )
  `);

  const deleteAlertStmt = db.prepare(`DELETE FROM alerts WHERE thermal_event_id = ?`);

  let reclassified = 0;
  const tx = db.transaction(() => {
    for (const row of rows) {
      const geo = resolveFacilityContext(Number(row.latitude), Number(row.longitude));
      const ts = String(row.timestamp || new Date().toISOString());

      const rawHotspot: RawHotspotInput = {
        id: String(row.id),
        latitude: Number(row.latitude),
        longitude: Number(row.longitude),
        frp: Number(row.frp || 10),
        brightnessT4: Number(row.brightness_t4 || 340),
        brightnessT5: Number(row.brightness_t5 || 300),
        confidence: Number(row.confidence || 75),
        satellite: String(row.satellite || 'NOAA-20'),
        instrument: String(row.instrument || 'VIIRS'),
        daynight: String(row.daynight || 'D'),
        timestamp: ts,
      };

      const enrichedContext: EnrichedContextInput = {
        nearestFacilityName: geo.facilityName || 'Regional Natural Sector',
        nearestFacilityType: geo.facilityType,
        nearestFacilityDistanceKm: geo.facilityDistanceKm,
        refineryDistanceKm: geo.refineryDistanceKm,
        oilGasDistanceKm: geo.oilGasDistanceKm,
        powerPlantDistanceKm: geo.powerPlantDistanceKm,
        steelPlantDistanceKm: geo.steelPlantDistanceKm,
        mineDistanceKm: geo.mineDistanceKm,
        withinIndustrialArea: geo.withinIndustrialArea,
        landCover: geo.landCover,
        forestDistanceKm: geo.forestDistanceKm,
        urbanDistanceKm: geo.urbanDistanceKm,
        ndvi: geo.ndvi,
        populationDistanceMeters: geo.populationDistanceMeters,
        historicalObservations: historyObs,
      };

      const pipelineResult = processThermalAnomalyPipeline(rawHotspot, enrichedContext);

      const normalizedProbs = {
        industrialFire: Math.round(pipelineResult.classProbabilities.industrialFire * 100),
        gasFlare: Math.round(pipelineResult.classProbabilities.persistentSource * 100),
        wildfire: Math.round(pipelineResult.classProbabilities.wildfire * 100),
        agriculturalBurn: Math.round(pipelineResult.classProbabilities.agriculturalBurn * 100),
        mining: Math.round(pipelineResult.classProbabilities.mining * 100),
        unknown: Math.round(pipelineResult.classProbabilities.otherUnknown * 100),
      };

      const abnormalityStatus =
        pipelineResult.finalClassification === 'Industrial Fire' || pipelineResult.riskLevel === 'CRITICAL'
          ? 'CRITICAL_FIRE'
          : pipelineResult.isPersistentSource || pipelineResult.riskLevel === 'LOW'
          ? 'NORMAL'
          : 'ABNORMAL';

      updateEventStmt.run({
        id: row.id,
        baseline_frp: pipelineResult.stageAPersistence.baselineFrp,
        baseline_ratio: pipelineResult.baselineRatio,
        classification: pipelineResult.finalClassification,
        classification_confidence: Math.round(pipelineResult.primaryConfidence * 100),
        risk_score: pipelineResult.operationalRiskScore,
        risk_level: pipelineResult.riskLevel,
        abnormality_status: abnormalityStatus,
        persistence_score: Math.round(pipelineResult.persistenceScore * 100),
        persistence_days_ratio: `${pipelineResult.stageAPersistence.rollingFeatures.activeDays30d} / 30 days`,
        land_cover: geo.landCover,
        distance_to_forest_m: geo.forestDistanceKm * 1000,
        location_name: geo.location,
        state: geo.state,
        district: geo.district,
        nearest_facility_name: geo.facilityName,
        nearest_facility_type: geo.facilityType,
        nearest_facility_distance_m: geo.facilityDistanceMeters,
        class_probabilities: JSON.stringify(normalizedProbs),
        explainability_reasons: JSON.stringify(
          pipelineResult.evidence.map((e) => ({
            text: e.text,
            type: e.category,
            verified: e.verified,
          }))
        ),
        behaviour_status: pipelineResult.behaviourAnalysis.behaviourStatus,
        thermal_abnormality_score: pipelineResult.behaviourAnalysis.thermalAbnormalityScore,
        robust_z_score: pipelineResult.behaviourAnalysis.robustZScore,
        surge_ratio: pipelineResult.behaviourAnalysis.surgeRatio,
        historical_percentile: pipelineResult.behaviourAnalysis.historicalPercentile,
        mad_frp_30d: pipelineResult.behaviourAnalysis.madFrp30d,
        unknown_flag: pipelineResult.unknownFlag ? 1 : 0,
      });

      deleteAlertStmt.run(row.id);
      if (pipelineResult.riskLevel === 'CRITICAL' || pipelineResult.riskLevel === 'HIGH' || pipelineResult.finalClassification === 'Industrial Fire') {
        const cleanDate = ts.slice(0, 10).replace(/-/g, '');
        upsertAlertStmt.run({
          id: `ALT-${cleanDate}-${row.event_id}`,
          thermal_event_id: row.id,
          event_id: row.event_id,
          location_name: geo.location,
          classification: pipelineResult.finalClassification,
          severity: pipelineResult.riskLevel,
          alert_type: pipelineResult.finalClassification === 'Industrial Fire' ? 'CRITICAL_INDUSTRIAL_FIRE' : 'THERMAL_SURGE',
          status: 'ACTIVE',
          frp: row.frp,
          baseline_multiple: pipelineResult.baselineRatio,
          created_at: ts,
          message: `${pipelineResult.finalClassification.toUpperCase()} DETECTED: Radiance ${Number(row.frp).toFixed(1)} MW (${pipelineResult.baselineRatio.toFixed(1)}× baseline) at ${geo.location}`,
          explanation_summary: pipelineResult.explanationSummary,
          latitude: row.latitude,
          longitude: row.longitude,
        });
      }

      reclassified++;
    }
  });

  tx();
  return { reclassified };
}

export type ThermalEventRecord = Record<string, any>;

export function getThermalEventById(id: string): { event: Record<string, any> | null } {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM thermal_events WHERE (id = ? OR event_id = ?) AND id NOT LIKE 'FLX-%'`).get(id, id) as Record<string, any> | undefined;
  return { event: row || null };
}

export function getThermalEvents(filter: {
  confidenceMin?: number;
  riskLevel?: string;
  classification?: string;
  status?: string;
  limit?: number;
} = {}): Record<string, unknown>[] {
  const db = getDb();
  let query = `SELECT * FROM thermal_events WHERE id NOT LIKE 'FLX-%'`;
  const params: (string | number)[] = [];

  if (filter.confidenceMin !== undefined) {
    query += ` AND confidence >= ?`;
    params.push(filter.confidenceMin);
  }
  if (filter.riskLevel) {
    query += ` AND risk_level = ?`;
    params.push(filter.riskLevel.toUpperCase());
  }
  if (filter.classification) {
    query += ` AND classification = ?`;
    params.push(filter.classification);
  }
  if (filter.status) {
    query += ` AND abnormality_status = ?`;
    params.push(filter.status);
  }

  query += ` ORDER BY timestamp DESC LIMIT ?`;
  params.push(filter.limit || 150);

  return db.prepare(query).all(...params) as Record<string, unknown>[];
}

function logIngestionRun(
  source: string,
  satellite: string,
  ingested: number,
  deduplicated: number,
  status: string,
  latencyMs: number,
  error?: string
) {
  try {
    const db = getDb();
    db.prepare(`
      INSERT INTO ingestion_runs (
        id, source, satellite, records_ingested, records_deduplicated,
        status, latency_ms, sync_time, error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `RUN-${Date.now()}`,
      source,
      satellite,
      ingested,
      deduplicated,
      status,
      latencyMs,
      new Date().toISOString(),
      error || null
    );
  } catch (e) {
    console.error('Failed to log ingestion run:', e);
  }
}
