import type { EmulatorNode } from '@/utils/types'

export function isTransitRouterNode(node?: EmulatorNode) {
  const info = node?.meta?.emulatorInfo
  return ['Router', 'BorderRouter'].includes(info?.role ?? '')
    && info?.nets?.[0]?.name !== 'net0'
}
