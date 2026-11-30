import { watch, type Ref } from 'vue'
import { useAuthStore } from '@/stores/auth'

type Unsubscribe = () => void

export interface LiveCollectionOptions<T> {
  /** เปิด realtime listener (onSnapshot) — คืนฟังก์ชันปิด */
  subscribe: (onData: (list: T[]) => void, onError: (err: any) => void) => Unsubscribe
  /** นำรายการล่าสุดไปใส่ใน state ของ store */
  apply: (list: T[]) => void
  loading: Ref<boolean>
  error: Ref<string | null>
  errorMessage: string
}

/**
 * ข้อมูลหลักแบบ "แสดงจากเครื่องทันที แล้ว sync อัตโนมัติ" — ใช้ onSnapshot แทน getDocs ครั้งเดียว:
 * - snapshot แรกมาจากแคช IndexedDB ในเครื่อง (persistentLocalCache) ทันทีถ้าเคยโหลดแล้ว ไม่ต้องรอเซิร์ฟเวอร์
 *   (getDocs ตอนออนไลน์จะรอเซิร์ฟเวอร์ตอบทุกครั้ง)
 * - เครื่องอื่นเพิ่ม/แก้/ลบ → รายการในเครื่องนี้อัปเดตเองโดยไม่ต้องรีเฟรช
 * - ล็อกอิน/สลับบัญชีหลัง store ถูกสร้าง → เปิด listener ใหม่ตามสิทธิ์บัญชีปัจจุบัน (ออกจากระบบ = ปิด listener เงียบๆ)
 * resolve ครั้งแรกที่ได้ข้อมูลหรือ error (ไม่ reject — error อยู่ใน error ref)
 */
export function startLiveCollection<T>(o: LiveCollectionOptions<T>): Promise<void> {
  let unsubscribe: Unsubscribe | null = null
  let seq = 0

  const stop = () => {
    seq++
    unsubscribe?.()
    unsubscribe = null
  }

  const start = () =>
    new Promise<void>((resolve) => {
      stop()
      const mine = seq
      o.loading.value = true
      o.error.value = null
      let settled = false
      const settle = () => {
        if (settled) return
        settled = true
        if (mine === seq) o.loading.value = false
        resolve()
      }
      const unsub = o.subscribe(
        (list) => {
          if (mine === seq) {
            o.error.value = null
            o.apply(list)
          }
          settle()
        },
        (err) => {
          if (mine === seq) o.error.value = err?.message || o.errorMessage
          settle()
        }
      )
      if (mine === seq) unsubscribe = unsub
      else unsub()
    })

  const authStore = useAuthStore()
  watch(
    () => authStore.currentUser?.id ?? '',
    (now, before) => {
      if (now === before) return
      if (now) start()
      else stop()
    }
  )

  return start()
}

/** เพิ่มรายการที่เพิ่งสร้างไว้บนสุด — ถ้า listener ใส่รายการนี้มาก่อนแล้ว (Firestore แจ้งการเขียนในเครื่องทันที
 *  ก่อน addDoc จะ resolve) ให้แทนที่ตัวเดิมแทน ไม่งั้นรายการจะซ้ำ 2 แถว */
export function upsertFirst<T extends { id?: string }>(list: T[], item: T): void {
  const idx = item.id ? list.findIndex((x) => x.id === item.id) : -1
  if (idx === -1) list.unshift(item)
  else list[idx] = item
}
