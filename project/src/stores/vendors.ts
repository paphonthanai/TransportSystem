import { defineStore } from 'pinia'
import { trackLoading } from '@/stores/loading'
import { startLiveCollection, upsertFirst } from '@/utils/liveCollection'
import { ref } from 'vue'
import { vendorRepository, sanitizeVendor } from '@/repositories/vendorRepository'

export interface VendorRecord {
  id?: string
  name: string
  category: string
  contact: string
  phone: string
}

export const useVendorStore = defineStore('vendors', () => {
  const vendors = ref<VendorRecord[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  /** realtime: แสดงจากแคชในเครื่องทันที แล้ว sync อัตโนมัติเมื่อเครื่องอื่นแก้ไข (เดิม getAll ครั้งเดียว ต้องรอเซิร์ฟเวอร์ทุกครั้ง) */
  function fetchVendors() {
    return startLiveCollection({
      subscribe: vendorRepository.subscribe,
      apply: (list) => {
        vendors.value = list
      },
      loading,
      error,
      errorMessage: 'โหลดข้อมูลผู้จำหน่ายจาก Firestore ไม่สำเร็จ',
    })
  }

  trackLoading(fetchVendors())

  async function createVendor(data: Omit<VendorRecord, 'id'>) {
    const clean = sanitizeVendor(data)
    const id = await vendorRepository.create(clean)
    upsertFirst(vendors.value, { ...clean, id })
  }

  return { vendors, loading, error, createVendor }
})
