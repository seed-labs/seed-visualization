import type { EmulatorNetwork, EmulatorNode } from '@/utils/types'
import { isTransitRouterNode } from '@/view/map/shared/services/topologyNodeRules'
import type { GlobeEdge, GlobeGraph, GlobeNode } from '@/view/map/shared/services/globeGraph'

export type EmulatorTopologyVisibleTypes = {
  ix: boolean
  network: boolean
  router: boolean
  host: boolean
}

export type EmulatorTopologyGraphOptions = {
  visibleTypes: EmulatorTopologyVisibleTypes
  keyword: string
  collapseTwoLinkNetworks?: boolean
  selectedAsns?: string[]
  selectedIxNames?: string[]
}

export type EmulatorTopologyStats = {
  autonomousSystems: number
  ix: number
  networks: number
  routers: number
  hosts: number
  renderedNodes: number
  renderedLinks: number
  renderedNodeCounts?: {
    ix: number
    routers: number
    networks: number
    hosts: number
  }
}

type GeoPoint = {
  lat: number
  lon: number
}

type TopologyNetwork = {
  raw: EmulatorNetwork
  id: string
  label: string
  type: 'ix' | 'network'
  scope: string
  searchText: string
  searchDetail: string
  point?: GeoPoint
}

type TopologyContainer = {
  raw: EmulatorNode
  id: string
  label: string
  type: 'router' | 'host'
  asn: string
  searchText: string
  searchDetail: string
  point?: GeoPoint
  networkIds: string[]
}

const NODE_HEIGHT = 0
const ROUTER_OFFSET_RADIUS = 0.52
const HOST_OFFSET_RADIUS = 0.34
const IX_NETWORK_OFFSET_RADIUS = 0.015
const GROUP_COLOR_PALETTE = [
  '#4aa3ff',
  '#34d399',
  '#f59e0b',
  '#a78bfa',
  '#fb7185',
  '#22d3ee',
  '#f97316',
  '#84cc16',
  '#e879f9',
  '#60a5fa',
  '#facc15',
  '#2dd4bf',
  '#c084fc',
  '#f472b6',
  '#38bdf8',
  '#bef264',
]

function getGroupColor(group: string | undefined) {
  const key = group || 'default'
  return GROUP_COLOR_PALETTE[hashString(`group:${key}`) % GROUP_COLOR_PALETTE.length]
}

function normalizeLongitude(longitude: number) {
  return ((longitude + 540) % 360) - 180
}

function clampLatitude(latitude: number) {
  return Math.max(-85, Math.min(85, latitude))
}

function hashString(value: string) {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function hashPoint(seed: string): GeoPoint {
  return {
    lat: -68 + (hashString(`${seed}:lat`) / 0xffffffff) * 136,
    lon: -170 + (hashString(`${seed}:lon`) / 0xffffffff) * 340,
  }
}

function averageGeoPoints(points: GeoPoint[]): GeoPoint | undefined {
  if (!points.length) return undefined

  let x = 0
  let y = 0
  let z = 0
  points.forEach((point) => {
    const latRad = (point.lat * Math.PI) / 180
    const lonRad = (point.lon * Math.PI) / 180
    const cosLat = Math.cos(latRad)
    x += cosLat * Math.cos(lonRad)
    y += cosLat * Math.sin(lonRad)
    z += Math.sin(latRad)
  })

  const length = Math.sqrt(x * x + y * y + z * z)
  if (length <= 0) return undefined

  return {
    lat: clampLatitude((Math.asin(z / length) * 180) / Math.PI),
    lon: normalizeLongitude((Math.atan2(y, x) * 180) / Math.PI),
  }
}

function offsetPoint(origin: GeoPoint, index: number, radius: number): GeoPoint {
  const angle = index * 2.399963229728653
  const ring = 1 + Math.floor(index / 12)
  const scaledRadius = radius * Math.sqrt(ring)
  const lonScale = Math.max(Math.cos((origin.lat * Math.PI) / 180), 0.18)

  return {
    lat: clampLatitude(origin.lat + Math.sin(angle) * scaledRadius),
    lon: normalizeLongitude(origin.lon + (Math.cos(angle) * scaledRadius) / lonScale),
  }
}

function parseCoordinate(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function getGeoPoint(value?: Record<string, any>): GeoPoint | undefined {
  if (!value) return undefined
  const lat = parseCoordinate(value.latitude ?? value.lat ?? value.Latitude ?? value.LAT)
  const lon = parseCoordinate(value.longitude ?? value.lon ?? value.lng ?? value.Longitude ?? value.LON ?? value.LNG)
  if (lat === undefined || lon === undefined) return undefined
  if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon }
  if (Math.abs(lon) <= 90 && Math.abs(lat) <= 180) return { lat: lon, lon: lat }
  return undefined
}

function getNetworkPoint(network: EmulatorNetwork) {
  return getGeoPoint(network.meta?.emulatorInfo as Record<string, any>) ?? getGeoPoint(network.meta as Record<string, any>)
}

function getNodePoint(node: EmulatorNode) {
  return getGeoPoint(node.meta?.emulatorInfo as Record<string, any>) ?? getGeoPoint(node.meta as Record<string, any>)
}

function getNetworkLabel(network: EmulatorNetwork) {
  const info = network.meta?.emulatorInfo
  return info?.displayname || `${info?.scope ?? ''}/${info?.name ?? network.Name ?? network.Id.slice(0, 12)}`
}

function getContainerLabel(node: EmulatorNode) {
  const info = node.meta?.emulatorInfo
  if (info?.displayname) return info.displayname
  if (info?.asn !== undefined && info?.name) return `${info.asn}/${info.name}`
  return info?.name || node.Names?.[0]?.replace(/^\//, '') || node.Id.slice(0, 12)
}

function getContainerType(node: EmulatorNode): TopologyContainer['type'] {
  const role = node.meta?.emulatorInfo?.role
  return ['Router', 'BorderRouter'].includes(role) ? 'router' : 'host'
}

function isTransitRouterContainer(container: TopologyContainer) {
  return container.type === 'router' && isTransitRouterNode(container.raw)
}

function isIxContainer(container: TopologyContainer) {
  const info = container.raw.meta?.emulatorInfo
  return info?.role === 'Route Server' || /^ix\d*$/i.test(String(info?.name ?? container.label))
}

function getNodeNetworkSettingsText(node: EmulatorNode) {
  return Object.entries(node.NetworkSettings?.Networks ?? {})
    .map(([name, network]) => [
      name,
      network.NetworkID,
      network.IPAddress,
      network.MacAddress,
    ].filter(Boolean).join(' '))
    .join(' ')
}

function getNodeMetaNetsText(node: EmulatorNode) {
  return (node.meta?.emulatorInfo?.nets ?? [])
    .map((net) => `${net.name} ${net.address}`)
    .join(' ')
}

function getNetworkSearchText(network: EmulatorNetwork, label: string) {
  const info = network.meta?.emulatorInfo
  return [
    network.Id,
    network.Name,
    label,
    info?.scope,
    info?.name,
    info?.displayname,
    info?.type,
    info?.prefix,
    network.Labels && Object.values(network.Labels).join(' '),
  ].filter(Boolean).join(' ')
}

function getContainerSearchText(node: EmulatorNode, label: string) {
  const info = node.meta?.emulatorInfo
  return [
    node.Id,
    ...(node.Names ?? []),
    label,
    info?.asn,
    info?.name,
    info?.displayname,
    info?.role,
    info?.custom,
    info?.description,
    getNodeMetaNetsText(node),
    getNodeNetworkSettingsText(node),
    node.Labels && Object.values(node.Labels).join(' '),
  ].filter(Boolean).join(' ')
}

function toTopologyNetworks(networks: EmulatorNetwork[]): TopologyNetwork[] {
  return networks
    .filter((network) => Boolean(network?.Id && network?.meta?.emulatorInfo?.name))
    .map((network) => {
      const info = network.meta.emulatorInfo
      const label = getNetworkLabel(network)
      return {
        raw: network,
        id: network.Id,
        label,
        type: info.type === 'global' ? 'ix' : 'network',
        scope: String(info.scope ?? ''),
        searchText: getNetworkSearchText(network, label),
        searchDetail: `${info.type === 'global' ? 'IX' : 'Network'} · ${info.scope ?? ''}/${info.name ?? ''}${info.prefix ? ` · ${info.prefix}` : ''}`,
        point: getNetworkPoint(network),
      }
    })
}

function toTopologyContainers(nodes: EmulatorNode[]): TopologyContainer[] {
  return nodes
    .filter((node) => Boolean(node?.Id && node?.meta?.emulatorInfo?.name))
    .map((node) => {
      const label = getContainerLabel(node)
      const role = node.meta.emulatorInfo.role
      return {
        raw: node,
        id: node.Id,
        label,
        type: getContainerType(node),
        asn: String(node.meta.emulatorInfo.asn ?? 'unknown'),
        searchText: getContainerSearchText(node, label),
        searchDetail: `${role || 'Node'} · AS ${node.meta.emulatorInfo.asn ?? 'unknown'} · ${getNodeMetaNetsText(node) || node.Id.slice(0, 12)}`,
        point: getNodePoint(node),
        networkIds: Object.values(node.NetworkSettings?.Networks ?? {})
          .map((network) => network.NetworkID)
          .filter(Boolean),
      }
    })
}

function matchesKeyword(container: TopologyContainer, keyword: string) {
  if (!keyword) return true
  const lower = keyword.toLowerCase()
  const info = container.raw.meta?.emulatorInfo
  return [
    container.id,
    container.label,
    container.asn,
    info?.name,
    info?.displayname,
    info?.role,
    ...(info?.nets ?? []).map((net) => `${net.name} ${net.address}`),
    ...(container.raw.Names ?? []),
  ].some((value) => String(value ?? '').toLowerCase().includes(lower))
}

function networkVisible(network: TopologyNetwork, visibleTypes: EmulatorTopologyVisibleTypes) {
  return network.type === 'ix' ? visibleTypes.ix : visibleTypes.network
}

function containerVisible(container: TopologyContainer, visibleTypes: EmulatorTopologyVisibleTypes) {
  return container.type === 'router' ? visibleTypes.router : visibleTypes.host
}

function matchesTopologyFilter(
  container: TopologyContainer,
  selectedAsns: Set<string>,
  selectedIxNetworkIds: Set<string>,
) {
  const matchesAs = selectedAsns.size === 0 || selectedAsns.has(container.asn)
  const matchesIx = selectedIxNetworkIds.size === 0
    || container.networkIds.some((networkId) => selectedIxNetworkIds.has(networkId))
  return matchesAs && matchesIx
}

function buildNetworkNode(network: TopologyNetwork, point: GeoPoint): GlobeNode {
  const groupColor = getGroupColor(network.scope)
  return {
    id: network.id,
    label: network.label,
    lat: point.lat,
    lon: point.lon,
    height: NODE_HEIGHT,
    kind: network.type === 'ix' ? 'star' : 'diamond',
    topologyType: network.type,
    sourceId: network.id,
    group: network.scope,
    color: groupColor,
    outlineColor: groupColor,
    hasExplicitGeo: Boolean(network.point),
    object: network.raw,
    searchText: network.searchText,
    searchDetail: network.searchDetail,
  }
}

function getContainerAnchorPoint(
  container: TopologyContainer,
  networkPointById: Map<string, GeoPoint>,
): GeoPoint {
  if (container.point) return container.point
  const parentPoint = container.networkIds.map((id) => networkPointById.get(id)).find(Boolean)
  return parentPoint ?? hashPoint(`as:${container.asn}`)
}

function resolveNetworkPoints(networks: TopologyNetwork[], containers: TopologyContainer[]) {
  const pointByNetworkId = new Map<string, GeoPoint>()

  networks
    .filter((network) => network.point)
    .forEach((network) => {
      pointByNetworkId.set(network.id, network.point!)
    })

  const endpointPointsByNetworkId = new Map<string, GeoPoint[]>()
  const ixRouterPointsByNetworkId = new Map<string, GeoPoint[]>()
  containers.forEach((container) => {
    container.networkIds.forEach((networkId) => {
      if (pointByNetworkId.has(networkId)) return
      const points = endpointPointsByNetworkId.get(networkId) ?? []
      points.push(getContainerAnchorPoint(container, pointByNetworkId))
      endpointPointsByNetworkId.set(networkId, points)
      if (isIxContainer(container) && container.point) {
        const ixPoints = ixRouterPointsByNetworkId.get(networkId) ?? []
        ixPoints.push(container.point)
        ixRouterPointsByNetworkId.set(networkId, ixPoints)
      }
    })
  })

  networks
    .filter((network) => network.type === 'network' && !network.point)
    .forEach((network) => {
      const endpointPoints = endpointPointsByNetworkId.get(network.id) ?? []
      pointByNetworkId.set(network.id, averageGeoPoints(endpointPoints) ?? hashPoint(`network:${network.id}`))
    })

  networks
    .filter((network) => network.type === 'ix' && !network.point)
    .forEach((network) => {
      const ixContainerPoints = ixRouterPointsByNetworkId.get(network.id) ?? []
      const anchorPoint = averageGeoPoints(ixContainerPoints)
      if (anchorPoint) {
        pointByNetworkId.set(network.id, offsetPoint(anchorPoint, hashString(`ix-network:${network.id}`) % 12, IX_NETWORK_OFFSET_RADIUS))
      }
    })

  networks.forEach((network) => {
    if (!pointByNetworkId.has(network.id)) {
      pointByNetworkId.set(network.id, hashPoint(`network:${network.id}`))
    }
  })

  return pointByNetworkId
}

function buildContainerNode(
  container: TopologyContainer,
  networkNodeById: Map<string, GlobeNode>,
  placedCountByParent: Map<string, number>,
): GlobeNode {
  const parentNode = container.networkIds.map((id) => networkNodeById.get(id)).find(Boolean)
  const parentPoint = parentNode ? { lat: parentNode.lat, lon: parentNode.lon } : hashPoint(`as:${container.asn}`)
  const parentKey = parentNode?.id ?? `as:${container.asn}`
  const index = placedCountByParent.get(parentKey) ?? 0
  placedCountByParent.set(parentKey, index + 1)

  const point = container.point ?? offsetPoint(parentPoint, index, container.type === 'router' ? ROUTER_OFFSET_RADIUS : HOST_OFFSET_RADIUS)
  const groupColor = getGroupColor(container.asn)
  return {
    id: container.id,
    label: container.label,
    lat: point.lat,
    lon: point.lon,
    height: NODE_HEIGHT,
    kind: container.type === 'router' ? 'dot' : 'hexagon',
    topologyType: container.type,
    parentId: parentKey,
    sourceId: container.id,
    group: container.asn,
    color: groupColor,
    outlineColor: groupColor,
    isIxRouter: container.type === 'router',
    hasExplicitGeo: Boolean(container.point),
    object: container.raw,
    searchText: container.searchText,
    searchDetail: container.searchDetail,
  }
}

export async function createEmulatorTopologyGraph(
  rawContainers: EmulatorNode[],
  rawNetworks: EmulatorNetwork[],
  options: EmulatorTopologyGraphOptions,
): Promise<{ graph: GlobeGraph; stats: EmulatorTopologyStats; expandedParentIds: string[] }> {
  const networks = toTopologyNetworks(rawNetworks)
  const containers = toTopologyContainers(rawContainers)
  const keyword = options.keyword.trim()
  const selectedAsns = new Set((options.selectedAsns ?? []).map(String))
  const selectedIxNames = new Set((options.selectedIxNames ?? []).map(String))
  const selectedIxNetworkIds = new Set(
    networks
      .filter((network) => network.type === 'ix')
      .filter((network) => selectedIxNames.has(network.raw.meta?.emulatorInfo?.name ?? network.label))
      .map((network) => network.id),
  )
  const networkPointById = resolveNetworkPoints(networks, containers)
  const allVisibleContainers = containers
    .filter((container) => containerVisible(container, options.visibleTypes))
    .filter((container) => matchesTopologyFilter(container, selectedAsns, selectedIxNetworkIds))
    .filter((container) => matchesKeyword(container, keyword))
  const visibleContainers: TopologyContainer[] = []
  const batchSize = 2000
  for (let index = 0; index < allVisibleContainers.length; index += batchSize) {
    visibleContainers.push(...allVisibleContainers.slice(index, index + batchSize))
    if (allVisibleContainers.length > 12000) await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
  const visibleContainerNetworkIds = new Set<string>()
  visibleContainers.forEach((container) => container.networkIds.forEach((id) => visibleContainerNetworkIds.add(id)))
  const networkNodes = networks
    .filter((network) => networkVisible(network, options.visibleTypes))
    .filter((network) => {
      if (selectedAsns.size > 0 && selectedIxNames.size > 0) {
        // With both filters active, only keep networks that belong to the
        // AS/IX intersection. This also prevents a selected but unrelated IX
        // from appearing as an isolated node.
        return visibleContainerNetworkIds.has(network.id)
          && (network.type !== 'ix' || selectedIxNetworkIds.has(network.id))
      }
      if (selectedIxNames.size > 0 && network.type === 'ix') return selectedIxNetworkIds.has(network.id)
      if (selectedAsns.size > 0 || selectedIxNames.size > 0) return visibleContainerNetworkIds.has(network.id) || selectedIxNetworkIds.has(network.id)
      return true
    })
    .map((network) => buildNetworkNode(network, networkPointById.get(network.id) ?? hashPoint(`network:${network.id}`)))
  // Keep the positioning anchors independent of the Network visibility toggle.
  // Otherwise hiding ordinary networks changes each container's selected
  // parent anchor and can move nodes that rely on generated coordinates.
  const positioningNetworkNodeById = new Map(
    networks.map((network) => [
      network.id,
      buildNetworkNode(network, networkPointById.get(network.id) ?? hashPoint(`network:${network.id}`)),
    ]),
  )
  const networkNodeById = new Map(networkNodes.map((node) => [node.id, node]))
  const limitedContainers = visibleContainers
  const placedCountByParent = new Map<string, number>()
  const containerNodes = limitedContainers.map((container) => buildContainerNode(container, positioningNetworkNodeById, placedCountByParent))
  const visibleNodeIds = new Set([...networkNodes, ...containerNodes].map((node) => node.id))
  const edges: GlobeEdge[] = []
  const addedEdges = new Set<string>()
  const endpointByNetwork = new Map<string, Set<string>>()
  limitedContainers.forEach((container) => {
    container.networkIds.forEach((networkId) => {
      if (!visibleNodeIds.has(networkId)) return
      const endpoints = endpointByNetwork.get(networkId) ?? new Set<string>()
      endpoints.add(container.id)
      endpointByNetwork.set(networkId, endpoints)
    })
  })

  const collapsedNetworkIds = new Set<string>()
  if (options.collapseTwoLinkNetworks) {
    endpointByNetwork.forEach((endpoints, networkId) => {
      const network = networkNodeById.get(networkId)
      if (network?.kind === 'diamond' && endpoints.size === 2) {
        collapsedNetworkIds.add(networkId)
      }
    })
  }

  if (options.visibleTypes.network) {
    collapsedNetworkIds.forEach((networkId) => {
      const endpoints = Array.from(endpointByNetwork.get(networkId)!)
      const [from, to] = endpoints
      if (!from || !to || from === to) return
      edges.push({ from, to, surfaceCurve: true, keepLineColor: true })
    })
  }
  // Keep links to visible IX nodes even when ordinary network nodes are hidden.
  limitedContainers.forEach((container) => {
    container.networkIds.forEach((networkId) => {
      if (collapsedNetworkIds.has(networkId)) return
      if (!visibleNodeIds.has(networkId)) return
      const network = networkNodeById.get(networkId)
      // With ordinary Network nodes hidden, retain only direct IX-to-Host
      // links. Router-to-IX links and every other link should disappear.
      if (!options.visibleTypes.network && (network?.topologyType !== 'ix' || container.type !== 'host')) return
      const key = `${container.id}:${networkId}`
      if (addedEdges.has(key)) return
      edges.push({
        from: container.id,
        to: networkId,
        surfaceCurve: true,
        keepLineColor: true,
      })
      addedEdges.add(key)
    })
  })

  const graph = {
    nodes: [...networkNodes.filter((node) => !collapsedNetworkIds.has(node.id)), ...containerNodes],
    edges,
  }

  return {
    graph,
    stats: {
      ix: networks.filter((network) => network.type === 'ix').length,
      autonomousSystems: new Set(containers.filter(isTransitRouterContainer).map((container) => container.asn)).size,
      networks: networks.filter((network) => network.type === 'network').length,
      routers: containers.filter((container) => container.type === 'router').length,
      hosts: containers.filter((container) => container.type === 'host').length,
      renderedNodes: graph.nodes.length,
      renderedLinks: graph.edges.length,
    },
    expandedParentIds: Array.from(
      graph.nodes.reduce((ids, node) => {
        ids.add(node.id)
        if (node.parentId) ids.add(node.parentId)
        return ids
      }, new Set<string>()),
    ),
  }
}
