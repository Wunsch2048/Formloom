export type Data = Record<string, any>
export type Page = '01' | '02' | '03' | '04' | '05' | 'library' | '06' | 'liveries' | 'livery3d' | 'projects' | 'telemetry' | 'settings'
export type Side = 'left' | 'right' | 'top_rear' | 'rear' | 'front'
export const sideNames: Record<Side, string> = {
  left: '左车身',
  right: '右车身',
  top_rear: '顶·后背',
  rear: '车尾',
  front: '车头',
}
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
export type AccentColor = 'red' | 'orange' | 'blue' | 'emerald' | 'violet' | 'mono' | 'custom'
export type AmbientGlow = 'off' | 'soft' | 'vivid'
export type StartPage =
  | '01'
  | '02'
  | '03'
  | '04'
  | '05'
  | 'library'
  | '06'
  | 'liveries'
  | 'livery3d'
  | 'telemetry'
  | 'projects'
export type WorkspaceMode = 'full' | 'minimal' | 'handdraw' | 'custom'
export type CanvasBgPref = 'neutral' | 'dark' | 'checker'
export interface Settings {
  theme: ThemeMode
  accentColor: AccentColor
  customAccent?: string
  ambientGlow: AmbientGlow
  startPage: StartPage
  canvasBg: CanvasBgPref
  simpleMode: boolean
  workspaceMode?: WorkspaceMode
  customPages?: Page[]
  simpleModePreference?: "automatic" | "manual"
  splash: boolean
  notifications: boolean
  ultraLayers: boolean
  expCrossSeamProject: boolean
  safeLimit: number
  udpPort: number
  pgsPath: string
  deliveryPath: string
  mediaPath: string
  psPath: string
}
