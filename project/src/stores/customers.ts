import { defineStore } from 'pinia'
import { trackLoading } from '@/stores/loading'
import { startLiveCollection, upsertFirst } from '@/utils/liveCollection'
import { ref } from 'vue'
import { customerRepository, sanitizeCustomer } from '@/repositories/customerRepository'

export type ContactEntityType = 'corporate' | 'individual'
export type ContactOffice = 'hq' | 'branch'
export type BankAccountType = 'savings' | 'current'

export interface CustomerRecord {
  /** id เอกสารใน Firestore — เพิ่มเข้ามาเป็น Phase 1 ของการย้ายจาก localStorage ไป Firestore (ดู repositories/customerRepository.ts)
   *  ไม่มีค่าตอนที่ยังไม่ได้บันทึกจริง (เช่น record ว่างจาก emptyCustomer) */
  id?: string
  /** รหัสผู้ติดต่อ ใช้แสดงในสมุดรายชื่อ และใช้เป็นส่วนหนึ่งของเลข PO ที่ระบบแนะนำอัตโนมัติตอนสร้างงาน */
  code: string
  entityType: ContactEntityType
  isCustomer: boolean
  isVendor: boolean
  /** เครดิต (วัน) สำหรับติดตามการวางบิล/ครบกำหนดชำระ */
  creditDays: number
  name: string
  taxId: string
  office: ContactOffice
  branchName: string
  address: string
  zipCode: string
  contact: string
  email: string
  phone: string
  bankName: string
  bankAccountName: string
  bankAccountNumber: string
  note: string
  /** สีประจำลูกค้า (hex เช่น "#3b82f6") ใช้แยกลูกค้าด้วยสายตาในหน้าสร้างงาน/Booking List — ไม่มีค่า = ยังไม่ได้ตั้งสี */
  color?: string
}

export const useCustomerStore = defineStore('customers', () => {
  const customers = ref<CustomerRecord[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  /** ไม่ auto-reseed ข้อมูลตัวอย่าง (mock) เข้า Firestore อีกต่อไป — ถ้า collection ว่าง แปลว่าว่างจริง (ล้าง mock
   *  data ทิ้งโดยตั้งใจ) ไม่ใช่ "ยังไม่เคย migrate" ต้องให้ผู้ใช้กรอกลูกค้าจริงเองผ่านหน้า สมุดรายชื่อ > ลูกค้า/คู่ค้า */
  /** realtime: แสดงจากแคชในเครื่องทันที แล้ว sync อัตโนมัติเมื่อเครื่องอื่นแก้ไข (เดิม getAll ครั้งเดียว ต้องรอเซิร์ฟเวอร์ทุกครั้ง) */
  function fetchCustomers() {
    return startLiveCollection({
      subscribe: customerRepository.subscribe,
      apply: (list) => {
        customers.value = list
      },
      loading,
      error,
      errorMessage: 'โหลดข้อมูลลูกค้าจาก Firestore ไม่สำเร็จ',
    })
  }

  trackLoading(fetchCustomers())

  const emptyCustomer = (name: string): CustomerRecord => ({
    code: '',
    entityType: 'corporate',
    isCustomer: true,
    isVendor: false,
    creditDays: 0,
    name,
    taxId: '-',
    office: 'hq',
    branchName: '',
    address: '-',
    zipCode: '',
    contact: '',
    email: '',
    phone: '',
    bankName: '',
    bankAccountName: '',
    bankAccountNumber: '',
    note: '',
  })

  /** หาข้อมูลลูกค้าจากชื่อ ใช้แสดงที่อยู่/เลขผู้เสียภาษีบนเอกสาร ถ้าไม่พบในสมุดรายชื่อจะคืนค่าว่างแทน */
  const lookupCustomer = (name: string): CustomerRecord =>
    customers.value.find((c) => c.name === name) || emptyCustomer(name)

  /** หาข้อมูลลูกค้าจากชื่อเต็ม แบบไม่สนตัวพิมพ์เล็ก-ใหญ่/ช่องว่างหัวท้าย คืน undefined ถ้าไม่พบ (ต่างจาก lookupCustomer
   *  ที่คืน emptyCustomer เสมอ) — ใช้แสดง "รหัสผู้ติดต่อ" (ชื่อย่อ) + สีประจำลูกค้าแทนชื่อเต็มในหน้า list ต่างๆ กันไม่ให้
   *  ชนกับ lookupCustomer ที่ผูกพฤติกรรมเดิมไว้แล้วในหลายจุด */
  const findByName = (name: string): CustomerRecord | undefined => {
    const norm = name.trim().toLowerCase()
    if (!norm) return undefined
    return customers.value.find((c) => c.name.trim().toLowerCase() === norm)
  }

  /**
   * แนะนำเลขที่ PO จากรหัสลูกค้าในสมุดรายชื่อ: PO-{รหัสลูกค้า}-{วันที่ พ.ศ.}-{ลำดับงานของลูกค้านั้นในวันนี้}
   * คืนค่าว่างถ้าไม่พบลูกค้า หรือลูกค้ายังไม่ได้ตั้งรหัสผู้ติดต่อไว้
   */
  const suggestPoNumber = (customerName: string, todaysJobCountForCustomer: number): string => {
    const customer = customers.value.find((c) => c.name === customerName)
    if (!customer || !customer.code) return ''
    const now = new Date()
    const buddhistYear = now.getFullYear() + 543
    const dateStr = `${buddhistYear}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
    const seq = String(todaysJobCountForCustomer + 1).padStart(2, '0')
    return `PO-${customer.code}-${dateStr}-${seq}`
  }

  async function createCustomer(data: Omit<CustomerRecord, 'id'>) {
    const clean = sanitizeCustomer(data)
    const id = await customerRepository.create(clean)
    upsertFirst(customers.value, { ...clean, id })
  }

  async function updateCustomer(id: string, data: Omit<CustomerRecord, 'id'>) {
    const clean = sanitizeCustomer(data)
    await customerRepository.update(id, clean)
    const index = customers.value.findIndex((c) => c.id === id)
    if (index !== -1) customers.value[index] = { ...clean, id }
  }

  async function deleteCustomer(id: string) {
    await customerRepository.delete(id)
    customers.value = customers.value.filter((c) => c.id !== id)
  }

  return { customers, loading, error, lookupCustomer, findByName, suggestPoNumber, createCustomer, updateCustomer, deleteCustomer, sanitizeCustomer }
})
