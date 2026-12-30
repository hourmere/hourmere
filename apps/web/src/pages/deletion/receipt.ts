import { createContext, type RefObject, useContext } from 'react'
import type { operations } from '../../api/schema.d.ts'

export type Receipt =
  operations['requestAccountDeletion']['responses'][200]['content']['application/json']
export type Status =
  operations['getAccountDeletionStatus']['responses'][200]['content']['application/json']
export type Handoff = { userId: string | null; value: Receipt }

// Receipts grant private status access. Carry them across the session change in memory only.
export const ReceiptContext = createContext<RefObject<Handoff | null> | null>(null)
export function useReceipt() {
  const ref = useContext(ReceiptContext)
  if (!ref) throw new Error('Missing session provider')
  return ref
}
