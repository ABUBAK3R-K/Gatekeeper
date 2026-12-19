import { DatabaseSync } from 'node:sqlite'
import { ProjectPolicyState } from '../apps/gateway/src/policy-state.ts'

export function testNamespace() {
  const objects = new Map()
  return {
    idFromName: name => name,
    get(id) {
      if (!objects.has(id)) {
        const db = new DatabaseSync(':memory:')
        objects.set(id,{db,object:new ProjectPolicyState({storage:storage(db)})})
      }
      return objects.get(id).object
    },
    close() { for (const {db} of objects.values()) db.close() },
  }
}

// Exercise the production SQL and synchronous transaction boundary through Node SQLite.
export function storage(db) {
  return {
    sql: { exec(query,...values) {
      const rows = db.prepare(query).all(...values)
      return {toArray: () => rows}
    } },
    transactionSync(fn) {
      db.exec('BEGIN IMMEDIATE')
      try { const result = fn(); db.exec('COMMIT'); return result }
      catch (error) { db.exec('ROLLBACK'); throw error }
    },
  }
}
