import type { SceneInterpolator } from './hd'
export interface NetState {
  connected: boolean
  localPeerId: number
  isHost: boolean
  roomCode: string
  inviteUrl: string
  peerCount: number
  peers: number[]
  transportMode: 'ws-relay' | 'webrtc-p2p' | 'offline'
  txPackets: number
  rxPackets: number
  txBytes: number
  rxBytes: number
  rttMs: number
  error: string
}
export type SignalRequest =
  | { type: 'create' }
  | { type: 'join'; room: string }
  | { type: 'relay'; to: number; channel: number; msgType: number; dataB64: string }
  | { type: 'signal'; to: number; payload: RTCSessionDescriptionInit | { candidate: RTCIceCandidateInit } | { fallback: true } }
export interface BridgeOptions {
  iceServers?: RTCIceServer[]
  signalUrl?: string
  allowRelay?: boolean
  fallbackMs?: number
  onLinkChange?(connected: number, id: number, host: number): void
  onPeerEvent?(id: number, joined: number): void
  onMessage?(id: number, type: number, payload: Uint8Array, channel: number): void
  onStatus?(state: NetState): void
}
export interface NetBridge {
  hostRoom(url?: string): Promise<string>
  joinRoom(room: string, url?: string): Promise<string>
  createDirectOffer(): Promise<string>
  acceptDirectOffer(code: string): Promise<string>
  completeDirectOffer(answer: string): Promise<void>
  send(channel: number, peerId: number, type: number, payload: Uint8Array | ArrayBuffer): number
  disconnect(): void
  getState(): NetState
  getStats(): NetState
  readonly roomCode: string
  readonly inviteUrl: string
  readonly transportMode: NetState['transportMode']
}
export type NetUi = ReturnType<typeof import('../web/net/playable_net_ui.mts').createNetUi>
export interface NetUiOptions {
  netBridge: NetBridge
  toolbarEl: HTMLElement
  containerEl?: HTMLElement
  initialRoomCode?: string
  onLog?(text: string): void
  onOpen?(): void
  onClose?(): void
}
export interface SmoothingOptions { maxExtrapolationMs?: number; multiplayer?: boolean; rttMs?: number }
export interface NetSceneSmoother extends SceneInterpolator {
  setMultiplayer(active: boolean, rtt?: number): void
  getStats(): { active: boolean; rttMs: number; remoteVehicles: number; peakRemoteVehicles: number
    vehicleSamples: number; vehicleRootCount: number; avgIntervalMs: number; avgSnapMeters: number
    maxSnapMeters: number; avgExtrapMs: number }
}
export type SignalResponse =
  | { type: 'error'; message: string }
  | { type: 'created' | 'joined'; room: string; peerId: number; isHost: boolean; peers: number[]
      hostPeerId?: number; allowRelay?: boolean }
  | { type: 'peer-joined'; peerId: number }
  | { type: 'peer-left'; peerId: number; newHostPeerId: number }
  | { type: 'signal'; from: number; payload: unknown }
  | { type: 'relay'; from: number; channel: number; msgType: number; dataB64: string }
