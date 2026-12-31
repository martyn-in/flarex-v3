/**
 * NASA FIRMS API Key Pool & Automatic Failover Manager
 * 
 * Features:
 * - Dynamic pool initialized from environment variables + 5 pre-configured verified keys
 * - Round-robin / health-aware selection
 * - Automatic detection of rate limits (HTTP 429, quota messages)
 * - Automatic failover to next healthy key
 * - Cooldown tracking so exhausted keys recover after their quota window resets
 */

export const DEFAULT_NASA_FIRMS_KEYS: string[] = [
  '61bf4ecc91535f67f28a5c0643691e80',
  'ff568701b36e9904827370acdb2b527b',
  '48db6f8e2586b2d31c0fe9dcdebe0875',
  '6009ca9b8edf2687b692c881aace7f3c',
  '15888742562a013cad7c80c910c6391e',
];

interface KeyStatus {
  key: string;
  failures: number;
  lastUsed: number;
  cooldownUntil: number;
  lastError?: string;
  totalSuccess: number;
}

const keyStatusMap = new Map<string, KeyStatus>();

/**
 * Retrieves all unique NASA FIRMS keys available from env vars and fallback pool.
 */
export function getAllFirmsKeys(): string[] {
  const envKeysRaw = process.env.NASA_FIRMS_MAP_KEYS || process.env.NASA_FIRMS_MAP_KEY || '';
  const parsedEnvKeys = envKeysRaw
    .split(',')
    .map((k) => k.trim())
    .filter((k) => k.length >= 20);

  return Array.from(new Set([...parsedEnvKeys, ...DEFAULT_NASA_FIRMS_KEYS]));
}

/**
 * Safely masks a key for logging and telemetry display (e.g. "ff56...527b").
 */
export function maskKey(key: string): string {
  if (!key || key.length < 8) return '****';
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

/**
 * Returns eligible keys sorted by health:
 * 1. Non-cooldown keys first
 * 2. Fewest consecutive failures
 * 3. Least recently used
 */
export function getEligibleKeys(): string[] {
  const allKeys = getAllFirmsKeys();
  const now = Date.now();

  return [...allKeys].sort((a, b) => {
    const statusA = keyStatusMap.get(a) || { failures: 0, cooldownUntil: 0, lastUsed: 0, key: a, totalSuccess: 0 };
    const statusB = keyStatusMap.get(b) || { failures: 0, cooldownUntil: 0, lastUsed: 0, key: b, totalSuccess: 0 };

    const inCooldownA = statusA.cooldownUntil > now;
    const inCooldownB = statusB.cooldownUntil > now;

    if (!inCooldownA && inCooldownB) return -1;
    if (inCooldownA && !inCooldownB) return 1;

    if (statusA.failures !== statusB.failures) {
      return statusA.failures - statusB.failures;
    }

    return statusA.lastUsed - statusB.lastUsed;
  });
}

/**
 * Records a successful query using a given key.
 */
export function recordKeySuccess(key: string) {
  const now = Date.now();
  const current = keyStatusMap.get(key) || { key, failures: 0, lastUsed: now, cooldownUntil: 0, totalSuccess: 0 };
  current.failures = 0;
  current.lastUsed = now;
  current.totalSuccess += 1;
  current.cooldownUntil = 0;
  current.lastError = undefined;
  keyStatusMap.set(key, current);
}

/**
 * Records a failure on a given key and applies appropriate cooldown.
 */
export function recordKeyFailure(key: string, reason: string, isRateLimit = false) {
  const now = Date.now();
  const current = keyStatusMap.get(key) || { key, failures: 0, lastUsed: now, cooldownUntil: 0, totalSuccess: 0 };
  current.failures += 1;
  current.lastUsed = now;
  current.lastError = reason;

  // Rate limit: 15-minute cooldown; other errors: 3-minute cooldown
  const cooldownDurationMs = isRateLimit ? 15 * 60 * 1000 : 3 * 60 * 1000;
  current.cooldownUntil = now + cooldownDurationMs;
  keyStatusMap.set(key, current);

  console.warn(
    `[NASA FIRMS Auto-Switch] Key ${maskKey(key)} marked ${isRateLimit ? 'RATE_LIMITED' : 'ERROR'}. Cooldown: ${Math.round(
      cooldownDurationMs / 60000
    )}m. Reason: ${reason}`
  );
}

/**
 * Returns current health telemetry across all keys in the pool.
 */
export function getKeyPoolTelemetry() {
  const allKeys = getAllFirmsKeys();
  const now = Date.now();
  const activeCount = allKeys.filter((k) => {
    const s = keyStatusMap.get(k);
    return !s || s.cooldownUntil <= now;
  }).length;

  return {
    totalKeys: allKeys.length,
    activeKeys: activeCount,
    rateLimitedKeys: allKeys.length - activeCount,
    pool: allKeys.map((k) => {
      const s = keyStatusMap.get(k);
      return {
        keyMasked: maskKey(k),
        status: !s || s.cooldownUntil <= now ? 'HEALTHY' : 'COOLDOWN',
        failures: s?.failures || 0,
        successCount: s?.totalSuccess || 0,
        lastError: s?.lastError,
      };
    }),
  };
}
