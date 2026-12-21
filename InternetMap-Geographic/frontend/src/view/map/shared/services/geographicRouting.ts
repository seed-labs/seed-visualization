import countryMapRaw from '../data/COUNTRY_MAP_DATA_original.json?raw'
import topoCorridorsRaw from '../data/TOPO_CORRIDORS_original.json?raw'

export type GeoPoint = {
  lat: number
  lon: number
}

export type GeographicRoute = {
  points: GeoPoint[]
  corridorKey?: string
  kind: 'direct' | 'land' | 'ocean-corridor' | 'great-circle'
}

type Position = [number, number]
type PolygonCoordinates = Position[][]
type MultiPolygonCoordinates = Position[][][]
type CountryFeature = {
  properties?: { name?: string }
  geometry?: {
    type?: 'Polygon' | 'MultiPolygon'
    coordinates?: PolygonCoordinates | MultiPolygonCoordinates
  }
}
type CountryFeatureCollection = { features?: CountryFeature[] }
type Corridor = {
  id: string
  a: string
  b: string
  ga: GeoPoint
  gb: GeoPoint
  sea: GeoPoint[]
}
type CoastField = { land: Uint8Array }
const COAST_WIDTH = 720
const COAST_HEIGHT = 360
const ROUTE_CACHE_LIMIT = 30_000
const ROUTE_CACHE_PRECISION = 100
const MAX_LAND_SNAP_RADIUS = 8
const LAND_SNAP_MIN_DISTANCE = 0.3
const LAND_SNAP_MAX_DISTANCE = 4.8
const ROUTE_SAMPLE_STEP = 3.5
const OCEAN_SAMPLE_STEP = 4.5

const countryData = JSON.parse(countryMapRaw) as CountryFeatureCollection
const corridors = JSON.parse(topoCorridorsRaw) as Corridor[]

let coastField: CoastField | undefined
let coastFieldPromise: Promise<boolean> | undefined
const routeCache = new Map<string, GeographicRoute>()
const nearestLandCache = new Map<number, GeoPoint | null>()

function normalizeLongitude(longitude: number) {
  return ((longitude + 540) % 360) - 180
}

function distanceDegrees(a: GeoPoint, b: GeoPoint) {
  const latitudeA = (a.lat * Math.PI) / 180
  const latitudeB = (b.lat * Math.PI) / 180
  const deltaLatitude = latitudeB - latitudeA
  const deltaLongitude = (normalizeLongitude(b.lon - a.lon) * Math.PI) / 180
  const haversine = Math.sin(deltaLatitude / 2) ** 2
    + Math.cos(latitudeA) * Math.cos(latitudeB) * Math.sin(deltaLongitude / 2) ** 2
  return 2 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, haversine)))) * 180 / Math.PI
}

function yieldToBrowser() {
  return new Promise<void>((resolve) => window.setTimeout(resolve, 0))
}

function getFeaturePolygons(feature: CountryFeature): PolygonCoordinates[] {
  const geometry = feature.geometry
  if (!geometry?.coordinates) return []
  if (geometry.type === 'Polygon') return [geometry.coordinates as PolygonCoordinates]
  if (geometry.type === 'MultiPolygon') return geometry.coordinates as MultiPolygonCoordinates
  return []
}

function drawCountryRing(context: CanvasRenderingContext2D, ring: Position[]) {
  let previousX: number | undefined
  ring.forEach(([longitude, latitude]) => {
    const x = ((longitude + 180) / 360) * COAST_WIDTH
    const y = ((90 - latitude) / 180) * COAST_HEIGHT
    if (previousX === undefined || Math.abs(previousX - x) > COAST_WIDTH / 2) {
      context.moveTo(x, y)
    } else {
      context.lineTo(x, y)
    }
    previousX = x
  })
  context.closePath()
}

async function buildCoastField(): Promise<boolean> {
  const canvas = document.createElement('canvas')
  canvas.width = COAST_WIDTH
  canvas.height = COAST_HEIGHT
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return false

  context.clearRect(0, 0, COAST_WIDTH, COAST_HEIGHT)
  context.fillStyle = '#fff'
  const features = countryData.features ?? []

  for (let featureIndex = 0; featureIndex < features.length; featureIndex += 1) {
    const feature = features[featureIndex]!
    for (const polygon of getFeaturePolygons(feature)) {
      context.beginPath()
      polygon.forEach((ring) => drawCountryRing(context, ring))
      context.fill('evenodd')
    }
    if (featureIndex > 0 && featureIndex % 12 === 0) await yieldToBrowser()
  }

  const pixels = context.getImageData(0, 0, COAST_WIDTH, COAST_HEIGHT).data
  const land = new Uint8Array(COAST_WIDTH * COAST_HEIGHT)
  for (let index = 0; index < land.length; index += 1) {
    land[index] = pixels[index * 4 + 3]! > 40 ? 1 : 0
  }
  coastField = { land }
  routeCache.clear()
  nearestLandCache.clear()
  return true
}

/** Build the coarse land mask asynchronously; routing falls back to great-circle paths until ready. */
export function initializeGeographicRouting(): Promise<boolean> {
  if (coastField) return Promise.resolve(true)
  if (coastFieldPromise) return coastFieldPromise

  coastFieldPromise = buildCoastField()
    .catch((error: unknown) => {
      console.warn('Geographic coast routing is unavailable; using corridor/great-circle paths.', error)
      return false
    })
    .finally(() => {
      coastFieldPromise = undefined
    })
  return coastFieldPromise
}

function getGridCell(point: GeoPoint) {
  const x = Math.min(
    COAST_WIDTH - 1,
    Math.max(0, Math.floor(((normalizeLongitude(point.lon) + 180) / 360) * COAST_WIDTH)),
  )
  const y = Math.min(
    COAST_HEIGHT - 1,
    Math.max(0, Math.floor(((90 - point.lat) / 180) * COAST_HEIGHT)),
  )
  return { x, y, index: y * COAST_WIDTH + x }
}

function findNearestLand(point: GeoPoint, maxRadius = MAX_LAND_SNAP_RADIUS): (GeoPoint & { distance: number }) | undefined {
  if (!coastField) return undefined
  const cell = getGridCell(point)
  let candidate: GeoPoint | null | undefined

  if (nearestLandCache.has(cell.index)) {
    candidate = nearestLandCache.get(cell.index)
  } else {
    let best: GeoPoint | undefined
    let bestDistance = Number.POSITIVE_INFINITY

    for (let radius = 0; radius <= maxRadius; radius += 1) {
      for (let deltaY = -radius; deltaY <= radius; deltaY += 1) {
        for (let deltaX = -radius; deltaX <= radius; deltaX += 1) {
          if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) !== radius) continue
          const y = cell.y + deltaY
          if (y < 0 || y >= COAST_HEIGHT) continue
          const x = (cell.x + deltaX + COAST_WIDTH) % COAST_WIDTH
          if (!coastField.land[y * COAST_WIDTH + x]) continue

          const nextCandidate = {
            lat: 90 - ((y + 0.5) / COAST_HEIGHT) * 180,
            lon: ((x + 0.5) / COAST_WIDTH) * 360 - 180,
          }
          const distance = distanceDegrees(point, nextCandidate)
          if (distance < bestDistance) {
            bestDistance = distance
            best = nextCandidate
          }
        }
      }
      if (best && bestDistance < Math.max(0.75, radius * 0.45)) break
    }

    candidate = best ?? null
    if (nearestLandCache.size > 80_000) nearestLandCache.clear()
    nearestLandCache.set(cell.index, candidate)
  }

  if (!candidate) return undefined
  return { ...candidate, distance: distanceDegrees(point, candidate) }
}

function slerpPath(a: GeoPoint, b: GeoPoint, maxStep = 5.5): GeoPoint[] {
  const radians = Math.PI / 180
  const toVector = (point: GeoPoint) => {
    const latitude = point.lat * radians
    const longitude = point.lon * radians
    const cosineLatitude = Math.cos(latitude)
    return [
      cosineLatitude * Math.cos(longitude),
      cosineLatitude * Math.sin(longitude),
      Math.sin(latitude),
    ] as const
  }

  const start = toVector(a)
  const end = toVector(b)
  const dot = Math.max(-1, Math.min(1, start[0] * end[0] + start[1] * end[1] + start[2] * end[2]))
  const angle = Math.acos(dot)
  const steps = Math.max(1, Math.min(40, Math.ceil((angle / radians) / maxStep)))
  const sine = Math.sin(angle)
  const points: GeoPoint[] = []

  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps
    const startScale = Math.abs(sine) > 1e-6 ? Math.sin((1 - t) * angle) / sine : 1 - t
    const endScale = Math.abs(sine) > 1e-6 ? Math.sin(t * angle) / sine : t
    const x = start[0] * startScale + end[0] * endScale
    const y = start[1] * startScale + end[1] * endScale
    const z = start[2] * startScale + end[2] * endScale
    points.push({
      lat: (Math.atan2(z, Math.hypot(x, y)) / radians),
      lon: normalizeLongitude(Math.atan2(y, x) / radians),
    })
  }
  return points
}

function landFollowPath(a: GeoPoint, b: GeoPoint, maxStep = ROUTE_SAMPLE_STEP): GeoPoint[] {
  const samples = slerpPath(a, b, maxStep)
  if (samples.length <= 2 || !coastField) return samples

  const output: GeoPoint[] = [{ lat: a.lat, lon: normalizeLongitude(a.lon) }]
  for (let index = 1; index < samples.length - 1; index += 1) {
    const sample = samples[index]!
    const nearest = findNearestLand(sample)
    const point = nearest
      && nearest.distance > LAND_SNAP_MIN_DISTANCE
      && nearest.distance < LAND_SNAP_MAX_DISTANCE
      ? { lat: nearest.lat, lon: nearest.lon }
      : sample
    if (distanceDegrees(output[output.length - 1]!, point) > 0.35) output.push(point)
  }
  output.push({ lat: b.lat, lon: normalizeLongitude(b.lon) })
  return output
}

function joinPaths(parts: GeoPoint[][]): GeoPoint[] {
  const output: GeoPoint[] = []
  parts.forEach((part) => {
    part.forEach((point) => {
      if (!output.length || distanceDegrees(output[output.length - 1]!, point) > 0.12) {
        output.push({ lat: point.lat, lon: normalizeLongitude(point.lon) })
      }
    })
  })
  return output
}

function getContinent(point: GeoPoint) {
  const latitude = point.lat
  const longitude = normalizeLongitude(point.lon)
  if (latitude < -60) return 'Antarctica'
  if (latitude > 5 && longitude >= -170 && longitude < -30) return 'North America'
  if (latitude <= 15 && latitude > -60 && longitude >= -90 && longitude < -30) return 'South America'
  if (longitude >= -20 && longitude <= 55 && latitude >= -38 && latitude < 35) return 'Africa'
  if (longitude >= -20 && longitude <= 45 && latitude >= 35 && latitude <= 72) return 'Europe'
  if (longitude >= 110 && latitude < -5) return 'Oceania'
  if (longitude >= 45 || longitude < -170 || (longitude > 35 && latitude > 0)) return 'Asia'
  if (longitude > 110 && latitude < 10) return 'Oceania'
  return 'Asia'
}

function findOceanCorridor(fromContinent: string, toContinent: string) {
  return corridors.find((corridor) => (
    (corridor.a === fromContinent && corridor.b === toContinent)
    || (corridor.a === toContinent && corridor.b === fromContinent)
  ))
}

function buildOceanRoute(a: GeoPoint, b: GeoPoint, corridor: Corridor, fromContinent: string): GeographicRoute {
  const forward = fromContinent === corridor.a
  const gateA = forward ? corridor.ga : corridor.gb
  const gateB = forward ? corridor.gb : corridor.ga
  const seaPoints = forward ? corridor.sea : [...corridor.sea].reverse()
  const startLand = landFollowPath(a, gateA)
  const endLand = landFollowPath(gateB, b)
  const oceanPath: GeoPoint[] = []
  const routePoints = [gateA, ...seaPoints, gateB]

  for (let index = 1; index < routePoints.length; index += 1) {
    const segment = slerpPath(routePoints[index - 1]!, routePoints[index]!, OCEAN_SAMPLE_STEP)
    oceanPath.push(...(index === 1 ? segment : segment.slice(1)))
  }

  const points = joinPaths([startLand, oceanPath, endLand])
  // Joining suppresses near-duplicate coordinates; restore the exact graph
  // endpoints so every visual route still terminates on its topology nodes.
  if (points.length === 0) points.push({ ...a }, { ...b })
  else {
    points[0] = { ...a }
    if (points.length === 1) points.push({ ...b })
    else points[points.length - 1] = { ...b }
  }
  return {
    points,
    corridorKey: `ocean:${corridor.id}`,
    kind: 'ocean-corridor',
  }
}

function makeCacheKey(a: GeoPoint, b: GeoPoint) {
  const pointKey = (point: GeoPoint) => (
    `${(point.lat * ROUTE_CACHE_PRECISION).toFixed(0)},${(normalizeLongitude(point.lon) * ROUTE_CACHE_PRECISION).toFixed(0)}`
  )
  const from = pointKey(a)
  const to = pointKey(b)
  const reverse = from > to
  return {
    key: `fast:${reverse ? to : from}>${reverse ? from : to}`,
    reverse,
  }
}

/** Return a great-circle path without applying coastline or corridor routing. */
export function getGreatCircleRoute(a: GeoPoint, b: GeoPoint): GeographicRoute {
  const points = distanceDegrees(a, b) < 0.05
    ? [{ ...a }, { ...b }]
    : slerpPath(a, b, 6)
  return { points, kind: 'great-circle' }
}

/** Return a cached TopoHub-inspired path. It changes line geometry only, never graph connectivity. */
export function getGeographicRoute(a: GeoPoint, b: GeoPoint): GeographicRoute {
  const directDistance = distanceDegrees(a, b)
  if (!Number.isFinite(directDistance) || directDistance < 0.05) {
    return { points: [{ ...a }, { ...b }], kind: 'direct' }
  }

  const cache = makeCacheKey(a, b)
  const cached = routeCache.get(cache.key)
  if (cached) {
    const points = (cache.reverse ? [...cached.points].reverse() : cached.points)
      .map((point) => ({ ...point }))
    if (points.length >= 2) {
      points[0] = { ...a }
      points[points.length - 1] = { ...b }
    }
    return { ...cached, points }
  }

  const fromContinent = getContinent(a)
  const toContinent = getContinent(b)
  let route: GeographicRoute | undefined

  if (fromContinent !== toContinent) {
    const corridor = findOceanCorridor(fromContinent, toContinent)
    if (corridor) route = buildOceanRoute(a, b, corridor, fromContinent)
  }

  if (!route) {
    const points = directDistance < 5
      ? slerpPath(a, b, 6)
      : landFollowPath(a, b)
    const groupKey = fromContinent === toContinent
      ? fromContinent
      : `${fromContinent}-${toContinent}`
    route = {
      points,
      corridorKey: directDistance >= 5 ? `land:${groupKey}` : undefined,
      kind: directDistance >= 5 ? 'land' : 'great-circle',
    }
  }

  const canonicalPoints = (cache.reverse ? [...route.points].reverse() : route.points)
    .map((point) => ({ lat: point.lat, lon: point.lon }))
  const canonicalRoute: GeographicRoute = {
    ...route,
    points: canonicalPoints,
  }
  if (routeCache.size >= ROUTE_CACHE_LIMIT) {
    const oldestKey = routeCache.keys().next().value
    if (oldestKey !== undefined) routeCache.delete(oldestKey)
  }
  routeCache.set(cache.key, canonicalRoute)
  return route
}

export function getGeographicDistanceDegrees(a: GeoPoint, b: GeoPoint) {
  return distanceDegrees(a, b)
}

export function isGeographicRoutingReady() {
  return Boolean(coastField)
}

export function resetGeographicRoutingCache() {
  routeCache.clear()
  nearestLandCache.clear()
}
