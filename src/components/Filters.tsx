'use client'

import { ReactNode, useState } from 'react'
import { useLang } from '@/lib/LanguageContext'
import { CATEGORIES, Category, Filters as State, NO_FILTERS, Result, toggle } from '@/lib/searchFilter'

interface Props {
  filters: State
  counts: Result['counts']
  label: (c: Category, value: string) => string
  onChange: (next: State) => void
}

const SHORT = 8 // so viele Werte stehen da, bevor man «Alle» aufklappt

export function FilterPanel({ filters, counts, label, onChange }: Props) {
  const { t } = useLang()
  return (
    <>
      {CATEGORIES.map((c) => (
        <Section key={c} category={c} title={t.searchCategories[c]} filters={filters} counts={counts[c]} label={label} onChange={onChange}>
          {c === 'year' && (
            <div className="f-dates">
              {(['from', 'to'] as const).map((k) => (
                <label key={k}>
                  {k === 'from' ? t.searchFrom : t.searchTo}
                  <input type="date" value={filters[k]} onChange={(e) => onChange({ ...filters, [k]: e.target.value })} />
                </label>
              ))}
            </div>
          )}
        </Section>
      ))}
    </>
  )
}

function Section({ category: c, title, filters, counts, label, onChange, children }: Omit<Props, 'counts'> & { category: Category; title: string; counts: Map<string, number>; children?: ReactNode }) {
  const { t } = useLang()
  const [open, setOpen] = useState(false)
  const [find, setFind] = useState('')
  const picked = filters.picked[c] || []
  // Eine einzige Art, ein einziger Name oder nur «Unbewertet» lässt keine Wahl. Die Datumsfelder bleiben immer stehen.
  if ((counts.size === 0 && !children) || (counts.size === 1 && picked.length === 0 && ['type', 'by', 'level'].includes(c))) return null

  const list = Array.from(counts, ([value, n]) => ({ value, n, text: label(c, value) }))
  if (c === 'level' || c === 'year') list.sort((a, b) => b.value.localeCompare(a.value))
  else list.sort((a, b) => b.n - a.n || a.text.localeCompare(b.text))
  const needle = find.trim().toLowerCase()
  const matching = needle ? list.filter((v) => v.text.toLowerCase().includes(needle)) : list
  const long = list.length > SHORT + 2
  const shown = !long || open || needle ? matching.slice(0, 200) : list.filter((v, i) => i < SHORT || picked.includes(v.value))

  return (
    <section className="f-section" aria-label={title}>
      <h2>{title}</h2>
      {children}
      {long && list.length > 15 && (
        <input className="f-find" type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder={t.searchFind(title)} aria-label={t.searchFind(title)} />
      )}
      <div className="f-values">
        {shown.map((v) => (
          <button key={v.value} className="f-pill" aria-pressed={picked.includes(v.value)} onClick={() => onChange(toggle(filters, c, v.value))}>
            <span className="f-text">{v.text}</span> <span className="n">{v.n}</span>
          </button>
        ))}
        {needle && matching.length === 0 && <span className="f-none">{t.searchNothing}</span>}
        {long && !needle && (
          <button className="f-more" onClick={() => setOpen(!open)}>
            {open ? t.searchLess : t.searchMore(list.length)}
          </button>
        )}
      </div>
    </section>
  )
}

/** Die gewählten Filter als Knöpfe zum Entfernen. */
export function ActiveFilters({ filters, label, onChange }: Omit<Props, 'counts'>) {
  const { t, lang } = useLang()
  const items: { key: string; text: string; next: State }[] = []
  if (filters.text) items.push({ key: 'text', text: `«${filters.text}»`, next: { ...filters, text: '' } })
  for (const c of CATEGORIES) for (const v of filters.picked[c] || []) items.push({ key: `${c}:${v}`, text: label(c, v), next: toggle(filters, c, v) })
  const day = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString(lang === 'de' ? 'de-CH' : 'en-GB')
  if (filters.from) items.push({ key: 'from', text: `${t.searchFrom} ${day(filters.from)}`, next: { ...filters, from: '' } })
  if (filters.to) items.push({ key: 'to', text: `${t.searchTo} ${day(filters.to)}`, next: { ...filters, to: '' } })
  if (items.length === 0) return null
  return (
    <div className="f-active">
      {items.map((i) => (
        <button key={i.key} className="f-pill" aria-label={t.searchRemove(i.text)} aria-pressed onClick={() => onChange(i.next)}>
          <span className="f-text">{i.text}</span> <span aria-hidden="true">×</span>
        </button>
      ))}
      <button className="f-more" onClick={() => onChange(NO_FILTERS)}>
        {t.searchReset}
      </button>
    </div>
  )
}
