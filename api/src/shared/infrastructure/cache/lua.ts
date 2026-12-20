/**
 * Lua scripts of R§9, kept as TypeScript strings so the build needs no asset copy step.
 * Envelope text has a fixed field order with `data` last: {"e":E,"floor":F,"v":V,"raisedAt":R,"data":...}; a
 * floor-only envelope is {"e":E,"floor":F,"raisedAt":R}. The scripts edit the header and keep `data` byte for byte.
 */
const COMMON = `
local function parse(raw)
  if not raw then return nil end
  local e, f, v, r, d = string.match(raw, '^{"e":(%d+),"floor":(%d+),"v":(%d+),"raisedAt":(%d+),"data":(.*)}$')
  if e then return { e = tonumber(e), floor = tonumber(f), v = tonumber(v), raisedAt = r, data = d } end
  e, f, r = string.match(raw, '^{"e":(%d+),"floor":(%d+),"raisedAt":(%d+)}$')
  if e then return { e = tonumber(e), floor = tonumber(f), raisedAt = r } end
  return nil
end
local function build(e, floor, v, raisedAt, data)
  if v then
    return '{"e":' .. e .. ',"floor":' .. floor .. ',"v":' .. v .. ',"raisedAt":' .. raisedAt .. ',"data":' .. data .. '}'
  end
  return '{"e":' .. e .. ',"floor":' .. floor .. ',"raisedAt":' .. raisedAt .. '}'
end
`;

/** KEYS: key, epochKey. ARGV: floor N, now ms, TTL ms of a floor-only envelope. floor = max(floor, N), keeps data. */
export const RAISE_FLOOR = `${COMMON}
local cur = tonumber(redis.call('GET', KEYS[2]) or '0')
local env = parse(redis.call('GET', KEYS[1]))
local n = tonumber(ARGV[1])
if env and env.e == cur then
  local ttl = redis.call('PTTL', KEYS[1])
  if ttl <= 0 then ttl = tonumber(ARGV[3]) end
  local floor = env.floor
  if n > floor then floor = n end
  redis.call('SET', KEYS[1], build(cur, floor, env.v, ARGV[2], env.data), 'PX', ttl)
else
  redis.call('SET', KEYS[1], build(cur, n, nil, ARGV[2], nil), 'PX', tonumber(ARGV[3]))
end
return 1
`;

/**
 * KEYS: key, epochKey. ARGV: epoch captured before the DB read, v, data JSON, TTL ms.
 * Writes only when that epoch is current AND v >= floor AND (no data OR v > data.v). Returns 1 when written.
 */
export const REFILL = `${COMMON}
local cur = tonumber(redis.call('GET', KEYS[2]) or '0')
if cur ~= tonumber(ARGV[1]) then return 0 end
local env = parse(redis.call('GET', KEYS[1]))
local v = tonumber(ARGV[2])
local floor = 0
local raisedAt = '0'
if env and env.e == cur then
  floor = env.floor
  raisedAt = env.raisedAt
  if env.v and v <= env.v then return 0 end
end
if v < floor then return 0 end
redis.call('SET', KEYS[1], build(cur, floor, v, raisedAt, ARGV[3]), 'PX', tonumber(ARGV[4]))
return 1
`;

/** KEYS: lock key. ARGV: owner token. Deletes the lock only when this owner holds it. */
export const RELEASE_LOCK = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`;
