/**
 * DensityToggle - Segmented control for table row density
 *
 * Three visible options: Comfortable | Compact | Ultra
 * "micro" is a hidden power-user mode (mapped to Ultra in the UI).
 */

import React, { useState, useContext, useEffect, useRef } from 'react'
import { Rows3, ChevronDown, Check } from 'lucide-react'
import { DensityMode, TableContext } from '../../contexts/TableContext'
import { clsx } from 'clsx'

const VISIBLE_MODES: { value: DensityMode; label: string }[] = [
  { value: 'comfortable', label: 'Comfortable' },
  { value: 'compact', label: 'Compact' },
  { value: 'ultra', label: 'Ultra' },
]

interface DensityToggleProps {
  className?: string
}

// Hook that works with or without TableContext
function useDensityState() {
  const context = useContext(TableContext)

  // Standalone state (used when outside TableProvider)
  const [standaloneDensity, setStandaloneDensity] = useState<DensityMode>(() => {
    const saved = localStorage.getItem('table-density')
    return (saved as DensityMode) || 'compact'
  })

  // If we have context, use it
  if (context) {
    return {
      density: context.state.density,
      setDensity: context.setDensity
    }
  }

  // Standalone fallback
  const setDensity = (mode: DensityMode) => {
    setStandaloneDensity(mode)
    localStorage.setItem('table-density', mode)
    // Dispatch custom event (StorageEvent only works across tabs, not same window)
    window.dispatchEvent(new CustomEvent('density-change', { detail: { density: mode } }))
  }

  return {
    density: standaloneDensity,
    setDensity
  }
}

/**
 * One control, not three.
 *
 * The three density options were rendered as a permanently visible segmented
 * control in a toolbar that already stacked three bands above the first row
 * of data -- about 130px of chrome before the reader saw a single security.
 * Row height is a preference someone sets once and then leaves alone, so it
 * was spending standing space on a decision that is almost never revisited.
 *
 * It is now a menu: a single button showing the current setting, opening the
 * same three choices. Nothing is removed and no option is renamed -- the
 * keyboard shortcuts in `CommandPalette` still reach all three.
 */
export function DensityToggle({ className = '' }: DensityToggleProps) {
  const { density, setDensity } = useDensityState()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  // Map micro → ultra for display purposes
  const activeValue: DensityMode = density === 'micro' ? 'ultra' : density
  const activeLabel = VISIBLE_MODES.find(m => m.value === activeValue)?.label ?? 'Compact'

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={ref} className={clsx('relative', className)}>
      <button
        onClick={() => setOpen(o => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        /* The current setting IS the label, so the menu does not have to be
           opened to find out what the rows are doing. */
        title={`Row height: ${activeLabel}`}
        className="flex items-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium text-gray-600 transition-colors hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
      >
        <Rows3 className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">{activeLabel}</span>
        <ChevronDown className="h-3 w-3 opacity-60" />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 z-50 mt-1 w-36 rounded-md border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-800"
        >
          <p className="px-2.5 pb-1 pt-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-gray-400">
            Row height
          </p>
          {VISIBLE_MODES.map(mode => (
            <button
              key={mode.value}
              role="menuitemradio"
              aria-checked={activeValue === mode.value}
              onClick={() => { setDensity(mode.value); setOpen(false) }}
              className={clsx(
                'flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[11.5px]',
                activeValue === mode.value
                  ? 'font-semibold text-blue-700 dark:text-blue-300'
                  : 'text-gray-700 hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-gray-700',
              )}
            >
              {mode.label}
              {activeValue === mode.value && <Check className="h-3.5 w-3.5" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Inline density toggle - kept for backwards compatibility
 */
export function DensityToggleInline({ className = '' }: DensityToggleProps) {
  return <DensityToggle className={className} />
}

export default DensityToggle
