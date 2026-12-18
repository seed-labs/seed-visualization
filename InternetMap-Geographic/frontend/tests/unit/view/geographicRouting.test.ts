import { describe, expect, it } from 'vitest'
import {
  getGeographicDistanceDegrees,
  getGeographicRoute,
  getGreatCircleRoute,
  resetGeographicRoutingCache,
} from '@/view/map/shared/services/geographicRouting'

describe('TopoHub-inspired geographic routing', () => {
  it('uses the configured transatlantic corridor for cross-continent routes', () => {
    resetGeographicRoutingCache()
    const route = getGeographicRoute(
      { lat: 40.7128, lon: -74.006 },
      { lat: 51.5072, lon: -0.1276 },
    )

    expect(route.kind).toBe('ocean-corridor')
    expect(route.corridorKey).toBe('ocean:transatlantic')
    expect(route.points.length).toBeGreaterThan(4)
    expect(route.points[0]).toMatchObject({ lat: 40.7128, lon: -74.006 })
    expect(route.points[route.points.length - 1]).toMatchObject({ lat: 51.5072, lon: -0.1276 })
  })

  it('returns the same corridor in reverse order for reversed endpoints', () => {
    resetGeographicRoutingCache()
    const from = { lat: 47.6, lon: -122.3 }
    const to = { lat: 35.7, lon: 139.7 }
    const forward = getGeographicRoute(from, to)
    const reverse = getGeographicRoute(to, from)

    expect(forward.corridorKey).toBe('ocean:transpacific')
    expect(reverse.corridorKey).toBe(forward.corridorKey)
    expect(reverse.points).toEqual([...forward.points].reverse())
  })

  it('uses a land-follow route group for long routes within the same continent', () => {
    resetGeographicRoutingCache()
    const route = getGeographicRoute(
      { lat: 35.6762, lon: 139.6503 },
      { lat: 1.3521, lon: 103.8198 },
    )

    expect(route.kind).toBe('land')
    expect(route.corridorKey).toMatch(/^land:/)
    expect(route.points.length).toBeGreaterThan(2)
  })

  it('keeps the clear-line great-circle mode separate from geographic routing', () => {
    const route = getGreatCircleRoute(
      { lat: 40.7128, lon: -74.006 },
      { lat: 51.5072, lon: -0.1276 },
    )

    expect(route.kind).toBe('great-circle')
    expect(route.corridorKey).toBeUndefined()
    expect(route.points.length).toBeGreaterThan(2)
  })

  it('does not mutate source coordinates and keeps short links compact', () => {
    resetGeographicRoutingCache()
    const from = { lat: 35.6812, lon: 139.7671 }
    const to = { lat: 35.6895, lon: 139.6917 }
    const originalFrom = { ...from }
    const originalTo = { ...to }
    const route = getGeographicRoute(from, to)

    expect(route.kind).toBe('great-circle')
    expect(route.points).toHaveLength(2)
    expect(from).toEqual(originalFrom)
    expect(to).toEqual(originalTo)
    expect(getGeographicDistanceDegrees(from, to)).toBeLessThan(0.1)
  })
})
