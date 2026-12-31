export type Level = "none" | "ok" | "info" | "warn" | "bad";
export type WindowId = "1h" | "24h" | "7d" | "30d";
export type TabId =
  | "overview"
  | "containers"
  | "services"
  | "storage"
  | "backups"
  | "system"
  | "network"
  | "allowed"
  | "blocked"
  | "logs";

export type SudoMode = "free" | "asks" | "absent" | "unknown";

export interface AuthStatusDTO {
  mode: SudoMode;
  unlocked: boolean;
  authenticated: boolean;
  expiresAt?: string;
  sessionExpiresAt?: string;
  passkeysAvailable?: boolean;
  passkeySupported?: boolean;
}

export interface PasskeyDTO {
  id: string;
  name: string;
  rpId: string;
  createdAt: string;
  lastUsedAt?: string;
  backedUp: boolean;
  transports?: string[];
  currentOrigin: boolean;
}

export interface AppPreviewDTO {
  name: string;
  image: string;
  resolved: string;
  join: string;
  env: string;
  summary: string;
  units: string;
}

export interface TailscaleUser {
  login?: string;
  name?: string;
  profilePic?: string;
}

export interface MetaDTO {
  hostname: string;
  site: string;
  version: string;
  commit: string;
  kernel: string;
  timezone: string;
  uptimeSec: number;
  serverTime: string;
  shieldEnabled: boolean;
  agyInstalled: boolean;
  sudoMode: SudoMode;
  userMismatch?: string;
  busy: boolean;
}

export interface NavSummaryContainerDTO {
  name: string;
  unit: string;
  running: boolean;
  level: Level;
}

export interface NavSummaryDTO {
  containersReady: boolean;
  containersTotal: number;
  containersRunning: number;
  containersSick: number;
  containersPending: number;
  containersLevel: Level;
  containerList?: NavSummaryContainerDTO[];
  failedReady: boolean;
  failedUnits: number;
  poolReady: boolean;
  poolMounted: boolean;
  poolLevel: Level;
  poolFrac: number;
  scrubActive: boolean;
  backupRunning: boolean;
  backupLevel: Level;
  osUpdatePending?: string;
  osStaged?: string;
  osPinned: boolean;
  tailnetReady: boolean;
  tailnetLevel: Level;
  onlinePeers: number;
}

export interface LogLine {
  at: string;
  prio: number;
  source?: string;
  text: string;
}

export interface TaskDTO {
  id: number;
  key: string;
  title: string;
  running: boolean;
  started: string;
  ended?: string;
  tookMs: number;
  error?: string;
  last?: string;
  lines: LogLine[];
}

export interface CountDTO {
  label: string;
  n: number;
}

export interface HealthRowDTO {
  label: string;
  level: Level;
  text: string;
  loading?: boolean;
}

export interface AlertDTO {
  at: string;
  source: string;
  msg: string;
}

export interface TimerDTO {
  id: string;
  name: string;
  next: string;
}

export interface OverviewDTO {
  health: HealthRowDTO[];
  cpu: number;
  cpuHist: number[];
  mem: number;
  memUsed: number;
  memTotal: number;
  poolMounted: boolean;
  poolOk: boolean;
  poolLoading: boolean;
  poolFrac: number;
  poolUsed: number;
  poolSize: number;
  rxRate: number;
  txRate: number;
  netHist: number[];
  temp: number;
  tempLevel: Level;
  load: [number, number, number];
  cores: number;
  kernel: string;
  alerts: AlertDTO[];
  alertsLoading: boolean;
  alertsError?: string;
  upcoming: TimerDTO[];
  unitsLoading: boolean;
}

export interface ContainerAppDTO {
  name: string;
  containers: string[];
  join: string[];
  serve: string[];
}

export interface ContainerDTO {
  name: string;
  unit: string;
  state: string;
  level: Level;
  running: boolean;
  active: string;
  subState: string;
  since?: string;
  restarts: number;
  upSec: number;
  hasStats: boolean;
  cpu: number;
  mem: number;
  pids: number;
  image: string;
  shortImage: string;
  imageCreated?: string;
  imageDigest?: string;
  pending?: string;
  autoUpdate?: string;
  networks: string[];
  ports: string[];
  description?: string;
  impact?: string;
  actionKind: "build" | "deploy" | "pull";
  buildName?: string;
  canRollback: boolean;
  app?: ContainerAppDTO;
}

export interface ContainersDTO {
  items: ContainerDTO[];
  quadletsDir: string;
  loading: boolean;
  checking: boolean;
  error?: string;
}

export interface ServiceRowDTO {
  id: string;
  target: string;
  name: string;
  user: boolean;
  timer: boolean;
  failed: boolean;
  level: Level;
  state: string;
  next?: string;
  lastLevel?: Level;
  lastText?: string;
  runningNow?: boolean;
  since?: string;
  description?: string;
  warnStart: string;
  warnRestart: string;
  warnStop: string;
}

export interface ServicesDTO {
  scheduled: ServiceRowDTO[];
  services: ServiceRowDTO[];
  failed: ServiceRowDTO[];
  loading: boolean;
  error?: string;
}

export interface PoolDeviceDTO {
  devid: number;
  path: string;
  size: number;
  used: number;
  missing: boolean;
  errors: number;
}

export interface AllocDTO {
  kind: string;
  profile: string;
}

export interface ScrubDTO {
  active: boolean;
  status: string;
  started?: string;
  progress: number;
  left?: string;
  errors?: string;
  error?: string;
  next?: string;
  level: Level;
  lastText?: string;
}

export interface SmartDTO {
  loading: boolean;
  known: boolean;
  ok: boolean;
  temp: number;
  hours: number;
  wear: number;
  realloc: number;
  error?: string;
}

export interface DiskDTO {
  name: string;
  path: string;
  size: number;
  model: string;
  bus: string;
  role: string;
  pool: boolean;
  backup: boolean;
  adoptable: boolean;
  info?: string[];
  smart: SmartDTO;
}

export interface StorageDTO {
  poolLabel: string;
  poolLoading: boolean;
  poolError?: string;
  mounted: boolean;
  point: string;
  healthLevel: Level;
  healthText: string;
  size: number;
  used: number;
  free: number;
  frac: number;
  alloc: AllocDTO[];
  devices: PoolDeviceDTO[];
  detailed: boolean;
  detailError?: string;
  scrub: ScrubDTO;
  disks: DiskDTO[];
  disksLoading: boolean;
  disksError?: string;
}

export interface SnapshotDTO {
  id: string;
  shortId: string;
  time: string;
  tags: string[];
  added?: number;
  files?: number;
  size?: number;
}

export interface BackupsDTO {
  r2Level: Level;
  r2State: string;
  r2Running: boolean;
  r2Exited?: string;
  r2Next?: string;
  newestDb?: string;
  newestFiles?: string;
  driveLoading: boolean;
  driveMounted: boolean;
  driveSource?: string;
  driveMount: string;
  driveLast?: string;
  driveLevel: Level;
  drivePluggedAs?: string;
  backupLabel: string;
  snapshots: SnapshotDTO[];
  snapshotsOk: boolean;
  snapshotsLoading: boolean;
  snapshotsError?: string;
}

export interface DeploymentDTO {
  role: string;
  level: Level;
  name: string;
  timestamp: string;
  tag: string;
  digest: string;
  booted: boolean;
  staged: boolean;
}

export interface SystemDTO {
  hostname: string;
  version: string;
  commit: string;
  image: string;
  tag: string;
  pinned: boolean;
  kernel: string;
  uptimeSec: number;
  nextUpdateCheck?: string;
  nextRebootWindow?: string;
  ostreeOk: boolean;
  ostreeLoading: boolean;
  ostreeError?: string;
  ostreeBusy: boolean;
  pendingUpdate?: string;
  stagedName?: string;
  canRollback: boolean;
  deployments: DeploymentDTO[];
}

export interface RouteDTO {
  port: string;
  target: string;
  servedBy: string;
}

export interface IfaceDTO {
  name: string;
  state: string;
  level: Level;
  addrs: string[];
  speed: number;
  rxRate: number;
  txRate: number;
  hist: number[];
}

export interface PeerDTO {
  name: string;
  os: string;
  ip: string;
  online: boolean;
  active: boolean;
  direct: boolean;
  relay?: string;
  exitNode: boolean;
  lastSeen?: string;
  level: Level;
  status: string;
}

export interface NetworkDTO {
  tailnetOk: boolean;
  tailnetLoading: boolean;
  tailnetError?: string;
  state: string;
  level: Level;
  dns: string;
  ips: string[];
  tags: string[];
  exitOption: boolean;
  version: string;
  health: string[];
  routes: RouteDTO[];
  serveError?: string;
  interfaces: IfaceDTO[];
  ifacesLoading: boolean;
  ifacesError?: string;
  peers: PeerDTO[];
  onlinePeers: number;
}

export interface TrafficDTO {
  ok: boolean;
  loading: boolean;
  error?: string;
  requests: number;
  totalReqs: number;
  visits: number;
  pageViews: number;
  bytes: number;
  cachedReqs: number;
  cachedBytes: number;
  stopped: number;
  botReqs: number;
  status4xx: number;
  status5xx: number;
  originP50: number;
  originP95: number;
  hist: number[];
  histStopped: number[];
  countries: CountDTO[];
  paths: CountDTO[];
  statuses: CountDTO[];
  cache: CountDTO[];
  security: CountDTO[];
  bots: CountDTO[];
}

export interface VisitorDTO {
  ip: string;
  country: string;
  agent: string;
  agentName: string;
  referer?: string;
  first: string;
  last: string;
  requests: number;
  status: number;
  paths: string[];
  cf: Record<string, string>;
  bot: boolean;
}

export interface VisitsDTO {
  ok: boolean;
  loading: boolean;
  error?: string;
  requests: number;
  totalVisitors: number;
  hiddenBots: number;
  gapAt?: string;
  items: VisitorDTO[];
}

export interface AllowedDTO {
  traffic: TrafficDTO;
  visits: VisitsDTO;
}

export interface ShieldEventDTO {
  at: string;
  source: string;
  what: string;
  blocker: string;
  rule: string;
  ray: string;
  ip: string;
  asn: string;
  country: string;
  method: string;
  host: string;
  path: string;
  agent: string;
  count: number;
}

export interface BlockedDTO {
  traffic: TrafficDTO;
  stopsOk: boolean;
  stopsLoading: boolean;
  stopsError?: string;
  events: ShieldEventDTO[];
  blockers: CountDTO[];
  security: CountDTO[];
}

export interface StateDTO {
  meta: MetaDTO;
  summary?: NavSummaryDTO;
  tab: TabId;
  window: WindowId;
  bots: boolean;
  overview?: OverviewDTO;
  containers?: ContainersDTO;
  services?: ServicesDTO;
  storage?: StorageDTO;
  backups?: BackupsDTO;
  system?: SystemDTO;
  network?: NetworkDTO;
  allowed?: AllowedDTO;
  blocked?: BlockedDTO;
  tasks: TaskDTO[];
  sudoUnlocked?: boolean;
  sudoExpiresAt?: string;
  sessionExpiresAt?: string;
  passkeyCount?: number;
  passkeySupported?: boolean;
  tailscaleUser?: TailscaleUser;
}

export interface SecretKeyDTO {
  name: string;
  set: boolean;
}

export interface SecretGroupDTO {
  note: string;
  keys: SecretKeyDTO[];
}

export interface LogSourceDTO {
  label: string;
  unit: string;
  user: boolean;
}

export interface LogEntryDTO {
  at: string;
  prio: number;
  source: string;
  msg: string;
}

export interface TerminalSpec {
  id: string;
  kind: "host" | "container" | "agy";
  name?: string;
  title: string;
  install?: boolean;
}

export interface ToastItem {
  id: number;
  level: Level;
  text: string;
}
