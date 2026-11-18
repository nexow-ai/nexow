// Baileys auth state kept in Postgres instead of files (LexDictum's approach): the
// container has no durable disk, and the keys must survive a rollout.

import type { SupabaseClient } from '@supabase/supabase-js'
import { BufferJSON, initAuthCreds, proto } from 'baileys'
import type { AuthenticationCreds, SignalDataTypeMap } from 'baileys'

const toJson = (value: unknown) => JSON.parse(JSON.stringify(value, BufferJSON.replacer))
const fromJson = <T>(value: unknown): T => JSON.parse(JSON.stringify(value), BufferJSON.reviver)
export const chunks = <T>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))

export async function dbAuthState(db: SupabaseClient, userId: string) {
  const { data: saved } = await db.from('whatsapp_web_keys').select('value').eq('user_id', userId).eq('type', 'creds').eq('id', 'creds').maybeSingle()
  const creds: AuthenticationCreds = saved ? fromJson(saved.value) : initAuthCreds()

  const keys = {
    get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
      const found: { [id: string]: SignalDataTypeMap[T] } = {}
      // A history sync asks for hundreds of keys at once: keep each request URL short.
      for (const part of chunks(ids, 100)) {
        const { data, error } = await db.from('whatsapp_web_keys').select('id, value').eq('user_id', userId).eq('type', type).in('id', part)
        if (error) throw new Error(error.message)
        for (const row of data ?? []) {
          const value = fromJson<SignalDataTypeMap[T]>(row.value)
          found[row.id] = type === 'app-state-sync-key'
            ? proto.Message.AppStateSyncKeyData.fromObject(value as object) as unknown as SignalDataTypeMap[T]
            : value
        }
      }
      return found
    },
    set: async (data: { [T in keyof SignalDataTypeMap]?: { [id: string]: SignalDataTypeMap[T] | null } }) => {
      for (const [type, entries] of Object.entries(data)) {
        const upserts = Object.entries(entries ?? {}).filter(([, v]) => v).map(([id, value]) => ({ user_id: userId, type, id, value: toJson(value) }))
        const removed = Object.entries(entries ?? {}).filter(([, v]) => !v).map(([id]) => id)
        for (const part of chunks(upserts, 500)) {
          const { error } = await db.from('whatsapp_web_keys').upsert(part)
          if (error) throw new Error(error.message)
        }
        for (const part of chunks(removed, 100)) await db.from('whatsapp_web_keys').delete().eq('user_id', userId).eq('type', type).in('id', part)
      }
    }
  }
  const saveCreds = async () => {
    await db.from('whatsapp_web_keys').upsert({ user_id: userId, type: 'creds', id: 'creds', value: toJson(creds) })
  }
  return { creds, keys, saveCreds }
}
