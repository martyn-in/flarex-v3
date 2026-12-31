import { DataSourceStatus, AIAssistantMessage } from '@/types';

export const DATA_SOURCES_LIST: DataSourceStatus[] = [
  {
    name: '1. NASA FIRMS Live NRT Stream',
    type: 'Satellite Constellation',
    status: 'Online',
    latency: '1.5s',
    description: 'VIIRS NOAA-20/S-NPP (375m) & MODIS (1km) active fire detections ingested into the two-stage intelligence pipeline',
    lastSync: 'Live NRT',
  },
  {
    name: '2. Mobile HTTP SOS Gateway',
    type: 'Mobile HTTP Stream',
    status: 'Online',
    latency: '5s Poll',
    description: 'CORS-enabled HTTP POST receiver (/api/sos) & optional external mobile backend sync for real-time ground distress alerts',
    lastSync: 'Continuous',
  },
  {
    name: '3. Industrial Facility GIS Registry',
    type: 'GIS Context',
    status: 'Synchronized',
    latency: 'Local SQLite',
    description: 'Curated coordinates of real Indian refineries, petrochemical hubs, steel plants, power stations, and coalfields',
    lastSync: 'Continuous',
  },
  {
    name: '4. Land Cover & Regional Context',
    type: 'Land Cover',
    status: 'Synchronized',
    latency: 'Real-time',
    description: 'Geospatial land cover zoning (Industrial / Built-up, Forest, Cropland, Mining / Bare Soil) for Stage B classification',
    lastSync: 'Continuous',
  },
  {
    name: '5. Sentinel-2 Optical MSI',
    type: 'Optical Verification',
    status: 'Available',
    latency: 'On Demand',
    description: '10m multispectral metadata reference for post-detection visual verification of high-radiance events',
    lastSync: 'On Demand',
  },
  {
    name: 'FLAREX Two-Stage Classifier Pipeline',
    type: 'AI Inference',
    status: 'Online',
    latency: 'Local Engine',
    description: 'Stage A spatiotemporal persistence engine + Stage B multi-class ML classifier with facility thermal behaviour scoring',
    lastSync: 'Real-time',
  },
];

export const INITIAL_AI_MESSAGES: AIAssistantMessage[] = [
  {
    id: 'ai-init-1',
    sender: 'assistant',
    text: 'FLAREX Live Thermal Intelligence Copilot online. Connected directly to real-time classified NASA FIRMS detections in SQLite. Ask me about active fires, class distributions, or abnormal anomalies.',
    timestamp: 'Live',
  },
];
