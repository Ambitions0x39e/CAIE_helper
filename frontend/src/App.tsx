import { useEffect, useState } from 'react'
import { Download, House, LayoutGrid, Pencil, Settings, Target } from 'lucide-react'
import { BRIDGE_ABSENT, bridge } from './lib/bridge'
import { COMMANDS, type Intent } from './lib/commands'
import { paperIdIn } from './lib/papers'
import { SittingHost, closeSitting, openScoreForm } from './sitting/host'
import { DownloadTab } from './tabs/download'
import { ManageTab } from './tabs/manage'
import { MarkTab } from './tabs/mark'
import { OverviewTab } from './tabs/overview'
import { PracticeTab } from './tabs/practice'
import { SettingsTab } from './tabs/settings'
import { CommandPalette } from './ui/CommandPalette'
import { OVERLAY_ROOT } from './ui/Overlay'
import { PdfPreviewHost, closePreview, openPreview } from './ui/PdfPreview'
import { PushTrack } from './ui/PushTrack'
import { ToastHost } from './ui/Toast'

const TABS = [
  { id: 'overview', label: '总览', Icon: House },
  { id: 'download', label: '下载', Icon: Download },
  { id: 'manage', label: '管理', Icon: LayoutGrid },
  { id: 'practice', label: '练习', Icon: Target },
  { id: 'mark', label: '批改', Icon: Pencil },
  { id: 'settings', label: '设置', Icon: Settings },
] as const

type TabId = (typeof TABS)[number]['id']

declare global {
  interface Window {
    __cieMenu?: (id: string) => void
  }
}

export default function App() {
  const [tab, setTab] = useState<TabId>('overview')
  const [dir, setDir] = useState(1)
  const [connected, setConnected] = useState<boolean | null>(null)
  const [palette, setPalette] = useState(false)
  /** What the palette last asked for. Handed to the destination tab as a prop
   * rather than broadcast: `PushTrack` keys on the step, so switching tabs
   * unmounts one and mounts the other, and an event would have been sent
   * before anyone was listening. Cleared once the tab has acted on it, so the
   * same command works twice in a row. */
  const [intent, setIntent] = useState<Intent | null>(null)

  const index = TABS.findIndex((t) => t.id === tab)

  const go = (id: TabId) => {
    // Both cover the content area, so a tab switched under them would look
    // like the click did nothing.
    closePreview()
    closeSitting()
    setDir(TABS.findIndex((t) => t.id === id) > index ? 1 : -1)
    setTab(id)
  }

  const run = (next: Intent) => {
    if (next.open !== undefined) {
      openPreview(next.open, 'qp')
      return
    }
    if (next.form === 'score') {
      // The palette hands over whatever digits were typed; only a whole paper
      // id goes into the form.
      openScoreForm(paperIdIn(next.param ?? ''))
      return
    }
    if (next.tab !== undefined) go(next.tab)
    // A bare tab switch has nothing for the tab to act on, so it leaves no
    // intent behind to go stale.
    const detailed =
      next.view !== undefined ||
      next.sub !== undefined ||
      next.param !== undefined ||
      next.practice !== undefined
    setIntent(detailed ? next : null)
  }

  const consumed = () => setIntent(null)

  // Resolved once at mount rather than per call: every tab loads on mount, and
  // the bridge is either there for all of them or none.
  useEffect(() => {
    bridge().then((api) => setConnected(api !== null))
  }, [])

  // F5 / Ctrl+R reload and Ctrl+F find are browser behaviours, not app ones.
  // Ctrl+K is ours, and it opens from anywhere — including from inside the
  // palette, where it is a no-op rather than a second dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'f'))) {
        e.preventDefault()
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault()
        setPalette(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // The macOS menu bar (`app_web/mac_menu.py`) names a command by its id.
  // Re-bound every render: `run` closes over the current tab.
  useEffect(() => {
    window.__cieMenu = (id) => {
      if (id === 'palette') setPalette(true)
      const command = COMMANDS.find((c) => c.id === id)
      if (command) run(command.intent)
    }
  })

  return (
    // The nav is fixed and the main column scrolls on its own. A page-level
    // scroll would carry the nav off the top — it is chrome, it stays put.
    <div className="flex h-screen overflow-hidden bg-chrome text-body text-ink">
      {/* One entry is one square: icon and label are a single group, centred
          together. 设置 sits at the far end — it is the app's own settings,
          not one more destination alongside the others. */}
      <nav className="flex shrink-0 flex-col items-center gap-2 border-r border-hairline px-2.5 pt-[calc(var(--titlebar)+0.75rem)] pb-3">
        {TABS.map((t, i) => (
          <button
            key={t.id}
            onClick={() => go(t.id)}
            aria-current={t.id === tab}
            className={`flex size-16 flex-col items-center justify-center gap-1 rounded-[14px]
                        border transition-colors ${
                          t.id === tab
                            ? 'border-hairline bg-panel font-medium text-accent'
                            : 'border-transparent text-muted hover:text-ink'
                        } ${i === TABS.length - 1 ? 'mt-auto' : ''}`}
            style={{ transitionDuration: 'var(--dur-fast)' }}
          >
            <t.Icon className="size-6" aria-hidden />
            <span className="text-caption">{t.label}</span>
          </button>
        ))}
      </nav>

      {/* The scroll lives one level in so this element stays the size of the
          viewport, which is what an overlay pinned to `inset-0` needs to cover.
          Put the scroll here and an overlay would stretch to the content's full
          height instead. */}
      {/* The content region runs one step roomier than the chrome. Every
          spacing utility Tailwind emits is `calc(var(--spacing) * N)`, so
          redefining that one variable here scales every padding, gap and box
          inside — and the nav, which sits outside, keeps the size it has. */}
      <main
        className="relative min-w-0 flex-1 overflow-hidden bg-page pt-(--titlebar)"
        style={{ '--spacing': '0.275rem' } as React.CSSProperties}
      >
        <div className="h-full overflow-y-auto px-7 pb-6 pt-[max(0px,calc(var(--spacing)*6_-_var(--titlebar)))]">
          {connected === false && (
            <div className="mb-3 rounded-ui border border-hairline bg-panel px-3 py-2 text-caption text-warn">
              {BRIDGE_ABSENT}
            </div>
          )}

          <PushTrack step={index} dir={dir}>
            {tab === 'overview' ? (
              <OverviewTab navigate={run} />
            ) : tab === 'download' ? (
              <DownloadTab intent={intent} onConsumed={consumed} />
            ) : tab === 'manage' ? (
              <ManageTab intent={intent} onConsumed={consumed} navigate={run} />
            ) : tab === 'practice' ? (
              <PracticeTab intent={intent} onConsumed={consumed} navigate={run} />
            ) : tab === 'mark' ? (
              <MarkTab intent={intent} onConsumed={consumed} />
            ) : (
              <SettingsTab intent={intent} onConsumed={consumed} />
            )}
          </PushTrack>
        </div>
        <div id={OVERLAY_ROOT} className="pointer-events-none absolute inset-x-0 top-(--titlebar) bottom-0 z-10" />
      </main>

      <CommandPalette open={palette} onClose={() => setPalette(false)} onRun={run} />

      {/* Ahead of the preview, which opens over it. */}
      <SittingHost navigate={run} />
      <PdfPreviewHost />

      {/* One host for the whole app: what just happened is said in the same
          corner whichever tab said it. */}
      <ToastHost />
    </div>
  )
}
