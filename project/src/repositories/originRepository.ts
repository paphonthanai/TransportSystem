import { addDoc, collection, deleteDoc, doc, getDocs, onSnapshot, updateDoc } from 'firebase/firestore'
import { db } from '@/config/firebase'
import type { PickupOrigin } from '@/types'

const COLLECTION = 'origins'

export function sanitizeOrigin(data: Partial<PickupOrigin> & Record<string, unknown>): Omit<PickupOrigin, 'id'> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(data)) {
    if (key === 'id' || value === undefined) continue
    out[key] = value
  }
  return out as Omit<PickupOrigin, 'id'>
}

export const originRepository = {
  async getAll(): Promise<PickupOrigin[]> {
    const snapshot = await getDocs(collection(db, COLLECTION))
    return snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PickupOrigin, 'id'>) }))
  },

  /** realtime — store ใช้ตัวนี้แทน getAll(): snapshot แรกมาจากแคชในเครื่องทันที แล้วอัปเดตเองเมื่อเครื่องอื่นแก้ไข (ดู utils/liveCollection.ts) */
  subscribe(onData: (list: PickupOrigin[]) => void, onError: (err: any) => void) {
    return onSnapshot(collection(db, COLLECTION), (snapshot) => onData(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PickupOrigin, 'id'>) }))), onError)
  },

  async create(data: Omit<PickupOrigin, 'id'>): Promise<string> {
    const ref = await addDoc(collection(db, COLLECTION), sanitizeOrigin(data))
    return ref.id
  },

  async update(id: string, data: Partial<Omit<PickupOrigin, 'id'>>): Promise<void> {
    await updateDoc(doc(db, COLLECTION, id), sanitizeOrigin(data))
  },

  async delete(id: string): Promise<void> {
    await deleteDoc(doc(db, COLLECTION, id))
  },
}
