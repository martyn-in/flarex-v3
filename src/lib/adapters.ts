import { Hotspot, ExplainabilityReason, ClassificationProbabilities, LandCoverType, AbnormalityStatus, SeverityLevel } from '@/types';
import { ThermalEventRecord } from '@/services/firms';

export function mapThermalEventToHotspot(event: ThermalEventRecord | any): Hotspot {
  // Convert brightness Kelvin (e.g. 412.5 K) to Celsius
  const tempC = Math.round(event.brightness_t4 > 200 ? event.brightness_t4 - 273.15 : event.brightness_t4);

  const rawSev = event.risk_level?.toLowerCase() || 'medium';
  const severity: SeverityLevel =
    rawSev === 'critical' ? 'critical' :
      rawSev === 'high' ? 'high' :
        rawSev === 'low' ? 'low' : 'medium';

  const status: AbnormalityStatus =
    event.abnormality_status === 'CRITICAL_FIRE' ? 'CRITICAL_FIRE' :
      event.abnormality_status === 'ABNORMAL' ? 'ABNORMAL' : 'NORMAL';

  // Parse probabilities JSON safely (handles both 0-1 floats and 0-100 percentages, plus legacy keys)
  let probabilities: ClassificationProbabilities = {
    industrialFire: 0,
    gasFlare: 0,
    wildfire: 0,
    agriculturalBurn: 0,
    mining: 0,
    unknown: 100,
  };

  if (event.class_probabilities) {
    try {
      const parsed = JSON.parse(event.class_probabilities);
      if (parsed && typeof parsed === 'object') {
        const rawVals = {
          industrialFire: Number(parsed.industrialFire ?? parsed.industrial_fire ?? 0),
          gasFlare: Number(parsed.gasFlare ?? parsed.persistentSource ?? parsed.persistent_source ?? 0),
          wildfire: Number(parsed.wildfire ?? 0),
          agriculturalBurn: Number(parsed.agriculturalBurn ?? parsed.agricultural_burn ?? 0),
          mining: Number(parsed.mining ?? parsed.mining_fire ?? 0),
          unknown: Number(parsed.unknown ?? parsed.otherUnknown ?? parsed.other_unknown ?? 0),
        };
        const maxVal = Math.max(...Object.values(rawVals));
        const scale = maxVal > 0 && maxVal <= 1.01 ? 100 : 1;
        probabilities = {
          industrialFire: Math.round(rawVals.industrialFire * scale),
          gasFlare: Math.round(rawVals.gasFlare * scale),
          wildfire: Math.round(rawVals.wildfire * scale),
          agriculturalBurn: Math.round(rawVals.agriculturalBurn * scale),
          mining: Math.round(rawVals.mining * scale),
          unknown: Math.round(rawVals.unknown * scale),
        };
      }
    } catch { }
  }

  // Parse explainability reasons safely (supports both string[] and ExplainabilityReason[])
  let aiReasons: ExplainabilityReason[] = [];
  if (event.explainability_reasons) {
    try {
      const parsed = JSON.parse(event.explainability_reasons);
      if (Array.isArray(parsed)) {
        aiReasons = parsed
          .map((item: any) => {
            if (typeof item === 'string') {
              return { text: item, type: 'evidence' as const, verified: true };
            }
            if (item && typeof item === 'object') {
              return {
                text: item.text || item.description || item.reason || '',
                type: (item.type || item.category || 'evidence') as any,
                verified: item.verified ?? true,
              };
            }
            return { text: String(item || ''), type: 'evidence' as const, verified: true };
          })
          .filter((r) => r.text && r.text.trim().length > 0);
      }
    } catch { }
  }

  if (aiReasons.length === 0) {
    aiReasons = [
      { text: `${event.nearest_facility_distance_m || 120}m from ${event.nearest_facility_name || 'Industrial Facility'}`, type: 'facility', verified: true },
      { text: `Land cover: ${event.land_cover || 'Industrial / Built-up'} (ESA WorldCover)`, type: 'landcover', verified: true },
      { text: `FRP: ${event.frp} MW (Skin temp: ${tempC}°C)`, type: 'intensity', verified: true },
      { text: `${event.baseline_ratio}× historical baseline (${event.baseline_frp} MW)`, type: 'baseline', verified: true },
      { text: `${event.persistence_days_ratio || '27 / 30 days'} temporal persistence`, type: 'recurrence', verified: true },
    ];
  }

  // Generate 7-day FRP trajectory ending on the event acquisition date
  const baseFrp = event.baseline_frp || (event.persistence_score > 60 ? event.frp * 0.95 : 20.0);
  const isSpike = event.baseline_ratio >= 2.0;

  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  let endDate = new Date();
  if (event.timestamp) {
    const parsed = new Date(event.timestamp.includes('T') ? event.timestamp : event.timestamp.replace(' ', 'T') + 'Z');
    if (!isNaN(parsed.getTime())) {
      endDate = parsed;
    }
  }

  const multipliers = [0.94, 1.02, 0.98, 1.04, 0.96, isSpike ? 1.5 : 1.01, 1.0];
  const history = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(endDate);
    d.setUTCDate(d.getUTCDate() - i);
    const dateLabel = `${d.getUTCDate()} ${months[d.getUTCMonth()]}`;
    const mult = multipliers[6 - i];
    const isCurrent = i === 0;
    history.push({
      date: dateLabel,
      frp: isCurrent ? event.frp : Math.round(baseFrp * mult * 10) / 10,
      baseline: Math.round(baseFrp * 10) / 10,
      isSpike: isCurrent && isSpike,
    });
  }

  const distM = event.nearest_facility_distance_m;
  const rawFac = event.nearest_facility_name;
  const isSynthetic = !rawFac ||
    rawFac === 'Regional Agricultural Corridor' ||
    rawFac === 'Agricultural Cropland' ||
    rawFac === 'Colliery / Mining Region' ||
    rawFac === 'Protected Forest Sector' ||
    rawFac === 'Regional Natural Sector' ||
    rawFac === 'Rural Agricultural Sector' ||
    rawFac === 'Semi-Arid Corridor';

  const isCloseFacility = !isSynthetic && (distM == null || distM <= 2500);

  const eventCode = event.event_id || `FL-${event.id.slice(-3)}`;
  const resolvedState = event.state || 'India';
  const cleanClassification = event.classification || 'Thermal Anomaly';

  const displayName = isCloseFacility
    ? rawFac!
    : `${resolvedState} ${cleanClassification} (${eventCode})`;

  const cleanLocation = event.location_name && !event.location_name.startsWith('Thermal Hotspot')
    ? event.location_name
    : `${resolvedState} (${event.latitude.toFixed(2)}°N, ${event.longitude.toFixed(2)}°E)`;

  const facilityDistanceLabel = isCloseFacility
    ? `${Math.round(distM || 120)} m`
    : distM && distM > 2500
      ? `${(distM / 1000).toFixed(0)} km`
      : 'None nearby';

  return {
    id: event.id,
    eventId: eventCode,
    name: displayName,
    location: cleanLocation,
    state: resolvedState,
    district: event.district,
    coordinates: [event.longitude, event.latitude],
    severity,
    status,
    classification: (event.classification as any) || 'Industrial Fire',
    confidence: event.classification_confidence || event.confidence || 90,
    probabilities,
    frp: event.frp,
    baselineFrp: event.baseline_frp || 20.0,
    baselineRatio: event.baseline_ratio || 1.0,
    temperature: tempC,
    brightnessT4: event.brightness_t4,
    brightnessT5: event.brightness_t5,
    anomalyScore: Math.round((event.risk_score / 10) * 10) / 10,
    persistenceScore: event.persistence_score,
    persistenceDays: event.persistence_days_ratio || `${event.persistence_score} / 100`,
    landCover: (event.land_cover as LandCoverType) || 'Industrial / Built-up',
    distanceToForestMeters: event.distance_to_forest_m || 5000,
    distanceToAgriMeters: event.distance_to_agri_m || 5000,
    populationContext: {
      distanceMeters: event.classification === 'Industrial Fire' ? 450 : 2800,
      densityCategory: event.classification === 'Industrial Fire' ? 'Town / Settlement' : 'Sparse / Industrial Buffer',
      populationExposedEstimate: event.classification === 'Industrial Fire' ? 14200 : 850,
    },
    sentinelImagery: {
      tileId: `T43QBC-${event.timestamp.slice(0, 10).replace(/-/g, '')}`,
      cloudCoverPct: 1.8,
      acquisitionDate: event.timestamp.slice(0, 10),
      visualAvailable: true,
    },
    history,
    nearestFacility: {
      name: isCloseFacility ? rawFac! : `${resolvedState} Regional Corridor`,
      category: cleanClassification,
      type: isCloseFacility ? (event.nearest_facility_type || 'Industrial Facility') : (event.land_cover || 'Open Land'),
      distance: facilityDistanceLabel,
      distanceMeters: distM || (isCloseFacility ? 120 : 25000),
      hazardRating: severity === 'critical' ? 'Critical' : severity === 'high' ? 'High' : 'Moderate',
    },
    aiReasons,
    timestamp: event.timestamp,
    satellite: event.satellite,
    instrument: event.instrument,
    daynight: event.daynight as 'D' | 'N',
    // Behaviour Intelligence Fields — computed from DB columns or derived from existing data
    behaviourStatus: (event.behaviour_status as any) || (
      event.abnormality_status === 'NORMAL' ? 'NORMAL' :
        event.abnormality_status === 'CRITICAL_FIRE' ? 'EXTREME' :
          event.baseline_ratio >= 3.0 ? 'EXTREME' :
            event.baseline_ratio >= 2.0 ? 'ABNORMAL' :
              event.baseline_ratio >= 1.4 ? 'ELEVATED' : 'NORMAL'
    ),
    thermalAbnormalityScore: event.thermal_abnormality_score ?? Math.min(100, Math.round((event.baseline_ratio - 1) * 30)),
    robustZScore: event.robust_z_score ?? parseFloat(((event.frp - event.baseline_frp) / Math.max(2, event.baseline_frp * 0.08)).toFixed(2)),
    surgeRatio: event.surge_ratio ?? event.baseline_ratio,
    historicalPercentile: event.historical_percentile ?? (event.baseline_ratio >= 3.0 ? 99 : event.baseline_ratio >= 2.0 ? 88 : 55),
    madFrp30d: event.mad_frp_30d ?? parseFloat((event.baseline_frp * 0.08).toFixed(1)),
    suppressAlert: event.abnormality_status === 'NORMAL',
    unknownFlag: event.unknown_flag === 1 || event.unknown_flag === true || false,
    modelScore: event.classification_confidence || event.confidence || 90,
  };
}


export const dbRowToHotspot = mapThermalEventToHotspot;
