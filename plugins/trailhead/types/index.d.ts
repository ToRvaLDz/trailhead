// Typed contract of the trailhead mod: the shared work state (see #200).
export type WorkState = {
  map: number | null
  ticket: number | null
  title: string | null
  step: string | null
  auto: boolean
  autoDone: number
  session: string | null
  updatedAt: string | null
}

// The latched system-prompt section: the key it was built for and its text (null: no section).
export type PromptSnapshot = { key: string; text: string | null }
// The repo the session works in: its checkout root, remote host and owner/name. Pinned so a shell cd never loses it.
export type RepoPin = { root: string; host: string; slug: string }

// The autonomous run seen from the main checkout: the most slots done, and the slots still in flight.
export type AutoRun = { done: number; inFlight: number }
// The scope's open tickets waiting on the person and paused ones (scope counts, not run-only counts).
export type RunCounts = { needsYou: number; paused: number }

// The map pane (#208): what the last `gh` read of the active map gave.
export type TicketType = 'decision' | 'research' | 'prototype' | 'build' | 'bug' | 'task'
export type TicketState = 'frontier' | 'in-progress' | 'paused' | 'blocked'

// The parent a pending UAT ticket tests (from its `UAT of:` body line); title is empty for a bare `#<n>`.
export type UatParent = { number: number; title: string }

export type PaneTicket = {
  number: number
  title: string
  type: TicketType | null
  state: TicketState
  assignees: readonly string[]
  url: string
  // Carries `trailhead:uat`: a marker beside `state`, only the grouping moves it (paused still wins).
  isUat: boolean
  // Carries `trailhead:needs-you`: a marker beside `state`, it wins the grouping over every other group.
  isNeedsYou: boolean
  // The parent it tests, once read; null when unknown (no body read, or no usable `UAT of:` line).
  uatOf: UatParent | null
}

// Where one of my tickets lives: an open map by number, or the whiteboard.
export type TicketScope = { kind: 'map'; number: number } | { kind: 'whiteboard' }
// A ticket assigned to the gh login, tagged with its scope (the In progress group lists it outside that scope).
export type MyTicket = PaneTicket & { scope: TicketScope }

// A map's sub-issue counts: `open` still to do, `total` all of them.
export type MapCounts = { open: number; total: number }
// One open map of the repo, as the maps list shows it; `counts` null = unknown, drawn name-only.
export type MapSummary = { number: number; title: string; counts: MapCounts | null }

// What the maps read gives: the open maps and the whiteboard's counts (null when they were unreadable).
// `isMapsCapped`: more open maps exist than the read returned, so a sum over them is a lower bound.
export type MapsRead = { maps: readonly MapSummary[]; whiteboard: MapCounts | null; isMapsCapped: boolean }

// The open tickets across every open map plus the whiteboard, with the map numbers it was computed over.
export type OpenTotal = { total: number; maps: readonly number[]; isMapsCapped: boolean }

export type MapInfo = { number: number; title: string; destination: string | null; url: string }

// One ticket of the map's history, in epoch ms; `closedAt` null while open.
export type BurndownIssue = { openedAt: number; closedAt: number | null; isRemoved: boolean }
// `isCapped`: gh returned as many rows as it was asked for, so the oldest tickets may be missing.
export type BurndownHistory = { issues: readonly BurndownIssue[]; isCapped: boolean }

// `map` and `tickets` keep the last good read through a failure; `error` is its reason (null: healthy).
// `history` has its own last good read and time (`historyAt`): a history-only failure keeps it.
export type MapPaneData = {
  map: MapInfo | null
  tickets: readonly PaneTicket[]
  unverifiedCount: number
  isCapped: boolean
  // The map's stored working order (sub-issue numbers); null = never read, rows go by number.
  order: readonly number[] | null
  // The last order read failed: `order` is the last good one of this map, or null.
  isOrderStale: boolean
  // The repo's open maps (empty until a first good read, then the last good one).
  maps: readonly MapSummary[]
  // The whiteboard's open and total tickets; null = unknown, the Whiteboard row is drawn name-only.
  whiteboard: MapCounts | null
  // The open tickets across every open map plus the whiteboard; null = unknown, the line is hidden.
  openTotal: OpenTotal | null
  history: BurndownHistory | null
  historyAt: number | null
  fetchedAt: number | null
  error: string | null
  isLoading: boolean
}

// The pinned per-repo index issue (`trailhead:dashboard`), as the pane links it.
export type DashboardRef = { number: number; url: string }

// The pane's dashboard view: the whiteboard tickets (map-less) and the pinned index; the open maps
// stay in `MapPaneData.maps`. Same failure rule: the last good read is kept, `error` says why.
export type DashboardPaneData = {
  dashboard: DashboardRef | null
  tickets: readonly PaneTicket[]
  unverifiedCount: number
  isCapped: boolean
  fetchedAt: number | null
  error: string | null
  isLoading: boolean
}

declare module 'claude-code' {
  interface PluginState {
    trailhead: {
      workState: WorkState | null
      isOrphaned: boolean
      // The foreign state's session is not known gone: neutral wording, no resume hint.
      isElsewhere: boolean
      // The ticket this session works, kept when another session's state takes over the shared file.
      ownTicket: number | null
      promptSnapshot: PromptSnapshot | null
      mapPane: MapPaneData
      activeMap: number | null
      // The map the pane shows when it is not the active one; null follows the active map.
      viewedMap: number | null
      // The pane shows the dashboard (maps index + whiteboard) instead of a map.
      isDashboard: boolean
      dashboardPane: DashboardPaneData
      // My open tickets across every map and the whiteboard (the last good read), for every view's In progress.
      myTickets: readonly MyTicket[]
      pendingWork: number | null
      // Whether the pending press waits for the turn to end or has been sent.
      pendingPhase: 'queued' | 'starting' | null
      // The press held for the running turn, kept in host state so a plugin reload does not lose it: `load` is the
      // module load that owns it, taken over by a compare-and-set claim; `isTaken` marks a press its owner is sending or cancelling; null: none held. `latest` rides with `update`.
      heldPress: { load: string; id: number; verb: 'work' | 'resume' | 'update'; number: number; latest?: string; isTaken?: boolean } | null
      // The newer trailhead the update-check cache reports (null: none), for the panel's update button.
      updateAvailable: { latest: string } | null
      // The version whose update the panel asked for: the note says a reload or restart is needed.
      // `load` is the id of the module load that sent it: a reload keeps the atom, and the note is only that load's.
      updateSent: { latest: string; load: string } | null
      paneAutoOpened: boolean
      // The repo the pane and band read from; null until a GitHub working copy was seen.
      repoPin: RepoPin | null
      // The autonomous run found beside the main checkout (null: none), its scope counts, and the Esc/compaction flag.
      autoRun: AutoRun | null
      runCounts: RunCounts | null
      autoInterrupted: boolean
    }
  }
}
