import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

let dbInstance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (dbInstance) return dbInstance;

  const isVercel = Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production';
  const dataDir = isVercel ? '/tmp' : path.join(process.cwd(), 'data');

  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
  } catch {}

  const dbPath = path.join(dataDir, 'flarex.sqlite');
  const sourceDbPath = path.join(process.cwd(), 'data', 'flarex.sqlite');

  if (isVercel && !fs.existsSync(dbPath) && fs.existsSync(sourceDbPath)) {
    try {
      fs.copyFileSync(sourceDbPath, dbPath);
    } catch (e) {
      console.error('Failed to copy initial database to /tmp:', e);
    }
  }

  const db = new Database(dbPath);
  try {
    db.pragma('journal_mode = WAL');
  } catch {}
  try {
    db.pragma('foreign_keys = ON');
  } catch {}

  // Initialize unified schema
  initSchema(db);

  dbInstance = db;
  return dbInstance;
}

function initSchema(db: Database.Database) {
  db.exec(`
    -- 1. THERMAL OBSERVATIONS & EVENTS TABLE
    CREATE TABLE IF NOT EXISTS thermal_events (
      id TEXT PRIMARY KEY,
      event_id TEXT UNIQUE NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      timestamp TEXT NOT NULL,
      acquisition_time TEXT,
      ingestion_time TEXT DEFAULT CURRENT_TIMESTAMP,
      satellite TEXT NOT NULL,
      instrument TEXT NOT NULL,
      brightness_t4 REAL NOT NULL,
      brightness_t5 REAL,
      frp REAL NOT NULL,
      baseline_frp REAL NOT NULL DEFAULT 20.0,
      baseline_ratio REAL NOT NULL DEFAULT 1.0,
      confidence REAL NOT NULL,
      daynight TEXT NOT NULL,
      classification TEXT DEFAULT 'Other / Unknown Thermal Anomaly',
      classification_confidence REAL DEFAULT 50,
      risk_score REAL DEFAULT 0,
      risk_level TEXT DEFAULT 'LOW',
      abnormality_status TEXT DEFAULT 'NORMAL',
      persistence_score REAL DEFAULT 0,
      persistence_days_ratio TEXT DEFAULT '1 / 30 days',
      land_cover TEXT DEFAULT 'Cropland / Agriculture',
      distance_to_forest_m REAL DEFAULT 5000,
      distance_to_agri_m REAL DEFAULT 5000,
      location_name TEXT NOT NULL,
      state TEXT,
      district TEXT,
      nearest_facility_name TEXT,
      nearest_facility_type TEXT,
      nearest_facility_distance_m REAL,
      class_probabilities TEXT,
      explainability_reasons TEXT,
      source_provider TEXT DEFAULT 'NASA_FIRMS_VIIRS',
      behaviour_status TEXT DEFAULT 'NORMAL',
      thermal_abnormality_score REAL DEFAULT 0,
      robust_z_score REAL DEFAULT 0,
      surge_ratio REAL DEFAULT 1.0,
      historical_percentile REAL DEFAULT 50,
      mad_frp_30d REAL DEFAULT 2.0,
      unknown_flag INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 1B. HISTORICAL OBSERVATIONS TABLE
    CREATE TABLE IF NOT EXISTS historical_observations (
      id TEXT PRIMARY KEY,
      hotspot_id TEXT,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      acq_date TEXT NOT NULL,
      acq_time TEXT NOT NULL,
      datetime TEXT NOT NULL,
      frp REAL NOT NULL,
      brightness REAL NOT NULL,
      satellite TEXT NOT NULL,
      confidence REAL NOT NULL
    );
  `);

  // Safe migration: ensure all columns exist in thermal_events before creating indexes
  try {
    const existingCols = (db.prepare(`PRAGMA table_info(thermal_events)`).all() as Array<{ name: string }>).map((c) => c.name);
    const colsToAdd: [string, string][] = [
      ['acquisition_time', 'TEXT'],
      ['ingestion_time', 'TEXT DEFAULT CURRENT_TIMESTAMP'],
      ['baseline_frp', 'REAL NOT NULL DEFAULT 20.0'],
      ['baseline_ratio', 'REAL NOT NULL DEFAULT 1.0'],
      ['abnormality_status', "TEXT DEFAULT 'NORMAL'"],
      ['persistence_score', 'REAL DEFAULT 0'],
      ['persistence_days_ratio', "TEXT DEFAULT '1 / 30 days'"],
      ['land_cover', "TEXT DEFAULT 'Cropland / Agriculture'"],
      ['distance_to_forest_m', 'REAL DEFAULT 5000'],
      ['distance_to_agri_m', 'REAL DEFAULT 5000'],
      ['nearest_facility_name', 'TEXT'],
      ['nearest_facility_type', 'TEXT'],
      ['nearest_facility_distance_m', 'REAL'],
      ['class_probabilities', 'TEXT'],
      ['explainability_reasons', 'TEXT'],
      ['source_provider', "TEXT DEFAULT 'NASA_FIRMS_VIIRS'"],
      ['behaviour_status', "TEXT DEFAULT 'NORMAL'"],
      ['thermal_abnormality_score', 'REAL DEFAULT 0'],
      ['robust_z_score', 'REAL DEFAULT 0'],
      ['surge_ratio', 'REAL DEFAULT 1.0'],
      ['historical_percentile', 'REAL DEFAULT 50'],
      ['mad_frp_30d', 'REAL DEFAULT 2.0'],
      ['unknown_flag', 'INTEGER DEFAULT 0'],
    ];
    for (const [col, colDef] of colsToAdd) {
      if (!existingCols.includes(col)) {
        try {
          db.exec(`ALTER TABLE thermal_events ADD COLUMN ${col} ${colDef};`);
        } catch {}
      }
    }
  } catch {}

  // Safe migration for alerts table
  try {
    const fks = db.prepare(`PRAGMA foreign_key_list(alerts)`).all() as Array<{ table: string }>;
    if (fks.some((fk) => fk.table === 'hotspots')) {
      db.exec(`DROP TABLE IF EXISTS alerts;`);
    }
  } catch {}

  try {
    const alertCols = (db.prepare(`PRAGMA table_info(alerts)`).all() as Array<{ name: string }>).map((c) => c.name);
    const alertColsToAdd: [string, string][] = [
      ['thermal_event_id', 'TEXT'],
      ['event_id', 'TEXT'],
      ['alert_type', "TEXT DEFAULT 'THERMAL_SPIKE'"],
      ['baseline_multiple', 'REAL DEFAULT 1.0'],
    ];
    for (const [col, colDef] of alertColsToAdd) {
      if (!alertCols.includes(col)) {
        try {
          db.exec(`ALTER TABLE alerts ADD COLUMN ${col} ${colDef};`);
        } catch {}
      }
    }
  } catch {}

  // Safe migration for persistent_sources table
  try {
    const psCols = (db.prepare(`PRAGMA table_info(persistent_sources)`).all() as Array<{ name: string }>).map((c) => c.name);
    const psColsToAdd: [string, string][] = [
      ['persistence_score', 'REAL DEFAULT 80.0'],
      ['active_days_90d', 'INTEGER DEFAULT 70'],
      ['frp_variance', 'REAL DEFAULT 5.0'],
      ['is_operational_flare', 'INTEGER DEFAULT 0'],
      ['last_detected', 'TEXT'],
      ['operational_status', "TEXT DEFAULT 'ACTIVE'"],
      ['peak_frp', 'REAL DEFAULT 50.0'],
      ['current_frp', 'REAL DEFAULT 40.0'],
      ['total_detections', 'INTEGER DEFAULT 100'],
      ['first_seen', 'TEXT DEFAULT CURRENT_TIMESTAMP'],
      ['last_seen', 'TEXT DEFAULT CURRENT_TIMESTAMP'],
    ];
    for (const [col, colDef] of psColsToAdd) {
      if (!psCols.includes(col)) {
        try {
          db.exec(`ALTER TABLE persistent_sources ADD COLUMN ${col} ${colDef};`);
        } catch {}
      }
    }
  } catch {}

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_thermal_events_coords ON thermal_events(latitude, longitude);
    CREATE INDEX IF NOT EXISTS idx_thermal_events_time ON thermal_events(timestamp);
    CREATE INDEX IF NOT EXISTS idx_thermal_events_event_id ON thermal_events(event_id);
    CREATE INDEX IF NOT EXISTS idx_thermal_events_class ON thermal_events(classification);
    CREATE INDEX IF NOT EXISTS idx_thermal_events_status ON thermal_events(abnormality_status);

    -- 2. INDUSTRIAL FACILITIES REGISTRY (REAL STATIC GIS COORDINATES)
    CREATE TABLE IF NOT EXISTS industrial_facilities (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      facility_type TEXT NOT NULL,
      sector TEXT NOT NULL,
      hazard_rating TEXT DEFAULT 'Moderate',
      state TEXT NOT NULL,
      district TEXT,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      typical_frp REAL DEFAULT 25.0,
      active_permits INTEGER DEFAULT 1,
      spcb_station_id TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_industrial_facilities_coords ON industrial_facilities(latitude, longitude);

    -- 3. PERSISTENT SOURCES
    CREATE TABLE IF NOT EXISTS persistent_sources (
      id TEXT PRIMARY KEY,
      source_name TEXT NOT NULL,
      facility_id TEXT,
      cluster_latitude REAL NOT NULL,
      cluster_longitude REAL NOT NULL,
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      last_detected TEXT,
      active_days_30d INTEGER DEFAULT 1,
      active_days_90d INTEGER DEFAULT 1,
      total_detections INTEGER DEFAULT 1,
      mean_frp REAL NOT NULL,
      peak_frp REAL NOT NULL,
      current_frp REAL NOT NULL,
      frp_variance REAL DEFAULT 5.0,
      persistence_score REAL DEFAULT 80.0,
      is_operational_flare INTEGER DEFAULT 0,
      operational_status TEXT DEFAULT 'NORMAL',
      classification TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (facility_id) REFERENCES industrial_facilities(id) ON DELETE SET NULL
    );

    -- 4. ALERTS TABLE
    CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      hotspot_id TEXT,
      thermal_event_id TEXT,
      event_id TEXT,
      location_name TEXT NOT NULL,
      classification TEXT NOT NULL,
      severity TEXT NOT NULL,
      alert_type TEXT NOT NULL DEFAULT 'THERMAL_SPIKE',
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      frp REAL NOT NULL,
      baseline_multiple REAL NOT NULL,
      frp_deviation_ratio REAL DEFAULT 1.0,
      created_at TEXT NOT NULL,
      acknowledged_at TEXT,
      acknowledged_by TEXT,
      message TEXT NOT NULL,
      explanation_summary TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts(status);
    CREATE INDEX IF NOT EXISTS idx_alerts_severity ON alerts(severity);

    -- 5. INGESTION RUNS LOG
    CREATE TABLE IF NOT EXISTS ingestion_runs (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      satellite TEXT NOT NULL,
      records_ingested INTEGER NOT NULL,
      records_deduplicated INTEGER DEFAULT 0,
      status TEXT NOT NULL,
      latency_ms INTEGER DEFAULT 0,
      sync_time TEXT NOT NULL,
      error_message TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 6. USER & SYSTEM SETTINGS
    CREATE TABLE IF NOT EXISTS user_settings (
      id TEXT PRIMARY KEY DEFAULT 'default_user',
      temperature_unit TEXT DEFAULT 'C',
      critical_frp_threshold REAL DEFAULT 15.0,
      refresh_interval TEXT DEFAULT '30s',
      audio_alerts INTEGER DEFAULT 1,
      show_boundaries INTEGER DEFAULT 0,
      show_industrial_clusters INTEGER DEFAULT 1,
      active_map_layers TEXT DEFAULT '{"satellite":true,"heatmap":false,"industrial":true,"boundaries":false}',
      sos_backend_url TEXT DEFAULT '',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 7. REPORT JOBS
    CREATE TABLE IF NOT EXISTS report_jobs (
      id TEXT PRIMARY KEY,
      thermal_event_id TEXT,
      report_type TEXT NOT NULL,
      report_name TEXT NOT NULL,
      format TEXT NOT NULL,
      status TEXT DEFAULT 'COMPLETED',
      file_size TEXT,
      generated_at TEXT NOT NULL,
      metadata JSON
    );

    -- 8. DISPATCH REQUESTS & LOGS
    CREATE TABLE IF NOT EXISTS dispatch_requests (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      facility_name TEXT NOT NULL,
      destination_agency TEXT NOT NULL,
      contact_method TEXT NOT NULL,
      status TEXT NOT NULL,
      is_simulation INTEGER DEFAULT 1,
      idempotency_key TEXT UNIQUE,
      payload_json TEXT NOT NULL,
      provider_response TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 9. AUDIT LOGS
    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT 'OPERATOR_CONSOLE',
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      details TEXT,
      ip_address TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 10. CLASSIFICATION RUNS EVALUATION
    CREATE TABLE IF NOT EXISTS classification_runs (
      id TEXT PRIMARY KEY,
      thermal_event_id TEXT NOT NULL,
      model_version TEXT NOT NULL,
      predicted_class TEXT NOT NULL,
      confidence REAL NOT NULL,
      probabilities_json TEXT NOT NULL,
      features_snapshot_json TEXT NOT NULL,
      inference_latency_ms REAL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (thermal_event_id) REFERENCES thermal_events(id) ON DELETE CASCADE
    );

    -- 11. LIVE MOBILE HTTP SOS ALERTS
    CREATE TABLE IF NOT EXISTS sos_alerts (
      id TEXT PRIMARY KEY,
      external_id TEXT UNIQUE,
      sos_code TEXT NOT NULL,
      sender_name TEXT DEFAULT 'Mobile Reporter',
      phone TEXT,
      device_id TEXT,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      accuracy_m REAL,
      location_name TEXT,
      emergency_type TEXT DEFAULT 'FIRE_SOS',
      severity TEXT DEFAULT 'CRITICAL',
      message TEXT,
      battery_pct INTEGER,
      media_url TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      source TEXT NOT NULL DEFAULT 'MOBILE_HTTP',
      raw_payload TEXT,
      acknowledged_at TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_sos_alerts_status ON sos_alerts(status);
    CREATE INDEX IF NOT EXISTS idx_sos_alerts_created ON sos_alerts(created_at);
  `);

  // Safe migration for user_settings.sos_backend_url
  try {
    const settingsCols = (db.prepare(`PRAGMA table_info(user_settings)`).all() as Array<{ name: string }>).map((c) => c.name);
    if (!settingsCols.includes('sos_backend_url')) {
      db.exec(`ALTER TABLE user_settings ADD COLUMN sos_backend_url TEXT DEFAULT '';`);
    }
  } catch {}

  // Ensure default user settings row exists
  try {
    db.prepare(`
      INSERT OR IGNORE INTO user_settings (id, temperature_unit, critical_frp_threshold, refresh_interval, audio_alerts, show_boundaries, show_industrial_clusters, sos_backend_url)
      VALUES ('default_user', 'C', 15.0, '30s', 1, 0, 1, '')
    `).run();
  } catch {}

  // One-time cleanup: purge all legacy mock/demo fire records (never touch real FIRMS-* or sos_alerts)
  try {
    db.exec(`
      DELETE FROM thermal_events WHERE id LIKE 'FLX-%';
      DELETE FROM alerts WHERE thermal_event_id LIKE 'FLX-%' OR id LIKE 'ALT-0%' OR id LIKE 'ALT-2026-%';
      DELETE FROM persistent_sources WHERE id IN ('PS-JAM-001','PS-DHJ-002','PS-KRB-003','PS-BKR-004','PS-DGB-005','PS-PRD-006');
      DELETE FROM report_jobs WHERE thermal_event_id LIKE 'FLX-%';
    `);
  } catch {}

  // Ensure real static Indian industrial facility coordinates are registered (no mock fire events)
  ensureRealInfrastructureRegistry(db);
}

/**
 * Populates static GIS coordinates of real major Indian industrial, refinery, steel,
 * thermal power, and mining facilities used purely for spatial enrichment of live FIRMS detections.
 * Does NOT insert any mock/demo thermal fire events.
 */
export function ensureRealInfrastructureRegistry(db: Database.Database) {
  // Remove legacy fake non-industrial placeholders if present
  try {
    db.exec(`DELETE FROM industrial_facilities WHERE id IN ('FAC-007', 'FAC-008');`);
  } catch {}

  const realFacilities = [
    {
      id: 'FAC-001',
      name: 'ONGC Dahej Petrochemical Refinery',
      facility_type: 'Petrochemical & Chemical Refinery',
      sector: 'Petrochemical',
      hazard_rating: 'Critical',
      state: 'Gujarat',
      district: 'Bharuch',
      latitude: 21.7125,
      longitude: 72.5842,
      typical_frp: 35.0,
      active_permits: 48,
    },
    {
      id: 'FAC-002',
      name: 'Korba Super Thermal Power Plant',
      facility_type: 'Thermal Power Generation Station',
      sector: 'Power Generation',
      hazard_rating: 'High',
      state: 'Chhattisgarh',
      district: 'Korba',
      latitude: 22.3595,
      longitude: 82.7501,
      typical_frp: 28.0,
      active_permits: 14,
    },
    {
      id: 'FAC-003',
      name: 'Bokaro Integrated Steel Plant',
      facility_type: 'Integrated Steel Plant & Blast Furnace',
      sector: 'Steel & Metallurgy',
      hazard_rating: 'High',
      state: 'Jharkhand',
      district: 'Bokaro',
      latitude: 23.6693,
      longitude: 86.1511,
      typical_frp: 25.0,
      active_permits: 22,
    },
    {
      id: 'FAC-004',
      name: 'Jamnagar Mega Refinery Complex',
      facility_type: 'Oil Refinery & Petrochemical Flare Unit',
      sector: 'Refinery',
      hazard_rating: 'High',
      state: 'Gujarat',
      district: 'Jamnagar',
      latitude: 22.3789,
      longitude: 69.8654,
      typical_frp: 45.0,
      active_permits: 62,
    },
    {
      id: 'FAC-005',
      name: 'Jharia Coalfield Open Cast Mine',
      facility_type: 'Coal Extraction & Mining Zone',
      sector: 'Mining',
      hazard_rating: 'High',
      state: 'Jharkhand',
      district: 'Dhanbad',
      latitude: 23.7503,
      longitude: 86.4172,
      typical_frp: 22.0,
      active_permits: 9,
    },
    {
      id: 'FAC-006',
      name: 'Digboi Oil & Gas Field',
      facility_type: 'Oil & Gas Production Refinery',
      sector: 'Upstream Oil & Gas',
      hazard_rating: 'Moderate',
      state: 'Assam',
      district: 'Tinsukia',
      latitude: 27.3821,
      longitude: 95.6284,
      typical_frp: 20.0,
      active_permits: 18,
    },
    {
      id: 'FAC-009',
      name: 'Hazira LNG Processing Terminal',
      facility_type: 'Gas Terminal & Petrochemical Zone',
      sector: 'Petrochemical',
      hazard_rating: 'High',
      state: 'Gujarat',
      district: 'Surat',
      latitude: 21.1147,
      longitude: 72.6514,
      typical_frp: 24.0,
      active_permits: 31,
    },
    {
      id: 'FAC-010',
      name: 'Paradeep Oil Refinery Complex',
      facility_type: 'Oil Refinery & Petrochemical',
      sector: 'Petrochemical',
      hazard_rating: 'High',
      state: 'Odisha',
      district: 'Jagatsinghpur',
      latitude: 20.2642,
      longitude: 86.6715,
      typical_frp: 22.0,
      active_permits: 25,
    },
    {
      id: 'FAC-011',
      name: 'IOCL Vadodara (Koyali) Refinery',
      facility_type: 'Oil Refinery & Petrochemical',
      sector: 'Refinery',
      hazard_rating: 'High',
      state: 'Gujarat',
      district: 'Vadodara',
      latitude: 22.3716,
      longitude: 73.1128,
      typical_frp: 26.0,
      active_permits: 34,
    },
    {
      id: 'FAC-012',
      name: 'Mundra Ultra Mega Power & Port',
      facility_type: 'Thermal Power Generation Station',
      sector: 'Power Generation',
      hazard_rating: 'High',
      state: 'Gujarat',
      district: 'Kachchh',
      latitude: 22.8235,
      longitude: 69.5535,
      typical_frp: 24.0,
      active_permits: 20,
    },
    {
      id: 'FAC-013',
      name: 'Bhilai Integrated Steel Plant',
      facility_type: 'Integrated Steel Plant & Blast Furnace',
      sector: 'Steel & Metallurgy',
      hazard_rating: 'High',
      state: 'Chhattisgarh',
      district: 'Durg',
      latitude: 21.1938,
      longitude: 81.3944,
      typical_frp: 28.0,
      active_permits: 26,
    },
    {
      id: 'FAC-014',
      name: 'Tata Steel Jamshedpur Works',
      facility_type: 'Integrated Steel Plant & Blast Furnace',
      sector: 'Steel & Metallurgy',
      hazard_rating: 'High',
      state: 'Jharkhand',
      district: 'East Singhbhum',
      latitude: 22.7925,
      longitude: 86.1842,
      typical_frp: 30.0,
      active_permits: 29,
    },
    {
      id: 'FAC-015',
      name: 'Rourkela Steel Plant',
      facility_type: 'Integrated Steel Plant & Blast Furnace',
      sector: 'Steel & Metallurgy',
      hazard_rating: 'High',
      state: 'Odisha',
      district: 'Sundargarh',
      latitude: 22.2233,
      longitude: 84.8634,
      typical_frp: 24.0,
      active_permits: 19,
    },
    {
      id: 'FAC-016',
      name: 'Talcher & Angul Coalfield / Smelter',
      facility_type: 'Coal Mine & Thermal Power Complex',
      sector: 'Mining',
      hazard_rating: 'High',
      state: 'Odisha',
      district: 'Angul',
      latitude: 20.9467,
      longitude: 85.2063,
      typical_frp: 22.0,
      active_permits: 18,
    },
    {
      id: 'FAC-017',
      name: 'Haldia Petrochemical Complex',
      facility_type: 'Petrochemical & Oil Refinery',
      sector: 'Petrochemical',
      hazard_rating: 'High',
      state: 'West Bengal',
      district: 'Purba Medinipur',
      latitude: 22.0584,
      longitude: 88.1052,
      typical_frp: 22.0,
      active_permits: 23,
    },
    {
      id: 'FAC-018',
      name: 'Durgapur Steel Plant',
      facility_type: 'Integrated Steel Plant & Blast Furnace',
      sector: 'Steel & Metallurgy',
      hazard_rating: 'Moderate',
      state: 'West Bengal',
      district: 'Paschim Bardhaman',
      latitude: 23.5498,
      longitude: 87.2722,
      typical_frp: 20.0,
      active_permits: 17,
    },
    {
      id: 'FAC-019',
      name: 'Raniganj Coalfield Belt',
      facility_type: 'Coal Extraction & Mining Zone',
      sector: 'Mining',
      hazard_rating: 'High',
      state: 'West Bengal',
      district: 'Paschim Bardhaman',
      latitude: 23.6211,
      longitude: 87.1277,
      typical_frp: 18.0,
      active_permits: 12,
    },
    {
      id: 'FAC-020',
      name: 'Singrauli Super Thermal Power Hub',
      facility_type: 'Thermal Power & Coal Mining Hub',
      sector: 'Power Generation',
      hazard_rating: 'High',
      state: 'Madhya Pradesh',
      district: 'Singrauli',
      latitude: 24.0956,
      longitude: 82.6626,
      typical_frp: 26.0,
      active_permits: 21,
    },
    {
      id: 'FAC-021',
      name: 'IOCL Panipat Refinery & Petrochem',
      facility_type: 'Oil Refinery & Petrochemical',
      sector: 'Refinery',
      hazard_rating: 'High',
      state: 'Haryana',
      district: 'Panipat',
      latitude: 29.4614,
      longitude: 76.8744,
      typical_frp: 26.0,
      active_permits: 28,
    },
    {
      id: 'FAC-022',
      name: 'IOCL Mathura Oil Refinery',
      facility_type: 'Oil Refinery & Petrochemical',
      sector: 'Refinery',
      hazard_rating: 'High',
      state: 'Uttar Pradesh',
      district: 'Mathura',
      latitude: 27.4193,
      longitude: 77.6742,
      typical_frp: 22.0,
      active_permits: 20,
    },
    {
      id: 'FAC-023',
      name: 'Visakhapatnam Refinery & Steel Plant',
      facility_type: 'Oil Refinery & Integrated Steel Plant',
      sector: 'Petrochemical',
      hazard_rating: 'High',
      state: 'Andhra Pradesh',
      district: 'Visakhapatnam',
      latitude: 17.6388,
      longitude: 83.1753,
      typical_frp: 25.0,
      active_permits: 27,
    },
    {
      id: 'FAC-024',
      name: 'Chandrapur Thermal Power & Coal Belt',
      facility_type: 'Thermal Power & Coal Mining Zone',
      sector: 'Mining',
      hazard_rating: 'High',
      state: 'Maharashtra',
      district: 'Chandrapur',
      latitude: 19.9985,
      longitude: 79.2932,
      typical_frp: 20.0,
      active_permits: 15,
    },
    {
      id: 'FAC-025',
      name: 'Neyveli Lignite Mining & Power Corp',
      facility_type: 'Coal Mine & Thermal Power Complex',
      sector: 'Mining',
      hazard_rating: 'Moderate',
      state: 'Tamil Nadu',
      district: 'Cuddalore',
      latitude: 11.5594,
      longitude: 79.4765,
      typical_frp: 18.0,
      active_permits: 16,
    },
    {
      id: 'FAC-026',
      name: 'JSW Vijayanagar Steel Plant',
      facility_type: 'Integrated Steel Plant & Blast Furnace',
      sector: 'Steel & Metallurgy',
      hazard_rating: 'High',
      state: 'Karnataka',
      district: 'Ballari',
      latitude: 15.1743,
      longitude: 76.6634,
      typical_frp: 28.0,
      active_permits: 24,
    },
  ];

  const upsertFacility = db.prepare(`
    INSERT OR REPLACE INTO industrial_facilities (
      id, name, facility_type, sector, hazard_rating, state, district, latitude, longitude, typical_frp, active_permits
    ) VALUES (
      @id, @name, @facility_type, @sector, @hazard_rating, @state, @district, @latitude, @longitude, @typical_frp, @active_permits
    )
  `);

  const tx = db.transaction((list: typeof realFacilities) => {
    for (const f of list) upsertFacility.run(f);
  });
  tx(realFacilities);
}
