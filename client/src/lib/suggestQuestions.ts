import type { DatabaseSchema, SchemaColumn, SchemaTable } from '../api/types'

/*
 * Starter questions for a database we've never seen, built from its schema.
 * The curated examples only make sense for the sample database; for anything
 * else, these show the user what kinds of questions work, using THEIR tables:
 *
 *   enum column            → "How many books are there in each genre?"
 *   foreign key → name     → "How many books per author?"
 *   date column            → "How many orders per month?"
 *   numeric column         → "What is the average price of books?"
 *
 * Biggest tables first: they are usually the interesting ones.
 */

export const MAX_SUGGESTIONS = 6

const words = (name: string) => name.replace(/_/g, ' ').trim()

/** "authors" → "author", "categories" → "category". */
export function singular(noun: string): string {
  if (/(ss|us|is)$/i.test(noun)) return noun // status, address, analysis
  if (/ies$/i.test(noun) && noun.length > 4) return `${noun.slice(0, -3)}y`
  if (/(ses|xes|ches|shes)$/i.test(noun)) return noun.slice(0, -2)
  if (/[^s]s$/i.test(noun)) return noun.slice(0, -1)
  return noun
}

/** "book" → "books", already-plural table names stay as they are. */
export function plural(noun: string): string {
  if (/s$/i.test(noun)) return noun
  if (/[^aeiou]y$/i.test(noun)) return `${noun.slice(0, -1)}ies`
  if (/(x|z|ch|sh)$/i.test(noun)) return `${noun}es`
  return `${noun}s`
}

const isId = (c: SchemaColumn) => c.isPrimaryKey || c.name === 'id' || /_id$/.test(c.name)

/** A column that reads as a label: name, title... */
function labelColumn(table: SchemaTable): SchemaColumn | undefined {
  const text = table.columns.filter((c) => c.category === 'text' && !isId(c))
  return text.find((c) => /^(name|title|label|full_name|display_name)$/i.test(c.name)) ?? text.find((c) => /name|title/i.test(c.name))
}

/** Prefer created/ordered/date-like names for "per month" questions. */
function dateColumn(table: SchemaTable): SchemaColumn | undefined {
  const dates = table.columns.filter((c) => c.category === 'datetime' && !/^(last_)?update/i.test(c.name))
  return dates.find((c) => /(created|ordered|placed|paid|date|_at$|time)/i.test(c.name)) ?? dates[0]
}

function measureColumn(table: SchemaTable): SchemaColumn | undefined {
  const numbers = table.columns.filter((c) => c.category === 'number' && !isId(c))
  return numbers.find((c) => /(price|amount|total|cost|revenue|value|quantity|score|rating|length)/i.test(c.name)) ?? numbers[0]
}

export function suggestQuestions(schema: DatabaseSchema, max = MAX_SUGGESTIONS): string[] {
  const tables = Object.values(schema.tables)
    .filter((t) => t.kind === 'table')
    .sort((a, b) => b.estimatedRows - a.estimatedRows || a.name.localeCompare(b.name))

  const byName = new Map(tables.map((t) => [t.name, t]))
  const out: string[] = []
  const add = (q: string) => {
    if (!out.includes(q)) out.push(q)
  }

  // One question of each kind first, so the list shows variety; then more.
  const rounds: ((t: SchemaTable) => string | undefined)[] = [
    (t) => {
      const d = dateColumn(t)
      return d && `How many ${plural(words(t.name))} per month?`
    },
    (t) => {
      // foreign key from t to a table with a readable name
      const rel = schema.relationships.find((r) => r.fromTable === t.name && byName.get(r.toTable) && labelColumn(byName.get(r.toTable)!))
      return rel && `How many ${plural(words(t.name))} per ${singular(words(rel.toTable))}?`
    },
    (t) => {
      const e = t.columns.find((c) => c.category === 'text' && !isId(c) && /(status|type|genre|category|kind|rating|country|city|state)$/i.test(c.name))
      return e && `How many ${plural(words(t.name))} are there in each ${words(e.name)}?`
    },
    (t) => {
      const m = measureColumn(t)
      return m && `What is the average ${words(m.name)} of ${plural(words(t.name))}?`
    },
  ]

  for (const round of rounds) {
    for (const t of tables) {
      const q = round(t)
      if (q) {
        add(q)
        break // one per kind in the first pass
      }
    }
  }
  for (const round of rounds) {
    for (const t of tables) {
      if (out.length >= max) break
      const q = round(t)
      if (q) add(q)
    }
  }

  if (out.length === 0 && tables[0]) add(`How many ${plural(words(tables[0].name))} are there?`)
  return out.slice(0, max)
}
