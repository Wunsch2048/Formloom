export type Data = Record<string, any>
export type Page = '01' | '02' | '03' | '04' | '05' | 'library' | '06' | 'projects' | 'settings'
export type Side = 'left' | 'right' | 'top_rear' | 'rear' | 'front'
export type JobKind = 'portrait' | 'mark'
export interface JobRef {
  kind: JobKind
  id: string
  row: Data
}
export interface DeliveryItem {
  id: string
  label: string
  kind: 'face' | 'glass' | 'mark' | 'pack'
  layers: number
  source?: Data
  preview?: string
  path?: string
  download?: string
  side?: Side
  project?: string
  meta?: Data
}
export type ThemeMode = 'system' | 'light' | 'dark'
export type AccentColor = 'red' | 'orange' | 'blue' | 'emerald' | 'violet' | 'mono'
export type AmbientGlow = 'off' | 'soft' | 'vivid'
export type StartPage = '01' | '02' | '03' | '04' | 'library' | '06'
export type WorkspaceMode = 'full' | 'minimal' | 'handdraw'
export type CanvasBgPref = 'neutral' | 'dark' | 'checker'
export interface Settings {
  theme: ThemeMode
  accentColor: AccentColor
  ambientGlow: AmbientGlow
  startPage: StartPage
  canvasBg: CanvasBgPref
  simpleMode: boolean
  workspaceMode?: WorkspaceMode
  simpleModePreference?: "automatic" | "manual"
  splash: boolean
  notifications: boolean
  lab: boolean
  safeLimit: number
  udpPort: number
  pgsPath: string
  deliveryPath: string
  mediaPath: string
  psPath: string
}
