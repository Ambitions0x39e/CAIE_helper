/** The sittings on record, one copy for the whole app. */
import { useEffect, useSyncExternalStore } from 'react'
import { notify } from '../ui/Toast'
import { api } from './bridge'
import type { Sitting } from './types'

let list: Sitting[] | null = null
/** The last load failed, so `list` is missing or out of date. */
let failed = false
/** Loads can land out of order; only the newest one counts. */
let latest = 0
const listeners = new Set<() => void>()

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const snapshot = () => list

/** Never rejects. A table that cannot be read keeps the last good list, and is
 * said once until a load succeeds again. */
export async function reloadSittings(): Promise<void> {
  const mine = ++latest
  try {
    const next = await (await api()).sittings()
    if (mine !== latest) return
    list = next
    failed = false
    for (const l of listeners) l()
  } catch (err) {
    if (mine !== latest) return
    if (!failed) notify('bad', `读不了成绩：${err instanceof Error ? err.message : err}`)
    failed = true
    for (const l of listeners) l()
  }
}

/** Null until they arrive. */
export function useSittings(): Sitting[] | null {
  useEffect(() => {
    if (list === null || failed) void reloadSittings()
  }, [])
  return useSyncExternalStore(subscribe, snapshot)
}

/** Whether the last load failed: a null list is then not on its way. */
export function useSittingsFailed(): boolean {
  return useSyncExternalStore(subscribe, () => failed)
}
