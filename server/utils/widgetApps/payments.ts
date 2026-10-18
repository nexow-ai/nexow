// Shared shapes and constants for the `_wa/wallet/*` routes (intent + verify).
// Kept out of the route files so neither route imports the other's handler.

/** USDC base units per token (6 decimals). */
export const USDC_BASE = 1_000_000
/** Largest single intent. A widget sells access or tips; it does not settle invoices. */
export const INTENT_MAX_USDC = 10_000

export type PaymentStatus = 'pending' | 'verified' | 'rejected'

/** `widget_app_payments` — see supabase/migrations/0166_widget_apps.sql. */
export interface PaymentRow {
  id: string
  deployment_id: string
  payer_id: string | null
  to_wallet: string
  amount_base: number
  signature: string | null
  slot: number | null
  status: PaymentStatus
  reason: string | null
  verified_at: string | null
}

export type PaymentInsert = Pick<PaymentRow, 'deployment_id' | 'payer_id' | 'to_wallet' | 'amount_base' | 'status'>
