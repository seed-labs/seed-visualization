import {
  BillboardCollection,
  Cartesian2,
  Cartesian3,
  Color,
  HeightReference,
  ImageryLayer,
  Ion,
  LabelCollection,
  LabelStyle,
  MapMode2D,
  Math as CesiumMath,
  Material,
  NearFarScalar,
  PointPrimitiveCollection,
  PolylineCollection,
  SceneMode,
  SceneTransforms,
  ScreenSpaceEventType,
  UrlTemplateImageryProvider,
  VerticalOrigin,
  Viewer,
  WebMercatorTilingScheme,
} from 'cesium'
import type { GlobeGraph, GlobeNode, GlobeTopologyType } from './globeGraph'
import { canReuseGraphGeometry } from './graphRenderCache'
import { BatchedPolylines } from './batchedPolylines'
import { GroupedScenePrimitives } from './groupedScenePrimitives'
import {
  getGeographicDistanceDegrees,
  getGeographicRoute,
  getGreatCircleRoute,
  initializeGeographicRouting,
} from './geographicRouting'

Ion.defaultAccessToken = ''

const EARTH_TILE_URL = import.meta.env.VITE_SATELLITE_TILES_URL
const EARTH_TILE_CREDIT = 'satellitemap.space'
const EARTH_TILE_MINIMUM_LEVEL = 2
const EARTH_TILE_MAXIMUM_LEVEL = 7
const EARTH_TILE_SIZE = 512
const STAR_COLOR = Color.fromCssColorString('#ffcc33')
const STAR_OUTLINE_COLOR = Color.fromCssColorString('#ff4a2a')
const DOT_COLOR = Color.fromCssColorString('#2388d9')
const DOT_OUTLINE_COLOR = Color.fromCssColorString('#9bdcff')
const NODE_COLOR = Color.fromCssColorString('#7de8ff')
const NETWORK_COLOR = Color.fromCssColorString('#38d996')
const NETWORK_OUTLINE_COLOR = Color.fromCssColorString('#b6ffd9')
const HIGHLIGHT_COLOR = Color.fromCssColorString('#c08cff')
const HIGHLIGHT_OUTLINE_COLOR = Color.fromCssColorString('#f0ddff')
const SEARCH_HIGHLIGHT_COLOR = Color.fromCssColorString('#28f7ff')
const SEARCH_HIGHLIGHT_OUTLINE_COLOR = Color.fromCssColorString('#fff06a')
const LINE_COLOR = Color.fromCssColorString('#42aaff').withAlpha(0.64)
const HIGHLIGHT_LINE_COLOR = Color.fromCssColorString('#a56bff').withAlpha(0.86)
const SURFACE_CURVE_LINE_COLOR = Color.fromCssColorString('#ff4a2a').withAlpha(0.88)
const INTERNAL_ROUTER_LINE_COLOR = Color.fromCssColorString('#38d996').withAlpha(0.72)
const ROUTED_LOCAL_LINE_COLOR = Color.fromCssColorString('#287eaa')
const ROUTED_REMOTE_LINE_COLOR = Color.fromCssColorString('#4a9bc4')
const ROUTED_2D_LINE_COLOR = Color.fromCssColorString('#347fa5')
const STAR_IMAGE_SIZE = 128
const LINK_SPREAD_MULTIPLIER = 1.35
const SAME_PARENT_CURVE_HEIGHT = 230_000
const LINK_CURVE_SEGMENTS = 42
const LINK_CURVE_HEIGHT_MIN = 120_000
const LINK_CURVE_HEIGHT_MAX = 1_050_000
const MAX_AVOIDANCE_SEGMENTS = 220
const MAX_AVOIDANCE_POINTS = 260
const LARGE_GRAPH_AVOIDANCE_SEGMENTS = 48
const LARGE_GRAPH_AVOIDANCE_POINTS = 64
const AVOIDANCE_PARENT_DISTANCE = 52
const LABEL_LIMIT_THRESHOLD = 1200
const LARGE_GRAPH_LABEL_LIMIT = 900
const HUGE_GRAPH_LABEL_LIMIT = 650
const LABEL_LIMIT_THRESHOLD_2D = 500
const LARGE_GRAPH_LABEL_LIMIT_2D = 360
const HUGE_GRAPH_LABEL_LIMIT_2D = 220
const HOVER_PICK_THROTTLE_MS = 100
const LARGE_GRAPH_LAYOUT_THRESHOLD = 4000
const LARGE_GRAPH_RENDER_THRESHOLD = 2500
const BLOOM_GRAPH_THRESHOLD = 4000
const HOVER_PICK_MIN_MOVE_PX = 4
const MAX_PACKET_HOP_TRACKS = 1500
// Pull screen-space node markers slightly toward the camera. This keeps dense
// link geometry behind nodes while preserving normal globe/terrain occlusion.
const NODE_FOREGROUND_EYE_OFFSET = 35_000

type GeoPoint = {
  lat: number
  lon: number
}

type RenderSegment = {
  from: GeoPoint
  to: GeoPoint
}

type RoutedPoint = GeoPoint & { height: number }

type RoutedSegment = {
  fromKey: string
  toKey: string
  from: RoutedPoint
  to: RoutedPoint
}

type RoutedLineGroup = {
  visibilityGroup: string
  remote: boolean
  segments: RoutedSegment[]
  seen: Set<string>
}

function getRoutedPointKey(point: GeoPoint) {
  const longitude = ((point.lon + 540) % 360) - 180
  return `${point.lat.toFixed(3)},${longitude.toFixed(3)}`
}

function buildRoutedLineChains(segments: RoutedSegment[]) {
  const adjacency = new Map<string, number[]>()
  const points = new Map<string, RoutedPoint>()
  segments.forEach((segment, index) => {
    points.set(segment.fromKey, segment.from)
    points.set(segment.toKey, segment.to)
    const fromEdges = adjacency.get(segment.fromKey) ?? []
    fromEdges.push(index)
    adjacency.set(segment.fromKey, fromEdges)
    const toEdges = adjacency.get(segment.toKey) ?? []
    toEdges.push(index)
    adjacency.set(segment.toKey, toEdges)
  })

  const visited = new Uint8Array(segments.length)
  const chains: RoutedPoint[][] = []
  const walk = (startKey: string, firstEdge: number) => {
    const chain: RoutedPoint[] = []
    const firstPoint = points.get(startKey)
    if (!firstPoint) return
    chain.push(firstPoint)
    let key = startKey
    let edgeIndex: number | undefined = firstEdge
    let guard = 0

    while (edgeIndex !== undefined && !visited[edgeIndex] && guard++ <= segments.length) {
      visited[edgeIndex] = 1
      const segment: RoutedSegment = segments[edgeIndex]!
      const nextKey: string = segment.fromKey === key ? segment.toKey : segment.fromKey
      const nextPoint = points.get(nextKey)
      if (!nextPoint) break
      chain.push(nextPoint)
      const nextEdges: number[] = adjacency.get(nextKey) ?? []
      if (nextEdges.length !== 2) break
      const nextEdge: number | undefined = nextEdges.find((index: number) => !visited[index])
      if (nextEdge === undefined) break
      key = nextKey
      edgeIndex = nextEdge
    }

    if (chain.length > 1) chains.push(chain)
  }

  for (const [key, edgeIndices] of adjacency) {
    if (edgeIndices.length === 2) continue
    edgeIndices.forEach((edgeIndex) => {
      if (!visited[edgeIndex]) walk(key, edgeIndex)
    })
  }
  segments.forEach((segment, index) => {
    if (!visited[index]) walk(segment.fromKey, index)
  })
  return chains
}

type PacketHopTrack = {
  line: any
  point: any
  positions: Cartesian3[]
  startedAtMs: number
  durationMs: number
  scratch: Cartesian3
}

export type Map3DSceneApi = {
  viewer: Viewer
  renderGraph: (graph: GlobeGraph, options?: Map3DRenderOptions) => void
  flashNode: (nodeId: string, durationMs?: number) => void
  flashNodes: (nodeIds: string[], durationMs?: number) => void
  animatePacketHop: (fromNodeId: string, toNodeId: string, durationMs?: number) => void
  animatePacketPath: (nodeIds: string[], durationMs?: number, hopDelayMs?: number) => void
  animatePacketPaths: (paths: string[][], durationMs?: number, hopDelayMs?: number) => void
  clearPacketAnimations: () => void
  orientToGraph: (graph: GlobeGraph) => void
  orientToNode: (nodeId: string, height?: number) => void
  onNodeClick: (handler: (node: GlobeNode) => void) => void
  onNodeHover: (handler: (node: GlobeNode | undefined, position: { x: number; y: number }) => void) => void
  setHoverEnabled: (enabled: boolean) => void
  setTopologyVisibility: (visibleTypes?: Map3DRenderOptions['visibleTypes']) => void
  destroy: () => void
}

export type Map3DSceneMode = 'globe' | '2d'

export type Map3DSceneOptions = {
  mode?: Map3DSceneMode
}

export type Map3DRenderOptions = {
  nodeScale?: number
  showRouterLabels?: boolean
  showNodeLabels?: boolean
  expandedRouterParentIds?: string[]
  visibleTypes?: Partial<Record<'ix' | 'network' | 'router' | 'host', boolean>>
  clarityLines?: boolean
  geographicRouting?: boolean
}

function isTopologyNodeVisible(node: GlobeNode, options: Map3DRenderOptions) {
  return !node.topologyType || options.visibleTypes?.[node.topologyType] !== false
}

function getEdgeVisibilityGroup(from: GlobeNode, to: GlobeNode) {
  return [from.topologyType ?? 'other', to.topologyType ?? 'other'].sort().join(':')
}

const TOPOLOGY_TYPES: GlobeTopologyType[] = ['ix', 'network', 'router', 'host']

function createColorMaterial(color: Color) {
  return Material.fromType('Color', { color })
}

function getNodeColor(node: GlobeNode) {
  if (node.searchHighlighted) return SEARCH_HIGHLIGHT_COLOR
  if (node.highlighted) return HIGHLIGHT_COLOR
  if (node.color) return Color.fromCssColorString(node.color)
  if (node.kind === 'star') return STAR_COLOR
  if (node.kind === 'dot') return DOT_COLOR
  if (node.kind === 'diamond') return NETWORK_COLOR
  return NODE_COLOR
}

function getNodeFillColor(node: GlobeNode) {
  if (node.kind === 'dot' && (node.highlighted || node.searchHighlighted)) return Color.TRANSPARENT
  return getNodeColor(node)
}

function getNodeSize(node: GlobeNode) {
  if (node.kind === 'star') return node.highlighted || node.searchHighlighted ? 9 : 7
  if (node.searchHighlighted && node.kind === 'dot') return 2.4
  if (node.searchHighlighted && node.kind === 'diamond') return 8
  if (node.searchHighlighted && node.kind === 'hexagon') return 7.6
  if (node.kind === 'dot') return node.highlighted ? 2 : 2.3
  if (node.kind === 'diamond') return node.highlighted ? 7.4 : 5.8
  if (node.kind === 'hexagon') return node.highlighted ? 7 : 5.5
  if (node.highlighted) return 4
  return 3.8
}

function getNodeOutlineColor(node: GlobeNode) {
  if (node.searchHighlighted) return SEARCH_HIGHLIGHT_OUTLINE_COLOR
  if (node.highlighted) return HIGHLIGHT_OUTLINE_COLOR
  if (node.outlineColor) return Color.fromCssColorString(node.outlineColor)
  if (node.kind === 'star') return STAR_OUTLINE_COLOR
  if (node.kind === 'dot') return DOT_OUTLINE_COLOR
  if (node.kind === 'diamond') return NETWORK_OUTLINE_COLOR
  return Color.WHITE.withAlpha(0.38)
}

function getNodeOutlineWidth(node: GlobeNode, nodeScale: number) {
  const scale = Math.min(nodeScale, 2.5)
  if (node.searchHighlighted) return 2.8 * scale
  if (node.kind === 'star') return 1.4 * scale
  if (node.kind === 'dot') return (node.highlighted ? 1.6 : 1.1) * scale
  if (node.highlighted) return 2 * scale
  return 1.1 * scale
}

function getSearchHaloSize(node: GlobeNode, pointScale: number) {
  const baseSize = node.kind === 'star'
    ? 34
    : node.kind === 'diamond'
      ? 28
      : node.kind === 'hexagon'
        ? 27
        : node.kind === 'dot'
          ? 20
          : 24
  return baseSize * Math.max(0.9, Math.min(pointScale, 3.2))
}

function getSearchHaloOutlineWidth(pointScale: number) {
  return Math.max(3, Math.min(8, 3.2 * pointScale))
}

function getLabelFont(node: GlobeNode, nodeScale: number) {
  const baseSize = node.searchHighlighted ? 15 : node.highlighted ? 14 : node.kind === 'star' ? 15 : 12
  const fontSize = Math.round(baseSize * Math.min(nodeScale, 3))
  return `${node.searchHighlighted || node.highlighted || node.kind === 'star' ? '800' : '500'} ${fontSize}px sans-serif`
}

function getLabelOffset(node: GlobeNode, nodeScale: number) {
  const baseOffset = node.searchHighlighted ? -30 : node.highlighted ? -24 : node.kind === 'star' ? -24 : -16
  return new Cartesian2(0, baseOffset * Math.min(nodeScale, 3))
}

function getRenderHeight(node: GlobeNode, nodeScale: number) {
  const lift = Math.max(0, nodeScale - 1) * 45_000
  return node.height + lift
}

function getLineWidth(nodeScale: number) {
  return Math.max(0.9, Math.min(3.2, 0.92 * nodeScale))
}

function getEdgeMaterial(from: GlobeNode, to: GlobeNode) {
  if (from.searchHighlighted && to.searchHighlighted) return createColorMaterial(SEARCH_HIGHLIGHT_COLOR.withAlpha(0.95))
  return createColorMaterial(from.highlighted && to.highlighted ? HIGHLIGHT_LINE_COLOR : LINE_COLOR)
}

function getRenderEdgeMaterial(edge: { surfaceCurve?: boolean; keepLineColor?: boolean; internalRouterLink?: boolean }, from: GlobeNode, to: GlobeNode) {
  if (edge.internalRouterLink) return createColorMaterial(INTERNAL_ROUTER_LINE_COLOR)
  return edge.surfaceCurve && !edge.keepLineColor
    ? createColorMaterial(SURFACE_CURVE_LINE_COLOR)
    : getEdgeMaterial(from, to)
}

function getEdgeWidth(from: GlobeNode, to: GlobeNode, nodeScale: number) {
  const width = getLineWidth(nodeScale)
  if (from.searchHighlighted && to.searchHighlighted) return width * 1.85
  return from.highlighted && to.highlighted ? width * 1.35 : width
}

function normalizeLongitude(longitude: number) {
  return ((longitude + 540) % 360) - 180
}

function clampUnit(value: number) {
  return Math.max(-1, Math.min(1, value))
}

function toRadians(value: number) {
  return (value * Math.PI) / 180
}

function toDegrees(value: number) {
  return (value * 180) / Math.PI
}

function getUnitSpherePoint(point: GeoPoint) {
  const lat = toRadians(point.lat)
  const lon = toRadians(point.lon)
  const cosLat = Math.cos(lat)

  return {
    x: cosLat * Math.cos(lon),
    y: cosLat * Math.sin(lon),
    z: Math.sin(lat),
  }
}

function normalizeVector(vector: ReturnType<typeof getUnitSpherePoint>) {
  const length = Math.hypot(vector.x, vector.y, vector.z) || 1
  return {
    x: vector.x / length,
    y: vector.y / length,
    z: vector.z / length,
  }
}

function vectorToGeoPoint(vector: ReturnType<typeof getUnitSpherePoint>): GeoPoint {
  const normalized = normalizeVector(vector)
  return {
    lat: toDegrees(Math.asin(clampUnit(normalized.z))),
    lon: normalizeLongitude(toDegrees(Math.atan2(normalized.y, normalized.x))),
  }
}

function getSameParentCurvePositions(
  from: GlobeNode,
  to: GlobeNode,
  renderGeos: Map<string, GeoPoint>,
  nodeScale: number,
  segmentCount = LINK_CURVE_SEGMENTS,
) {
  const fromPoint = getRenderGeoPoint(from, renderGeos)
  const toPoint = getRenderGeoPoint(to, renderGeos)
  const midLat = (fromPoint.lat + toPoint.lat) / 2
  const midLon = normalizeLongitude(fromPoint.lon + getLongitudeDelta(fromPoint.lon, toPoint.lon) / 2)
  const dx = getLongitudeDelta(fromPoint.lon, toPoint.lon) * getLonScale(midLat)
  const dy = toPoint.lat - fromPoint.lat
  const length = Math.max(Math.hypot(dx, dy), 0.001)
  const offset = Math.max(0.34, Math.min(0.9, length * 0.32))
  const side = from.id < to.id ? 1 : -1
  const control = {
    lat: clampLatitude(midLat + (dx / length) * offset * side),
    lon: normalizeLongitude(midLon - (dy / length) * offset * side / getLonScale(midLat)),
  }
  const fromHeight = getRenderHeight(from, nodeScale)
  const toHeight = getRenderHeight(to, nodeScale)
  const controlHeight = SAME_PARENT_CURVE_HEIGHT + Math.max(fromHeight, toHeight)
  const positions: Cartesian3[] = []

  for (let index = 0; index <= segmentCount; index += 1) {
    const t = index / segmentCount
    const oneMinusT = 1 - t
    const lat = oneMinusT * oneMinusT * fromPoint.lat + 2 * oneMinusT * t * control.lat + t * t * toPoint.lat
    const fromToLon = fromPoint.lon + getLongitudeDelta(fromPoint.lon, toPoint.lon) * t
    const controlLon = fromPoint.lon + getLongitudeDelta(fromPoint.lon, control.lon)
    const lon = normalizeLongitude(
      oneMinusT * oneMinusT * fromPoint.lon
      + 2 * oneMinusT * t * controlLon
      + t * t * fromToLon,
    )
    const height = oneMinusT * oneMinusT * fromHeight + 2 * oneMinusT * t * controlHeight + t * t * toHeight

    positions.push(Cartesian3.fromDegrees(lon, clampLatitude(lat), height))
  }

  return positions
}

function getLongitudeDelta(from: number, to: number) {
  return normalizeLongitude(to - from)
}

function geoDistance(a: GeoPoint, b: GeoPoint) {
  const latScale = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180)
  const lonDelta = getLongitudeDelta(b.lon, a.lon) * Math.max(latScale, 0.18)
  return Math.hypot(lonDelta, a.lat - b.lat)
}

function getSmoothLinkCurvePositions(
  from: GlobeNode,
  to: GlobeNode,
  renderGeos: Map<string, GeoPoint>,
  nodeScale: number,
  segmentCount = LINK_CURVE_SEGMENTS,
) {
  const fromPoint = getRenderGeoPoint(from, renderGeos)
  const toPoint = getRenderGeoPoint(to, renderGeos)
  const start = getUnitSpherePoint(fromPoint)
  const end = getUnitSpherePoint(toPoint)
  const omega = Math.acos(clampUnit(start.x * end.x + start.y * end.y + start.z * end.z))
  const sinOmega = Math.sin(omega)
  const fromHeight = getRenderHeight(from, nodeScale)
  const toHeight = getRenderHeight(to, nodeScale)
  const distance = geoDistance(fromPoint, toPoint)
  const arcLift = Math.max(LINK_CURVE_HEIGHT_MIN, Math.min(LINK_CURVE_HEIGHT_MAX, distance * 18_000))

  if (omega < 0.0001 || Math.abs(sinOmega) < 0.0001) {
    return getSameParentCurvePositions(from, to, renderGeos, nodeScale, segmentCount)
  }

  const positions: Cartesian3[] = []
  for (let index = 0; index <= segmentCount; index += 1) {
    const t = index / segmentCount
    const startScale = Math.sin((1 - t) * omega) / sinOmega
    const endScale = Math.sin(t * omega) / sinOmega
    const point = vectorToGeoPoint({
      x: start.x * startScale + end.x * endScale,
      y: start.y * startScale + end.y * endScale,
      z: start.z * startScale + end.z * endScale,
    })
    const baseHeight = fromHeight + (toHeight - fromHeight) * t
    const height = baseHeight + Math.sin(Math.PI * t) * arcLift

    positions.push(Cartesian3.fromDegrees(point.lon, point.lat, height))
  }

  return positions
}

function clampLatitude(latitude: number) {
  return Math.max(-85, Math.min(85, latitude))
}

function getLonScale(latitude: number) {
  return Math.max(Math.cos((latitude * Math.PI) / 180), 0.18)
}

function pointForSegment(point: GeoPoint, originLon: number) {
  let lon = point.lon
  while (lon - originLon > 180) lon -= 360
  while (lon - originLon < -180) lon += 360
  return { x: lon, y: point.lat }
}

function orientation(
  a: ReturnType<typeof pointForSegment>,
  b: ReturnType<typeof pointForSegment>,
  c: ReturnType<typeof pointForSegment>,
) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

function segmentsIntersect(candidate: RenderSegment, placed: RenderSegment) {
  const originLon = candidate.from.lon
  const a = pointForSegment(candidate.from, originLon)
  const b = pointForSegment(candidate.to, originLon)
  const c = pointForSegment(placed.from, originLon)
  const d = pointForSegment(placed.to, originLon)

  const abC = orientation(a, b, c)
  const abD = orientation(a, b, d)
  const cdA = orientation(c, d, a)
  const cdB = orientation(c, d, b)
  return abC * abD < 0 && cdA * cdB < 0
}

function distanceToSegment(
  point: ReturnType<typeof pointForSegment>,
  segmentStart: ReturnType<typeof pointForSegment>,
  segmentEnd: ReturnType<typeof pointForSegment>,
) {
  const dx = segmentEnd.x - segmentStart.x
  const dy = segmentEnd.y - segmentStart.y
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared === 0) return Math.hypot(point.x - segmentStart.x, point.y - segmentStart.y)

  const t = Math.max(0, Math.min(1, ((point.x - segmentStart.x) * dx + (point.y - segmentStart.y) * dy) / lengthSquared))
  return Math.hypot(point.x - (segmentStart.x + t * dx), point.y - (segmentStart.y + t * dy))
}

function segmentDistance(candidate: RenderSegment, placed: RenderSegment) {
  const originLon = candidate.from.lon
  const a = pointForSegment(candidate.from, originLon)
  const b = pointForSegment(candidate.to, originLon)
  const c = pointForSegment(placed.from, originLon)
  const d = pointForSegment(placed.to, originLon)

  return Math.min(
    distanceToSegment(a, c, d),
    distanceToSegment(b, c, d),
    distanceToSegment(c, a, b),
    distanceToSegment(d, a, b),
  )
}

function pointDistance(a: GeoPoint, b: GeoPoint) {
  return Math.hypot(getLongitudeDelta(b.lon, a.lon), a.lat - b.lat)
}

function makeSpreadPoint(parent: GlobeNode, node: GlobeNode, angle: number, spreadScale: number): GeoPoint {
  const lonScale = getLonScale(parent.lat)
  const latDelta = node.lat - parent.lat
  const lonDelta = getLongitudeDelta(parent.lon, node.lon) * lonScale
  const baseDistance = Math.max(Math.hypot(lonDelta, latDelta), 0.18)
  const distance = baseDistance * spreadScale

  return {
    lat: clampLatitude(parent.lat + Math.sin(angle) * distance),
    lon: normalizeLongitude(parent.lon + (Math.cos(angle) * distance) / lonScale),
  }
}

function getBaseAngle(parent: GlobeNode, node: GlobeNode) {
  const lonDelta = getLongitudeDelta(parent.lon, node.lon) * getLonScale(parent.lat)
  return Math.atan2(node.lat - parent.lat, lonDelta)
}

function createCandidateAngles(parent: GlobeNode, node: GlobeNode, largeGraph = false) {
  const baseAngle = getBaseAngle(parent, node)
  const offsets = largeGraph
    ? [0, 0.44, -0.44, 1.0, -1.0]
    : [0, 0.22, -0.22, 0.44, -0.44, 0.7, -0.7, 1.0, -1.0, 1.35, -1.35, 1.75, -1.75, Math.PI]
  return offsets.map((offset) => baseAngle + offset)
}

function scoreRenderPoint(parentPoint: GeoPoint, point: GeoPoint, placedSegments: RenderSegment[], placedPoints: GeoPoint[], spreadScale: number) {
  const candidate = { from: parentPoint, to: point }
  let score = 0
  const nearLineThreshold = 0.16 * Math.max(1, spreadScale * 0.35)
  const nearPointThreshold = 0.2 * Math.max(1, spreadScale * 0.28)

  placedSegments.forEach((segment) => {
    if (segmentsIntersect(candidate, segment)) {
      score += 100_000
      return
    }

    const distance = segmentDistance(candidate, segment)
    if (distance < nearLineThreshold) {
      score += (nearLineThreshold - distance) * 600
    }
  })

  placedPoints.forEach((placedPoint) => {
    const distance = pointDistance(point, placedPoint)
    if (distance < nearPointThreshold) {
      score += (nearPointThreshold - distance) * 260
    }
  })

  return score
}

function getLocalSegments(parentPoint: GeoPoint, placedSegments: RenderSegment[]) {
  const localSegments = placedSegments.filter((segment) => geoDistance(parentPoint, segment.from) <= AVOIDANCE_PARENT_DISTANCE)
  return localSegments.length > MAX_AVOIDANCE_SEGMENTS
    ? localSegments.slice(localSegments.length - MAX_AVOIDANCE_SEGMENTS)
    : localSegments
}

function getLocalPoints(parentPoint: GeoPoint, placedPoints: GeoPoint[]) {
  const localPoints = placedPoints.filter((point) => geoDistance(parentPoint, point) <= AVOIDANCE_PARENT_DISTANCE)
  return localPoints.length > MAX_AVOIDANCE_POINTS
    ? localPoints.slice(localPoints.length - MAX_AVOIDANCE_POINTS)
    : localPoints
}

function chooseAvoidedPoint(
  candidates: GeoPoint[],
  parentPoint: GeoPoint,
  placedSegments: RenderSegment[],
  placedPoints: GeoPoint[],
  spreadScale: number,
  largeGraph = false,
): GeoPoint {
  // Large generated topologies are grouped by parent. Recently placed items
  // therefore contain the useful siblings and avoid an O(n²) global scan.
  const localSegments = largeGraph
    ? placedSegments.slice(-LARGE_GRAPH_AVOIDANCE_SEGMENTS)
    : getLocalSegments(parentPoint, placedSegments)
  const localPoints = largeGraph
    ? placedPoints.slice(-LARGE_GRAPH_AVOIDANCE_POINTS)
    : getLocalPoints(parentPoint, placedPoints)
  let bestPoint = candidates[0]!
  let bestScore = Number.POSITIVE_INFINITY

  candidates.forEach((candidate) => {
    const score = scoreRenderPoint(parentPoint, candidate, localSegments, localPoints, spreadScale)
    if (score < bestScore) {
      bestScore = score
      bestPoint = candidate
    }
  })

  return bestPoint
}

function getAvoidedRenderGeos(renderNodes: GlobeNode[], nodeById: Map<string, GlobeNode>, spreadScale: number) {
  const renderGeos = new Map<string, GeoPoint>()
  const placedSegments: RenderSegment[] = []
  const placedPoints: GeoPoint[] = []
  const largeGraph = renderNodes.length >= LARGE_GRAPH_LAYOUT_THRESHOLD

  renderNodes.forEach((node) => {
    if (!node.parentId) {
      const point = { lat: node.lat, lon: node.lon }
      renderGeos.set(node.id, point)
      placedPoints.push(point)
    }
  })

  renderNodes
    .filter((node) => node.parentId && node.hasExplicitGeo)
    .forEach((node) => {
      const point = { lat: node.lat, lon: node.lon }
      const parent = nodeById.get(node.parentId!)
      const parentPoint = parent
        ? renderGeos.get(parent.id) ?? { lat: parent.lat, lon: parent.lon }
        : undefined

      renderGeos.set(node.id, point)
      placedPoints.push(point)
      if (parentPoint) {
        placedSegments.push({ from: parentPoint, to: point })
      }
    })

  renderNodes
    .filter((node) => node.parentId && !node.hasExplicitGeo && nodeById.has(node.parentId))
    .forEach((node) => {
      const parent = nodeById.get(node.parentId!)
      if (!parent) return

      const parentPoint = renderGeos.get(parent.id) ?? { lat: parent.lat, lon: parent.lon }
      const candidates = createCandidateAngles(parent, node, largeGraph)
        .map((angle) => makeSpreadPoint(parent, node, angle, spreadScale))
      const point = chooseAvoidedPoint(candidates, parentPoint, placedSegments, placedPoints, spreadScale, largeGraph)

      renderGeos.set(node.id, point)
      placedSegments.push({ from: parentPoint, to: point })
      placedPoints.push(point)
    })

  return renderGeos
}

function getRenderPosition(node: GlobeNode, renderGeos: Map<string, GeoPoint>, nodeScale: number) {
  const point = renderGeos.get(node.id) ?? { lat: node.lat, lon: node.lon }
  return Cartesian3.fromDegrees(point.lon, point.lat, getRenderHeight(node, nodeScale))
}

function getNodeEyeOffset(nodeScale: number) {
  return new Cartesian3(0, 0, -NODE_FOREGROUND_EYE_OFFSET * Math.min(nodeScale, 3))
}

function getRenderGeoPoint(node: GlobeNode, renderGeos: Map<string, GeoPoint>) {
  return renderGeos.get(node.id) ?? { lat: node.lat, lon: node.lon }
}

function clampNodeScale(value = 2) {
  return Math.max(0.5, Math.min(4, value))
}

function getFrontNode(graph: GlobeGraph) {
  return graph.nodes.find((node) => node.hasExplicitGeo && node.kind === 'star')
    ?? graph.nodes.find((node) => node.hasExplicitGeo)
    ?? graph.nodes.find((node) => node.kind === 'star')
    ?? graph.nodes[0]
}

function createStarImage(fillColor: string, outlineColor: string) {
  const canvas = document.createElement('canvas')
  canvas.width = STAR_IMAGE_SIZE
  canvas.height = STAR_IMAGE_SIZE
  const context = canvas.getContext('2d')
  if (!context) return canvas.toDataURL('image/png')

  const center = STAR_IMAGE_SIZE / 2
  const outerRadius = STAR_IMAGE_SIZE * 0.42
  const innerRadius = STAR_IMAGE_SIZE * 0.18

  context.beginPath()
  for (let index = 0; index < 10; index += 1) {
    const radius = index % 2 === 0 ? outerRadius : innerRadius
    const angle = -Math.PI / 2 + (Math.PI * index) / 5
    const x = center + Math.cos(angle) * radius
    const y = center + Math.sin(angle) * radius
    if (index === 0) {
      context.moveTo(x, y)
    } else {
      context.lineTo(x, y)
    }
  }
  context.closePath()
  context.fillStyle = fillColor
  context.strokeStyle = outlineColor
  context.lineWidth = 8
  context.shadowColor = fillColor
  context.shadowBlur = 18
  context.fill()
  context.shadowBlur = 0
  context.stroke()

  return canvas.toDataURL('image/png')
}

function createPolygonImage(
  sides: number,
  fillColor: string,
  outlineColor: string,
  rotation = -Math.PI / 2,
) {
  const canvas = document.createElement('canvas')
  canvas.width = STAR_IMAGE_SIZE
  canvas.height = STAR_IMAGE_SIZE
  const context = canvas.getContext('2d')
  if (!context) return canvas.toDataURL('image/png')

  const center = STAR_IMAGE_SIZE / 2
  const radius = STAR_IMAGE_SIZE * 0.34

  context.beginPath()
  for (let index = 0; index < sides; index += 1) {
    const angle = rotation + (Math.PI * 2 * index) / sides
    const x = center + Math.cos(angle) * radius
    const y = center + Math.sin(angle) * radius
    if (index === 0) {
      context.moveTo(x, y)
    } else {
      context.lineTo(x, y)
    }
  }
  context.closePath()
  context.fillStyle = fillColor
  context.strokeStyle = outlineColor
  context.lineWidth = 8
  context.shadowColor = fillColor
  context.shadowBlur = 14
  context.fill()
  context.shadowBlur = 0
  context.stroke()

  return canvas.toDataURL('image/png')
}

function shouldRenderRouterNode(node: GlobeNode, expandedRouterParentIds: Set<string>) {
  if (node.kind !== 'dot') return true
  if (node.highlighted) return true
  return Boolean(node.isIxRouter && node.parentId && expandedRouterParentIds.has(node.parentId))
}

function shouldRenderLabel(node: GlobeNode, showRouterLabels: boolean, showNodeLabels: boolean) {
  if (!showNodeLabels) return false
  if (node.kind === 'dot') return showRouterLabels
  return true
}

function getLabelPriority(node: GlobeNode) {
  if (node.searchHighlighted) return 0
  if (node.highlighted) return 1
  if (node.kind === 'star') return 2
  if (node.kind === 'dot') return 3
  if (node.kind === 'diamond') return 4
  if (node.kind === 'hexagon') return 5
  return 6
}

function selectRenderableLabelIds(nodes: GlobeNode[], showRouterLabels: boolean, showNodeLabels: boolean, is2DMode = false) {
  const candidates = nodes.filter((node) => shouldRenderLabel(node, showRouterLabels, showNodeLabels))
  const threshold = is2DMode ? LABEL_LIMIT_THRESHOLD_2D : LABEL_LIMIT_THRESHOLD
  if (candidates.length <= threshold) {
    return new Set(candidates.map((node) => node.id))
  }

  const limit = is2DMode
    ? nodes.length >= 4000 ? HUGE_GRAPH_LABEL_LIMIT_2D : LARGE_GRAPH_LABEL_LIMIT_2D
    : nodes.length >= LARGE_GRAPH_RENDER_THRESHOLD ? HUGE_GRAPH_LABEL_LIMIT : LARGE_GRAPH_LABEL_LIMIT
  const selected = new Set<string>()
  const sorted = [...candidates].sort((left, right) => getLabelPriority(left) - getLabelPriority(right))

  for (const node of sorted) {
    if (node.searchHighlighted || node.highlighted) {
      selected.add(node.id)
      continue
    }
    if (selected.size >= limit) continue
    selected.add(node.id)
  }

  return selected
}

function countE2eMetric(name: 'graphUpdates' | 'visibilityUpdates' | 'topologyClears' | 'frames') {
  if (import.meta.env.MODE !== 'e2e') return
  const metrics = (window as any).__dockMetrics
  if (metrics && typeof metrics[name] === 'number') metrics[name] += 1
}

export function createMap3DScene(container: HTMLElement, options: Map3DSceneOptions = {}): Map3DSceneApi {
  const mode = options.mode ?? 'globe'
  const is2DMode = mode === '2d'
  const baseLayer = new ImageryLayer(
    new UrlTemplateImageryProvider({
      url: EARTH_TILE_URL,
      credit: EARTH_TILE_CREDIT,
      tilingScheme: new WebMercatorTilingScheme(),
      minimumLevel: EARTH_TILE_MINIMUM_LEVEL,
      maximumLevel: EARTH_TILE_MAXIMUM_LEVEL,
      tileWidth: EARTH_TILE_SIZE,
      tileHeight: EARTH_TILE_SIZE,
    }),
  )

  // Restore the brighter tile grading used by the previous globe and map view.
  baseLayer.brightness = 0.9
  baseLayer.contrast = 1.08
  baseLayer.saturation = 1.08
  baseLayer.gamma = 0.92
  baseLayer.alpha = 1

  const viewer = new Viewer(container, {
    animation: false,
    baseLayer,
    baseLayerPicker: false,
    fullscreenButton: false,
    geocoder: false,
    homeButton: false,
    infoBox: false,
    mapMode2D: is2DMode ? MapMode2D.ROTATE : MapMode2D.INFINITE_SCROLL,
    navigationHelpButton: false,
    sceneMode: is2DMode ? SceneMode.SCENE2D : SceneMode.SCENE3D,
    sceneModePicker: false,
    selectionIndicator: false,
    shouldAnimate: true,
    requestRenderMode: true,
    maximumRenderTimeChange: Number.POSITIVE_INFINITY,
    timeline: false,
  })

  const twoDNodeCanvas = is2DMode ? document.createElement('canvas') : undefined
  const twoDNodeContext = twoDNodeCanvas?.getContext('2d')
  if (twoDNodeCanvas) {
    twoDNodeCanvas.className = 'map-2d-topology-node-canvas'
    Object.assign(twoDNodeCanvas.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      zIndex: '2',
      pointerEvents: 'none',
    })
    container.appendChild(twoDNodeCanvas)
  }

  viewer.scene.globe.depthTestAgainstTerrain = false
  viewer.scene.globe.enableLighting = false
  viewer.scene.globe.baseColor = Color.fromCssColorString('#0a2140')
  viewer.scene.backgroundColor = Color.fromCssColorString('#020815')
  viewer.scene.globe.maximumScreenSpaceError = 1
  viewer.scene.globe.tileCacheSize = 500
  viewer.scene.globe.showGroundAtmosphere = !is2DMode
  if (!is2DMode) {
    viewer.scene.globe.atmosphereHueShift = 0
    viewer.scene.globe.atmosphereSaturationShift = -0.15
    viewer.scene.globe.atmosphereBrightnessShift = -0.34
  }
  if (viewer.scene.skyAtmosphere) {
    viewer.scene.skyAtmosphere.show = !is2DMode
    viewer.scene.skyAtmosphere.hueShift = 0
    viewer.scene.skyAtmosphere.saturationShift = -0.35
    viewer.scene.skyAtmosphere.brightnessShift = -0.42
  }
  viewer.scene.fog.enabled = false
  viewer.scene.postProcessStages.bloom.enabled = false
  viewer.scene.postProcessStages.bloom.uniforms.glowOnly = false
  viewer.scene.postProcessStages.bloom.uniforms.contrast = 120
  viewer.scene.postProcessStages.bloom.uniforms.brightness = -0.25
  viewer.scene.postProcessStages.bloom.uniforms.delta = 1.1
  viewer.scene.postProcessStages.bloom.uniforms.sigma = 2.2
  viewer.scene.postProcessStages.bloom.uniforms.stepSize = 1

  // Match the HTML renderer's antialiasing without the previous 4x MSAA cost.
  viewer.resolutionScale = 1
  viewer.scene.msaaSamples = 2

  const lines = viewer.scene.primitives.add(new BatchedPolylines())
  const highlightLines = viewer.scene.primitives.add(new BatchedPolylines())
  const packetHopLines = viewer.scene.primitives.add(new PolylineCollection())
  const packetHopPoints = viewer.scene.primitives.add(new PointPrimitiveCollection())
  const points = viewer.scene.primitives.add(new GroupedScenePrimitives(() => new PointPrimitiveCollection()))
  const searchHighlightPoints = viewer.scene.primitives.add(new GroupedScenePrimitives(() => new PointPrimitiveCollection()))
  const flashPoints = viewer.scene.primitives.add(new PointPrimitiveCollection())
  const billboards = viewer.scene.primitives.add(new GroupedScenePrimitives(() => new BillboardCollection()))
  const labels = viewer.scene.primitives.add(new GroupedScenePrimitives(() => new LabelCollection()))
  const starImage = createStarImage('#ffcc33', '#ff4a2a')
  const highlightedStarImage = createStarImage('#ff5a3d', '#ffe066')
  const hoveredStarImage = createStarImage('#ffe066', '#ff1f1f')
  const hostImage = createPolygonImage(6, '#7de8ff', '#ffffff')
  const highlightedHostImage = createPolygonImage(6, '#c08cff', '#f0ddff')
  const networkImage = createPolygonImage(4, '#38d996', '#b6ffd9', Math.PI / 4)
  const highlightedNetworkImage = createPolygonImage(4, '#c08cff', '#f0ddff', Math.PI / 4)
  const starBillboards = new Map<string, any>()
  const starNodes = new Map<string, GlobeNode>()
  const renderedNodePositions = new Map<string, Cartesian3>()
  const renderedNodes = new Map<string, GlobeNode>()
  let lastRenderGeos = new Map<string, GeoPoint>()
  let lastPointScale = 2
  const packetHopTracks: PacketHopTrack[] = []
  const flashPointByNodeId = new Map<string, any>()
  const flashTimerIds = new Map<string, number>()
  let previousGraph: GlobeGraph | undefined
  let previousOptions = ''
  let latestGraph: GlobeGraph | undefined
  let latestRenderOptions: Map3DRenderOptions = {}
  let currentVisibleTypes: Map3DRenderOptions['visibleTypes'] = {}
  let sceneDestroyed = false
  const nodePrimitives = new Map<string, { primitive: any; billboard: boolean }>()
  const edgePrimitives: any[] = []
  const edgeRoutePositions: Cartesian3[][] = []
  const twoDNodeEntries: Array<{ node: GlobeNode; position: Cartesian3; showLabel: boolean }> = []
  const projectedTwoDNodes: Array<{ node: GlobeNode; x: number; y: number; radius: number }> = []
  let hoveredStarId: string | undefined
  let cameraInteracting = false
  let cameraInteractionStartedAtMs = 0
  let hoverPickTimerId: number | undefined
  let pendingHoverPosition: Cartesian2 | undefined
  let lastHoverPickAtMs = 0
  let lastHoverPickPosition: Cartesian2 | undefined
  let hoverEnabled = true
  let nodeClickHandler: ((node: GlobeNode) => void) | undefined
  let nodeHoverHandler: ((node: GlobeNode | undefined, position: { x: number; y: number }) => void) | undefined

  function draw2DNodes() {
    if (!is2DMode || !twoDNodeCanvas || !twoDNodeContext || sceneDestroyed || viewer.isDestroyed()) return
    const width = container.clientWidth
    const height = container.clientHeight
    if (width <= 0 || height <= 0) return
    const pixelRatio = Math.max(1, window.devicePixelRatio || 1)
    const backingWidth = Math.round(width * pixelRatio)
    const backingHeight = Math.round(height * pixelRatio)
    if (twoDNodeCanvas.width !== backingWidth || twoDNodeCanvas.height !== backingHeight) {
      twoDNodeCanvas.width = backingWidth
      twoDNodeCanvas.height = backingHeight
    }

    const context = twoDNodeContext
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
    context.clearRect(0, 0, width, height)
    projectedTwoDNodes.length = 0

    for (const entry of twoDNodeEntries) {
      const { node } = entry
      if (!isTopologyNodeVisible(node, { visibleTypes: currentVisibleTypes })) continue
      const screen = SceneTransforms.worldToWindowCoordinates(viewer.scene, entry.position)
      if (!screen || !Number.isFinite(screen.x) || !Number.isFinite(screen.y)) continue
      const hovered = node.id === hoveredStarId
      const size = getNodeSize(node) * lastPointScale * (hovered ? 1.42 : 1)
      const radius = Math.max(size / 2, 2)
      if (screen.x < -radius - 4 || screen.x > width + radius + 4 || screen.y < -radius - 4 || screen.y > height + radius + 4) continue

      if (node.searchHighlighted) {
        context.beginPath()
        context.arc(screen.x, screen.y, radius + 5, 0, Math.PI * 2)
        context.fillStyle = 'rgba(40, 247, 255, 0.2)'
        context.fill()
        context.strokeStyle = '#fff06a'
        context.lineWidth = 1.5
        context.stroke()
      }

      context.beginPath()
      if (node.kind === 'star') {
        for (let index = 0; index < 10; index += 1) {
          const angle = -Math.PI / 2 + (index * Math.PI) / 5
          const pointRadius = index % 2 === 0 ? radius : radius * 0.46
          const x = screen.x + Math.cos(angle) * pointRadius
          const y = screen.y + Math.sin(angle) * pointRadius
          if (index === 0) context.moveTo(x, y)
          else context.lineTo(x, y)
        }
        context.closePath()
      } else if (node.kind === 'diamond' || node.kind === 'hexagon') {
        const sides = node.kind === 'diamond' ? 4 : 6
        const rotation = node.kind === 'diamond' ? Math.PI / 4 : -Math.PI / 2
        for (let index = 0; index < sides; index += 1) {
          const angle = rotation + (index * Math.PI * 2) / sides
          const x = screen.x + Math.cos(angle) * radius
          const y = screen.y + Math.sin(angle) * radius
          if (index === 0) context.moveTo(x, y)
          else context.lineTo(x, y)
        }
        context.closePath()
      } else {
        context.arc(screen.x, screen.y, radius, 0, Math.PI * 2)
      }
      context.fillStyle = getNodeFillColor(node).toCssColorString()
      context.fill()
      context.strokeStyle = getNodeOutlineColor(node).toCssColorString()
      context.lineWidth = Math.max(0.8, getNodeOutlineWidth(node, lastPointScale) * 0.65)
      context.stroke()

      if (entry.showLabel) {
        const offset = getLabelOffset(node, lastPointScale)
        context.font = getLabelFont(node, lastPointScale)
        context.textBaseline = 'bottom'
        context.lineJoin = 'round'
        context.lineWidth = 2.5
        context.strokeStyle = '#000000'
        context.strokeText(node.label, screen.x + offset.x + 4, screen.y + offset.y)
        context.fillStyle = getNodeColor(node).toCssColorString()
        context.fillText(node.label, screen.x + offset.x + 4, screen.y + offset.y)
      }

      projectedTwoDNodes.push({ node, x: screen.x, y: screen.y, radius: Math.max(9, radius + 3) })
    }
  }

  const removeTwoDPostRenderListener = is2DMode
    ? viewer.scene.postRender.addEventListener(draw2DNodes)
    : undefined

  function beginInteractionMode() {
    if (sceneDestroyed || viewer.isDestroyed() || cameraInteracting) return
    cameraInteracting = true
    cameraInteractionStartedAtMs = performance.now()
    viewer.scene.postProcessStages.bloom.enabled = false

    setHoveredStar(undefined)
    nodeHoverHandler?.(undefined, { x: 0, y: 0 })
    viewer.scene.requestRender()
  }

  function endInteractionMode() {
    if (sceneDestroyed || viewer.isDestroyed() || !cameraInteracting) return
    const pausedMs = Math.max(0, performance.now() - cameraInteractionStartedAtMs)
    cameraInteracting = false
    cameraInteractionStartedAtMs = 0
    lastHoverPickPosition = undefined
    const graph = latestGraph
    viewer.scene.postProcessStages.bloom.enabled = Boolean(
      !is2DMode && graph && graph.nodes.length + graph.edges.length < BLOOM_GRAPH_THRESHOLD,
    )
    packetHopTracks.forEach((track) => {
      track.startedAtMs += pausedMs
    })
    viewer.scene.requestRender()
  }

  viewer.camera.moveStart.addEventListener(beginInteractionMode)
  viewer.camera.moveEnd.addEventListener(endInteractionMode)

  if (is2DMode) {
    viewer.camera.setView({
      destination: Cartesian3.fromDegrees(0, 0, 38_000_000),
    })
  } else {
    viewer.camera.setView({
      destination: Cartesian3.fromDegrees(106, 24, 18_000_000),
      orientation: {
        heading: CesiumMath.toRadians(0),
        pitch: CesiumMath.toRadians(-90),
        roll: 0,
      },
    })
  }

  function upsertNode(id: string, billboard: boolean, attributes: Record<string, unknown>, visible: boolean) {
    const existing = nodePrimitives.get(id)
    if (existing) {
      Object.assign(existing.primitive, attributes)
      return existing.primitive
    }
    const node = attributes.id as GlobeNode
    const group = node.topologyType ?? 'other'
    return billboard ? billboards.add(attributes, group, visible) : points.add(attributes, group, visible)
  }

  function setTopologyVisibility(visibleTypes: Map3DRenderOptions['visibleTypes'] = currentVisibleTypes) {
    if (sceneDestroyed || viewer.isDestroyed()) return
    const visibility = visibleTypes ?? {}
    currentVisibleTypes = visibility
    countE2eMetric('visibilityUpdates')
    for (const left of TOPOLOGY_TYPES) {
      const visible = visibility[left] !== false
      points.setGroupShow(left, visible)
      billboards.setGroupShow(left, visible)
      labels.setGroupShow(left, visible)
      searchHighlightPoints.setGroupShow(left, visible)
      for (const right of TOPOLOGY_TYPES) {
        const group = [left, right].sort().join(':')
        lines.setGroupShow(group, visible && visibility[right] !== false)
        highlightLines.setGroupShow(group, visible && visibility[right] !== false)
      }
    }
    viewer.scene.requestRender()
  }

  function renderGraph(graph: GlobeGraph, options: Map3DRenderOptions = {}) {
    if (sceneDestroyed || viewer.isDestroyed()) return
    latestGraph = graph
    latestRenderOptions = options
    countE2eMetric('graphUpdates')
    // Visibility is a presentation-only option and must not invalidate cached
    // positions, curves, or GPU geometry.
    const { visibleTypes: _visibleTypes, ...geometryOptions } = options
    const optionsKey = JSON.stringify(geometryOptions)
    viewer.scene.postProcessStages.bloom.enabled = Boolean(
      !is2DMode && !cameraInteracting && graph.nodes.length + graph.edges.length < BLOOM_GRAPH_THRESHOLD,
    )
    const expandedRouterParentIds = new Set(options.expandedRouterParentIds ?? [])
    const reuse = previousGraph !== undefined && previousOptions === optionsKey && canReuseGraphGeometry(previousGraph, graph)
      && graph.nodes.every((node, index) => shouldRenderRouterNode(node, expandedRouterParentIds)
        === shouldRenderRouterNode(previousGraph!.nodes[index]!, expandedRouterParentIds))
    const changedIds = new Set(graph.nodes.filter((node, index) => {
      const previous = previousGraph?.nodes[index]
      return !reuse || node.highlighted !== previous?.highlighted || node.searchHighlighted !== previous?.searchHighlighted
    }).map(node => node.id))
    if (!reuse) {
      points.removeAll()
      searchHighlightPoints.removeAll()
      flashPoints.removeAll()
      billboards.removeAll()
      labels.removeAll()
      countE2eMetric('topologyClears')
      lines.removeAll()
      highlightLines.removeAll()
      edgePrimitives.length = 0
      edgeRoutePositions.length = 0
      starBillboards.clear()
      starNodes.clear()
      renderedNodePositions.clear()
      renderedNodes.clear()
      lastRenderGeos = new Map<string, GeoPoint>()
      packetHopTracks.splice(0, packetHopTracks.length)
      packetHopLines.removeAll()
      packetHopPoints.removeAll()
      clearFlashNodes()
      hoveredStarId = undefined

      nodePrimitives.clear()
    } else {
      // Selection/highlight overlays are cheap to rebuild; the routed base
      // geometry remains cached and is not recreated for a simple selection.
      searchHighlightPoints.removeAll()
      labels.removeAll()
      if (changedIds.size > 0) highlightLines.removeAll()
    }
    const nodeScale = options.nodeScale ?? 2
    const showRouterLabels = options.showRouterLabels ?? true
    const showNodeLabels = options.showNodeLabels ?? true
    const pointScale = clampNodeScale(nodeScale)
    const clarityLines = options.clarityLines ?? true
    const geographicRouting = options.geographicRouting ?? true
    const nodeEyeOffset = getNodeEyeOffset(pointScale)
    const spreadScale = pointScale * LINK_SPREAD_MULTIPLIER
    const renderNodes = graph.nodes.filter((node) => shouldRenderRouterNode(node, expandedRouterParentIds))
    const visibleRenderNodes = renderNodes.filter(node => isTopologyNodeVisible(node, options))
    const renderLabelIds = selectRenderableLabelIds(visibleRenderNodes, showRouterLabels, showNodeLabels, is2DMode)
    const nodeById = new Map(renderNodes.map((node) => [node.id, node]))
    const renderGeos = reuse ? lastRenderGeos : getAvoidedRenderGeos(renderNodes, nodeById, spreadScale)
    lastRenderGeos = renderGeos
    lastPointScale = pointScale

    // A group-level toggle skips whole primitive collections without marking
    // every polyline's vertex data dirty.
    setTopologyVisibility(options.visibleTypes ?? currentVisibleTypes)

    if (!reuse) {
      if (clarityLines) {
        const routeGroups = new Map<string, RoutedLineGroup>()
        const edgeCount = graph.edges.length
        const opacityFactor = Math.max(
          edgeCount > 30_000 ? 0.35 : 0.5,
          Math.min(1, Math.sqrt(3_200 / Math.max(1, edgeCount))),
        )

        graph.edges.forEach((edge, edgeIndex) => {
          const from = nodeById.get(edge.from)
          const to = nodeById.get(edge.to)
          if (!from || !to) return

          const fromGeo = getRenderGeoPoint(from, renderGeos)
          const toGeo = getRenderGeoPoint(to, renderGeos)
          const distance = getGeographicDistanceDegrees(fromGeo, toGeo)
          const route = geographicRouting
            ? getGeographicRoute(fromGeo, toGeo)
            : getGreatCircleRoute(fromGeo, toGeo)
          const remote = distance > 30
          // 2D uses the exact map surface. 3D lifts the line slightly above the
          // ellipsoid, matching the subtle surface-trace look of the reference HTML.
          const height = is2DMode ? 0 : remote ? 23_000 : 16_500
          const positions = route.points.map(point => Cartesian3.fromDegrees(
            point.lon,
            clampLatitude(point.lat),
            height,
          ))
          edgeRoutePositions[edgeIndex] = positions

          if (positions.length < 2) return
          const visibilityGroup = getEdgeVisibilityGroup(from, to)
          // Merge adjacent segments across route keys within the same visibility
          // class. This reduces polyline count and deduplicates shared paths.
          const groupKey = `${visibilityGroup}|${remote ? 'remote' : 'local'}`
          let group = routeGroups.get(groupKey)
          if (!group) {
            group = { visibilityGroup, remote, segments: [], seen: new Set<string>() }
            routeGroups.set(groupKey, group)
          }

          for (let index = 1; index < route.points.length; index += 1) {
            const fromPoint = route.points[index - 1]!
            const toPoint = route.points[index]!
            const fromKey = getRoutedPointKey(fromPoint)
            const toKey = getRoutedPointKey(toPoint)
            if (fromKey === toKey) continue
            const segmentKey = fromKey < toKey ? `${fromKey}>${toKey}` : `${toKey}>${fromKey}`
            if (group.seen.has(segmentKey)) continue
            group.seen.add(segmentKey)
            group.segments.push({
              fromKey,
              toKey,
              from: { ...fromPoint, height },
              to: { ...toPoint, height },
            })
          }
        })

        const width = is2DMode ? 0.9 : edgeCount > 30_000 ? 0.8 : 1.0
        for (const group of routeGroups.values()) {
          if (!group.segments.length) continue
          const chains = buildRoutedLineChains(group.segments)
          const baseColor = is2DMode
            ? ROUTED_2D_LINE_COLOR
            : group.remote ? ROUTED_REMOTE_LINE_COLOR : ROUTED_LOCAL_LINE_COLOR
          // Cesium blends overlapping polylines separately. Keep 2D alpha lower
          // than 3D, but high enough to remain legible over neutral source tiles.
          const alpha = is2DMode
            ? 0.12 * opacityFactor
            : (group.remote ? 0.27 : 0.24) * opacityFactor
          const visible = group.visibilityGroup.split(':').every(type => {
            return type === 'other' || currentVisibleTypes?.[type as GlobeTopologyType] !== false
          })

          chains.forEach((chain) => {
            lines.add({
              positions: chain.map(point => Cartesian3.fromDegrees(point.lon, point.lat, point.height)),
              width,
              // Each Cesium Polyline owns its Material; do not share one instance.
              material: createColorMaterial(baseColor.withAlpha(alpha)),
            }, group.visibilityGroup, visible)
          })
        }
      } else {
        // Keep the original raised curves available as an explicit fallback.
        graph.edges.forEach((edge, edgeIndex) => {
          const from = nodeById.get(edge.from)
          const to = nodeById.get(edge.to)
          if (!from || !to) return
          const sameParentRouterEdge = !edge.internalRouterLink
            && from.kind === 'dot'
            && to.kind === 'dot'
            && from.parentId
            && from.parentId === to.parentId
          const positions = sameParentRouterEdge
            ? getSameParentCurvePositions(from, to, renderGeos, pointScale)
            : getSmoothLinkCurvePositions(from, to, renderGeos, pointScale)
          edgeRoutePositions[edgeIndex] = positions
          const visible = isTopologyNodeVisible(from, { visibleTypes: currentVisibleTypes })
            && isTopologyNodeVisible(to, { visibleTypes: currentVisibleTypes })
          edgePrimitives[edgeIndex] = lines.add({
            positions,
            width: getEdgeWidth(from, to, pointScale),
            material: getRenderEdgeMaterial(edge, from, to),
          }, getEdgeVisibilityGroup(from, to), visible)
        })
      }
    } else if (!clarityLines) {
      graph.edges.forEach((edge, edgeIndex) => {
        const from = nodeById.get(edge.from)
        const to = nodeById.get(edge.to)
        if (!from || !to || (!changedIds.has(from.id) && !changedIds.has(to.id))) return
        const line = edgePrimitives[edgeIndex]
        if (!line) return
        line.width = getEdgeWidth(from, to, pointScale)
        line.material = getRenderEdgeMaterial(edge, from, to)
      })
    }

    // Keep selection/search highlighting as a sparse overlay so shared route
    // segments can be deduplicated without losing the existing highlight UX.
    if (clarityLines && (!reuse || changedIds.size > 0)) {
      graph.edges.forEach((edge, edgeIndex) => {
        const from = nodeById.get(edge.from)
        const to = nodeById.get(edge.to)
        const positions = edgeRoutePositions[edgeIndex]
        if (!from || !to || !positions || positions.length < 2) return
        const highlightedTogether = from.highlighted && to.highlighted
        const searchHighlightedTogether = from.searchHighlighted && to.searchHighlighted
        if (!highlightedTogether && !searchHighlightedTogether) return
        const visible = isTopologyNodeVisible(from, { visibleTypes: currentVisibleTypes })
          && isTopologyNodeVisible(to, { visibleTypes: currentVisibleTypes })
        highlightLines.add({
          positions,
          width: Math.max(1.8, getEdgeWidth(from, to, pointScale) * 1.5),
          material: getRenderEdgeMaterial(edge, from, to),
        }, getEdgeVisibilityGroup(from, to), visible)
      })
    }

    twoDNodeEntries.length = 0
    renderNodes.forEach((node) => {
      const position = getRenderPosition(node, renderGeos, pointScale)
      renderedNodes.set(node.id, node)
      renderedNodePositions.set(node.id, position)
      if (node.sourceId) {
        renderedNodes.set(node.sourceId, node)
        renderedNodePositions.set(node.sourceId, position)
      }

      const nodeVisible = isTopologyNodeVisible(node, options)
      if (!is2DMode && node.searchHighlighted && nodeVisible) {
        searchHighlightPoints.add({
          id: node,
          position,
          pixelSize: getSearchHaloSize(node, pointScale),
          color: SEARCH_HIGHLIGHT_COLOR.withAlpha(0.18),
          outlineColor: SEARCH_HIGHLIGHT_OUTLINE_COLOR.withAlpha(0.96),
          outlineWidth: getSearchHaloOutlineWidth(pointScale),
          scaleByDistance: new NearFarScalar(1_500_000, 1.25, 18_000_000, 0.62),
          eyeOffset: nodeEyeOffset,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        }, node.topologyType ?? 'other', nodeVisible)
      }
      if (is2DMode) {
        twoDNodeEntries.push({ node, position, showLabel: renderLabelIds.has(node.id) })
      } else if (changedIds.has(node.id)) {
        if (node.kind === 'star') {
          const billboard = upsertNode(node.id, true, {
            id: node,
            image: node.highlighted ? highlightedStarImage : starImage,
            position,
            width: getNodeSize(node) * pointScale,
            height: getNodeSize(node) * pointScale,
            verticalOrigin: VerticalOrigin.CENTER,
            eyeOffset: nodeEyeOffset,
            scaleByDistance: new NearFarScalar(1_500_000, node.highlighted ? 1.35 : 1.18, 18_000_000, node.highlighted ? 0.72 : 0.58),
          }, nodeVisible)
          nodePrimitives.set(node.id, { primitive: billboard, billboard: true })
          starBillboards.set(node.id, billboard)
          starNodes.set(node.id, node)
        } else if (node.kind === 'hexagon' || node.kind === 'diamond') {
          const primitive = upsertNode(node.id, true, {
            id: node,
            image: node.kind === 'diamond'
              ? node.highlighted ? highlightedNetworkImage : networkImage
              : node.highlighted ? highlightedHostImage : hostImage,
            position,
            width: getNodeSize(node) * pointScale,
            height: getNodeSize(node) * pointScale,
            verticalOrigin: VerticalOrigin.CENTER,
            eyeOffset: nodeEyeOffset,
            scaleByDistance: new NearFarScalar(1_500_000, node.highlighted ? 1.4 : 1.16, 18_000_000, node.highlighted ? 0.72 : 0.52),
          }, nodeVisible)
          nodePrimitives.set(node.id, { primitive, billboard: true })
        } else {
          const primitive = upsertNode(node.id, false, {
            id: node,
            position,
            pixelSize: getNodeSize(node) * pointScale,
            color: getNodeFillColor(node),
            outlineColor: getNodeOutlineColor(node),
            outlineWidth: getNodeOutlineWidth(node, pointScale),
            eyeOffset: nodeEyeOffset,
            scaleByDistance: new NearFarScalar(1_500_000, node.highlighted ? 1.5 : 1.25, 18_000_000, node.highlighted ? 0.72 : 0.58),
          }, nodeVisible)
          nodePrimitives.set(node.id, { primitive, billboard: false })
        }
      }

      if (!is2DMode && renderLabelIds.has(node.id)) {
        labels.add({
          position,
          text: node.label,
          font: getLabelFont(node, pointScale),
          fillColor: getNodeColor(node),
          outlineColor: Color.BLACK.withAlpha(0.92),
          outlineWidth: node.highlighted ? 5 : 4,
          style: LabelStyle.FILL_AND_OUTLINE,
          verticalOrigin: VerticalOrigin.BOTTOM,
          pixelOffset: getLabelOffset(node, pointScale),
          eyeOffset: nodeEyeOffset,
          heightReference: HeightReference.NONE,
          scaleByDistance: new NearFarScalar(1_500_000, node.highlighted ? 1.15 : 1, 14_000_000, node.highlighted ? 0.36 : node.kind === 'star' ? 0.35 : 0.18),
        }, node.topologyType ?? 'other', nodeVisible)
      }
    })
    previousGraph = { nodes: graph.nodes.map(node => ({ ...node })), edges: graph.edges.map(edge => ({ ...edge })) }
    previousOptions = optionsKey
    viewer.scene.requestRender()
    if (hoveredStarId) {
      const hovered = hoveredStarId
      hoveredStarId = undefined
      setHoveredStar(hovered)
    }
  }

  // Build the land mask once per app session. If the first graph rendered
  // before it was ready, rebuild its line geometry when the coast field arrives.
  void initializeGeographicRouting().then((ready) => {
    if (!ready || sceneDestroyed || !latestGraph) return
    if (latestRenderOptions.clarityLines === false || latestRenderOptions.geographicRouting === false) return
    previousGraph = undefined
    renderGraph(latestGraph, latestRenderOptions)
  })

  function updatePacketHops() {
    if (packetHopTracks.length === 0) return
    const nowMs = performance.now()
    for (let index = packetHopTracks.length - 1; index >= 0; index -= 1) {
      const track = packetHopTracks[index]!
      if (nowMs < track.startedAtMs) continue
      const progress = Math.min(1, (nowMs - track.startedAtMs) / Math.max(1, track.durationMs))
      const scaled = progress * (track.positions.length - 1)
      const leftIndex = Math.floor(scaled)
      const rightIndex = Math.min(leftIndex + 1, track.positions.length - 1)
      const localProgress = scaled - leftIndex
      const left = track.positions[leftIndex]
      const right = track.positions[rightIndex]
      if (!cameraInteracting && left && right) {
        track.point.position = Cartesian3.lerp(left, right, localProgress, track.scratch)
      }
      if (progress >= 1) {
        packetHopLines.remove(track.line)
        packetHopPoints.remove(track.point)
        packetHopTracks.splice(index, 1)
      }
    }
  }

  if (import.meta.env.MODE === 'e2e') {
    viewer.scene.preRender.addEventListener(() => countE2eMetric('frames'))
  }
  viewer.scene.preRender.addEventListener(updatePacketHops)

  // postUpdate runs even when no frame is drawn; delayed hops must also wake rendering.
  function requestPacketAnimationFrame() {
    if (!cameraInteracting && packetHopTracks.length > 0) viewer.scene.requestRender()
  }
  viewer.scene.postUpdate.addEventListener(requestPacketAnimationFrame)

  function flashNode(nodeId: string, durationMs = 650) {
    if (!nodeId || durationMs <= 0) {
      clearFlashNodes()
      return
    }

    const position = renderedNodePositions.get(nodeId)
    if (!position) return

    const existingTimerId = flashTimerIds.get(nodeId)
    if (existingTimerId !== undefined) window.clearTimeout(existingTimerId)
    let point = flashPointByNodeId.get(nodeId)
    if (point) {
      point.position = position
      point.pixelSize = 28
      point.eyeOffset = getNodeEyeOffset(lastPointScale)
    } else {
      point = flashPoints.add({
        position,
        pixelSize: 28,
        color: HIGHLIGHT_COLOR.withAlpha(0.82),
        outlineColor: HIGHLIGHT_OUTLINE_COLOR,
        outlineWidth: 4,
        eyeOffset: getNodeEyeOffset(lastPointScale),
        scaleByDistance: new NearFarScalar(1_500_000, 1.25, 18_000_000, 0.52),
      })
      flashPointByNodeId.set(nodeId, point)
    }
    viewer.scene.requestRender()

    const timerId = window.setTimeout(() => {
      clearFlashNode(nodeId)
    }, durationMs)
    flashTimerIds.set(nodeId, timerId)
  }

  function flashNodes(nodeIds: string[], durationMs = 650) {
    Array.from(new Set(nodeIds.filter(Boolean))).forEach((nodeId) => {
      flashNode(nodeId, durationMs)
    })
  }

  function clearFlashNode(nodeId: string) {
    const timerId = flashTimerIds.get(nodeId)
    if (timerId !== undefined) {
      window.clearTimeout(timerId)
      flashTimerIds.delete(nodeId)
    }

    const point = flashPointByNodeId.get(nodeId)
    if (point) {
      flashPoints.remove(point)
      flashPointByNodeId.delete(nodeId)
      viewer.scene.requestRender()
    }
  }

  function clearFlashNodes() {
    flashTimerIds.forEach((timerId) => window.clearTimeout(timerId))
    flashTimerIds.clear()
    flashPointByNodeId.clear()
    flashPoints.removeAll()
    viewer.scene.requestRender()
  }

  function createPacketHopTrack(fromNodeId: string, toNodeId: string, durationMs: number, startedAtMs: number) {
    const from = renderedNodes.get(fromNodeId)
    const to = renderedNodes.get(toNodeId)
    if (!from || !to) {
      flashNode(toNodeId || fromNodeId, Math.min(durationMs, 650))
      return
    }

    const sameParentRouterEdge = from.kind === 'dot' && to.kind === 'dot' && from.parentId && from.parentId === to.parentId
    const positions = sameParentRouterEdge
      ? getSameParentCurvePositions(from, to, lastRenderGeos, lastPointScale)
      : getSmoothLinkCurvePositions(from, to, lastRenderGeos, lastPointScale)
    if (positions.length < 2) {
      flashNode(toNodeId, Math.min(durationMs, 650))
      return
    }

    while (packetHopTracks.length >= MAX_PACKET_HOP_TRACKS) {
      const oldest = packetHopTracks.shift()
      if (!oldest) break
      packetHopLines.remove(oldest.line)
      packetHopPoints.remove(oldest.point)
    }

    const line = packetHopLines.add({
      positions,
      width: Math.max(2.4, getLineWidth(lastPointScale) * 1.8),
      material: createColorMaterial(Color.fromCssColorString('#ffe066').withAlpha(0.92)),
    })
    const point = packetHopPoints.add({
      position: positions[0],
      pixelSize: 13 * lastPointScale,
      color: Color.fromCssColorString('#ffe066'),
      outlineColor: Color.fromCssColorString('#ff4a2a'),
      outlineWidth: 2.2,
      scaleByDistance: new NearFarScalar(1_500_000, 1.35, 18_000_000, 0.58),
    })

    packetHopTracks.push({
      line,
      point,
      positions,
      startedAtMs,
      durationMs,
      scratch: new Cartesian3(),
    })
  }

  function animatePacketHop(fromNodeId: string, toNodeId: string, durationMs = 900) {
    createPacketHopTrack(fromNodeId, toNodeId, durationMs, performance.now())
  }

  function animatePacketPath(nodeIds: string[], durationMs = 900, hopDelayMs = 90) {
    const startedAtMs = performance.now()
    addPacketPathTracks(nodeIds, durationMs, hopDelayMs, startedAtMs)
  }

  function animatePacketPaths(paths: string[][], durationMs = 900, hopDelayMs = 90) {
    const startedAtMs = performance.now()
    paths.forEach((nodeIds) => {
      addPacketPathTracks(nodeIds, durationMs, hopDelayMs, startedAtMs)
    })
  }

  function addPacketPathTracks(nodeIds: string[], durationMs: number, hopDelayMs: number, startedAtMs: number) {
    for (let index = 1; index < nodeIds.length; index += 1) {
      const fromNodeId = nodeIds[index - 1]
      const toNodeId = nodeIds[index]
      if (!fromNodeId || !toNodeId || fromNodeId === toNodeId) continue
      createPacketHopTrack(fromNodeId, toNodeId, durationMs, startedAtMs + (index - 1) * Math.max(0, hopDelayMs))
    }
  }

  function clearPacketAnimations() {
    packetHopTracks.splice(0, packetHopTracks.length)
    packetHopLines.removeAll()
    packetHopPoints.removeAll()
    viewer.scene.requestRender()
  }

  function pickGlobeNode(position: Cartesian2) {
    if (is2DMode) {
      let pickedNode: GlobeNode | undefined
      let bestDistanceSquared = Number.POSITIVE_INFINITY
      for (const candidate of projectedTwoDNodes) {
        const dx = candidate.x - position.x
        const dy = candidate.y - position.y
        const distanceSquared = dx * dx + dy * dy
        if (distanceSquared > candidate.radius * candidate.radius || distanceSquared >= bestDistanceSquared) continue
        pickedNode = candidate.node
        bestDistanceSquared = distanceSquared
      }
      return pickedNode
    }

    const pickedObjects = viewer.scene.drillPick(position, 12) as Array<{ id?: GlobeNode }>
    const pickedNodes = pickedObjects
      .map((picked) => picked.id)
      .filter((node): node is GlobeNode => Boolean(node?.id))
      .map(node => renderedNodes.get(node.id) ?? node)

    return pickedNodes.find((node) => node.kind === 'star') ?? pickedNodes[0]
  }

  function toClientPosition(position: Cartesian2) {
    const rect = viewer.canvas.getBoundingClientRect()
    return {
      x: rect.left + position.x,
      y: rect.top + position.y,
    }
  }

  function shouldSkipHoverPick(position: Cartesian2) {
    const nowMs = performance.now()
    if (lastHoverPickPosition) {
      const dx = position.x - lastHoverPickPosition.x
      const dy = position.y - lastHoverPickPosition.y
      if (Math.hypot(dx, dy) < HOVER_PICK_MIN_MOVE_PX) return true
    }
    return nowMs - lastHoverPickAtMs < HOVER_PICK_THROTTLE_MS
  }

  function runHoverPick(position: Cartesian2) {
    if (!hoverEnabled || cameraInteracting || shouldSkipHoverPick(position)) return
    lastHoverPickAtMs = performance.now()
    lastHoverPickPosition = Cartesian2.clone(position, lastHoverPickPosition)
    const pickedNode = pickGlobeNode(position)
    setHoveredStar(pickedNode?.kind === 'star' ? pickedNode.id : undefined)
    nodeHoverHandler?.(pickedNode, toClientPosition(position))
  }

  function scheduleHoverPick(position: Cartesian2) {
    pendingHoverPosition = Cartesian2.clone(position, pendingHoverPosition)
    if (hoverPickTimerId !== undefined) return
    hoverPickTimerId = window.setTimeout(() => {
      hoverPickTimerId = undefined
      const nextPosition = pendingHoverPosition
      pendingHoverPosition = undefined
      if (nextPosition) runHoverPick(nextPosition)
    }, HOVER_PICK_THROTTLE_MS)
  }

  function setHoveredStar(nextStarId?: string) {
    if (hoveredStarId === nextStarId) return

    if (hoveredStarId) {
      const previousBillboard = starBillboards.get(hoveredStarId)
      const previousNode = starNodes.get(hoveredStarId)
      if (previousBillboard && previousNode) {
        previousBillboard.image = previousNode.highlighted ? highlightedStarImage : starImage
        previousBillboard.scale = 1
      }
    }

    hoveredStarId = nextStarId

    if (hoveredStarId) {
      const billboard = starBillboards.get(hoveredStarId)
      if (billboard) {
        billboard.image = hoveredStarImage
        billboard.scale = 1.42
      }
    }

    viewer.canvas.style.cursor = hoveredStarId ? 'pointer' : ''
    viewer.scene.requestRender()
  }

  function orientToGraph(graph: GlobeGraph) {
    const frontNode = getFrontNode(graph)
    if (!frontNode) return

    orientToNode(frontNode.id)
  }

  function orientToNode(nodeId: string, height = 18_000_000) {
    const node = renderedNodes.get(nodeId)
    const geo = node ? getRenderGeoPoint(node, lastRenderGeos) : undefined
    if (!geo) return

    viewer.camera.setView({
      destination: Cartesian3.fromDegrees(geo.lon, geo.lat, height),
      orientation: {
        heading: CesiumMath.toRadians(0),
        pitch: CesiumMath.toRadians(-90),
        roll: 0,
      },
    })
  }

  return {
    viewer,
    renderGraph,
    flashNode,
    flashNodes,
    animatePacketHop,
    animatePacketPath,
    animatePacketPaths,
    clearPacketAnimations,
    orientToGraph,
    orientToNode,
    onNodeClick(handler: (node: GlobeNode) => void) {
      nodeClickHandler = handler
      viewer.screenSpaceEventHandler.setInputAction((event: { endPosition: Cartesian2 }) => {
        if (!hoverEnabled || cameraInteracting) return
        scheduleHoverPick(event.endPosition)
      }, ScreenSpaceEventType.MOUSE_MOVE)
      viewer.screenSpaceEventHandler.setInputAction((event: { position: Cartesian2 }) => {
        const pickedNode = pickGlobeNode(event.position)
        if (!pickedNode?.id) return
        nodeClickHandler?.(pickedNode)
      }, ScreenSpaceEventType.LEFT_DOUBLE_CLICK)
    },
    onNodeHover(handler: (node: GlobeNode | undefined, position: { x: number; y: number }) => void) {
      nodeHoverHandler = handler
    },
    setHoverEnabled(enabled: boolean) {
      hoverEnabled = enabled
      lastHoverPickPosition = undefined
      if (!enabled) {
        setHoveredStar(undefined)
        nodeHoverHandler?.(undefined, { x: 0, y: 0 })
      }
    },
    setTopologyVisibility,
    destroy() {
      sceneDestroyed = true
      clearFlashNodes()
      clearPacketAnimations()
      if (hoverPickTimerId !== undefined) {
        window.clearTimeout(hoverPickTimerId)
        hoverPickTimerId = undefined
      }
      viewer.camera.moveStart.removeEventListener(beginInteractionMode)
      viewer.camera.moveEnd.removeEventListener(endInteractionMode)
      viewer.scene.preRender.removeEventListener(updatePacketHops)
      viewer.scene.postUpdate.removeEventListener(requestPacketAnimationFrame)
      removeTwoDPostRenderListener?.()
      twoDNodeCanvas?.remove()
      viewer.destroy()
    },
  }
}
