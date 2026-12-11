import { describe, expect, it } from 'vitest'
import type { DatabaseSchema, SchemaColumn, SchemaTable } from '../api/types'
import { plural, singular, suggestQuestions } from './suggestQuestions'

const col = (name: string, category: SchemaColumn['category'], isPrimaryKey = false): SchemaColumn => ({
  name,
  category,
  isPrimaryKey,
})
const table = (name: string, rows: number, columns: SchemaColumn[]): SchemaTable => ({
  name,
  kind: 'table',
  estimatedRows: rows,
  columns,
})

/** The bookstore demo database (server/db/setup/bookstore-demo.sql). */
const bookstore: DatabaseSchema = {
  schemaName: 'public',
  tables: {
    authors: table('authors', 40, [col('author_id', 'number', true), col('name', 'text'), col('country', 'text')]),
    books: table('books', 300, [
      col('book_id', 'number', true),
      col('title', 'text'),
      col('author_id', 'number'),
      col('genre', 'text'),
      col('price', 'number'),
      col('published_year', 'number'),
    ]),
    customers: table('customers', 500, [col('customer_id', 'number', true), col('name', 'text'), col('city', 'text'), col('signed_up', 'datetime')]),
    orders: table('orders', 6000, [
      col('order_id', 'number', true),
      col('customer_id', 'number'),
      col('ordered_at', 'datetime'),
      col('status', 'text'),
    ]),
    order_items: table('order_items', 15000, [col('order_id', 'number'), col('book_id', 'number'), col('quantity', 'number'), col('unit_price', 'number')]),
  },
  relationships: [
    { fromTable: 'books', toTable: 'authors' },
    { fromTable: 'orders', toTable: 'customers' },
    { fromTable: 'order_items', toTable: 'orders' },
    { fromTable: 'order_items', toTable: 'books' },
  ],
}

describe('singular / plural', () => {
  it.each([
    ['authors', 'author'],
    ['categories', 'category'],
    ['addresses', 'address'],
    ['status', 'status'],
  ])('singular(%s) = %s', (word, expected) => expect(singular(word)).toBe(expected))

  it.each([
    ['book', 'books'],
    ['orders', 'orders'],
    ['category', 'categories'],
    ['box', 'boxes'],
  ])('plural(%s) = %s', (word, expected) => expect(plural(word)).toBe(expected))
})

describe('suggestQuestions', () => {
  const questions = suggestQuestions(bookstore)

  it('builds varied questions from the real tables', () => {
    expect(questions).toEqual(
      expect.arrayContaining([
        'How many orders per month?',
        'How many order items per book?', // biggest table first: order_items → books (has a title)
        'How many orders per customer?',
        'How many orders are there in each status?',
        'What is the average quantity of order items?',
      ]),
    )
  })

  it('leads with one question of each kind', () => {
    expect(questions.slice(0, 4).map((q) => q.split(' ').slice(0, 3).join(' '))).toEqual([
      'How many orders', // date
      'How many order', // foreign key to a named table (order items per book)
      'How many orders', // category column
      'What is the', // measure
    ])
  })

  it('caps the list and never repeats', () => {
    expect(questions.length).toBeLessThanOrEqual(6)
    expect(new Set(questions).size).toBe(questions.length)
  })

  it('ignores ids and update timestamps', () => {
    const s = suggestQuestions({
      schemaName: 'public',
      tables: {
        things: table('things', 10, [col('thing_id', 'number', true), col('last_update', 'datetime'), col('owner_id', 'number')]),
      },
      relationships: [],
    })
    expect(s).toEqual(['How many things are there?'])
  })

  it('handles an empty schema', () => {
    expect(suggestQuestions({ schemaName: 'public', tables: {}, relationships: [] })).toEqual([])
  })
})
