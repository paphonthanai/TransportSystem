import { describe, it, expect, vi } from 'vitest'
import { nextTick, reactive, ref } from 'vue'

const auth = reactive<{ currentUser: { id: string } | null }>({ currentUser: { id: 'u1' } })
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))

import { startLiveCollection, upsertFirst } from './liveCollection'

type Item = { id?: string; name: string }

function fakeSource() {
  const listeners: { onData: (l: Item[]) => void; onError: (e: any) => void; closed: boolean }[] = []
  const subscribe = (onData: (l: Item[]) => void, onError: (e: any) => void) => {
    const l = { onData, onError, closed: false }
    listeners.push(l)
    return () => {
      l.closed = true
    }
  }
  return { listeners, subscribe }
}

describe('startLiveCollection', () => {
  it('snapshot แรก = โหลดเสร็จ, snapshot ถัดไป (เครื่องอื่นแก้) อัปเดตรายการเอง', async () => {
    const src = fakeSource()
    const list = ref<Item[]>([])
    const loading = ref(false)
    const error = ref<string | null>(null)
    const done = startLiveCollection({ subscribe: src.subscribe, apply: (l) => (list.value = l), loading, error, errorMessage: 'x' })
    expect(loading.value).toBe(true)
    src.listeners[0].onData([{ id: 'a', name: 'A' }])
    await done
    expect(loading.value).toBe(false)
    expect(list.value).toEqual([{ id: 'a', name: 'A' }])
    src.listeners[0].onData([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }])
    expect(list.value).toHaveLength(2)
  })

  it('error ไม่ทำให้ promise reject แต่ใส่ข้อความใน error', async () => {
    const src = fakeSource()
    const error = ref<string | null>(null)
    const done = startLiveCollection({ subscribe: src.subscribe, apply: () => {}, loading: ref(false), error, errorMessage: 'โหลดไม่สำเร็จ' })
    src.listeners[0].onError({})
    await done
    expect(error.value).toBe('โหลดไม่สำเร็จ')
  })

  it('ออกจากระบบ = ปิด listener, ล็อกอินบัญชีใหม่ = เปิด listener ใหม่ (ผลจาก listener เก่าถูกเมิน)', async () => {
    auth.currentUser = { id: 'u1' }
    const src = fakeSource()
    const list = ref<Item[]>([])
    startLiveCollection({ subscribe: src.subscribe, apply: (l) => (list.value = l), loading: ref(false), error: ref(null), errorMessage: 'x' })
    auth.currentUser = null
    await nextTick()
    expect(src.listeners[0].closed).toBe(true)
    auth.currentUser = { id: 'u2' }
    await nextTick()
    expect(src.listeners).toHaveLength(2)
    src.listeners[0].onData([{ id: 'old', name: 'old' }])
    src.listeners[1].onData([{ id: 'new', name: 'new' }])
    expect(list.value).toEqual([{ id: 'new', name: 'new' }])
  })
})

describe('upsertFirst', () => {
  it('ยังไม่มี = เพิ่มบนสุด, listener ใส่มาก่อนแล้ว = แทนที่ ไม่ซ้ำ', () => {
    const list: Item[] = [{ id: 'a', name: 'A' }]
    upsertFirst(list, { id: 'b', name: 'B' })
    expect(list.map((x) => x.id)).toEqual(['b', 'a'])
    upsertFirst(list, { id: 'b', name: 'B2' })
    expect(list).toHaveLength(2)
    expect(list[0].name).toBe('B2')
  })
})
