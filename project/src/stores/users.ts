import { defineStore } from 'pinia'
import { trackLoading } from '@/stores/loading'
import { startLiveCollection, upsertFirst } from '@/utils/liveCollection'
import { ref } from 'vue'
import { userRepository } from '@/repositories/userRepository'

export type UserRole = 'ADMIN' | 'STAFF' | 'DISPATCHER' | 'DRIVER' | 'ACCOUNTING'

/**
 * โปรไฟล์ผู้ใช้ (ชื่อ/role/สถานะ) เก็บใน Firestore แยกจากบัญชี Firebase Auth (email/password) เอง — id ของเอกสาร
 * ในนี้ = Firebase Auth uid เสมอ ดู src/repositories/userRepository.ts และ src/stores/auth.ts (login จริงผ่าน
 * Firebase Auth, createStaffAccount สร้างทั้งบัญชี Auth + โปรไฟล์นี้พร้อมกัน)
 */
export interface UserProfile {
  id: string
  email: string
  name: string
  role: UserRole
  active: boolean
  /** สิทธิ์พิเศษ: กรอกค่าน้ำมัน (ลิตร) สำหรับอำเภอที่ยังไม่ได้ตั้งค่าไว้ล่วงหน้าได้ — ปกติ ADMIN ทั่วไปก็ทำไม่ได้ ต้องเปิดสิทธิ์นี้ให้เฉพาะบัญชีผู้จัดการเท่านั้น */
  canOverrideFuelRate?: boolean
  createdAt: string
  updatedAt: string
  /** id ของ DriverRecord (stores/drivers.ts) ที่บัญชีนี้คือ — มีความหมายเฉพาะ role DRIVER เท่านั้น ใช้จับคู่งานที่
   * จ่ายให้คนขับคนนี้ใน Driver App ด้วย id แทนการเทียบ name (free text ที่ admin พิมพ์ตอนสร้างบัญชี) กับ driverName */
  driverId?: string
  /** อีเมลจริงของผู้ใช้ (แอดมินกรอกไว้ ไม่บังคับ) ใช้ระบุตัวตน/ติดต่อ — แยกจาก email ที่ใช้ล็อกอิน (คนขับล็อกอินด้วยอีเมลภายใน
   *  d{รหัส}@drivers.internal + รหัส 6 หลัก แอดมินเปลี่ยนอีเมลล็อกอินของบัญชีอื่นจากเบราว์เซอร์ไม่ได้) ไม่มีผลกับการล็อกอิน */
  contactEmail?: string
}

export const useUserStore = defineStore('users', () => {
  const users = ref<UserProfile[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  /** realtime: แสดงจากแคชในเครื่องทันที แล้ว sync อัตโนมัติเมื่อเครื่องอื่นแก้ไข (เดิม getAll ครั้งเดียว ต้องรอเซิร์ฟเวอร์ทุกครั้ง) */
  function fetchUsers() {
    return startLiveCollection({
      subscribe: userRepository.subscribe,
      apply: (list) => {
        users.value = list
      },
      loading,
      error,
      errorMessage: 'โหลดข้อมูลผู้ใช้งานจาก Firestore ไม่สำเร็จ',
    })
  }

  trackLoading(fetchUsers())

  /** อัปเดตหลังจากสร้างบัญชี Firebase Auth สำเร็จแล้วเท่านั้น (ดู authStore.createStaffAccount) ไม่ได้สร้างบัญชี Auth เอง */
  function addLocalCopy(profile: UserProfile) {
    upsertFirst(users.value, profile)
  }

  async function updateProfile(uid: string, data: Partial<Pick<UserProfile, 'name' | 'role' | 'canOverrideFuelRate' | 'driverId' | 'contactEmail'>>) {
    await userRepository.update(uid, { ...data, updatedAt: new Date().toISOString() })
    const index = users.value.findIndex((u) => u.id === uid)
    if (index !== -1) users.value[index] = { ...users.value[index], ...data }
  }

  async function setActive(uid: string, active: boolean) {
    await userRepository.update(uid, { active, updatedAt: new Date().toISOString() })
    const user = users.value.find((u) => u.id === uid)
    if (user) user.active = active
  }

  /** ลบโปรไฟล์ถาวร (Hard Delete) — ลบแค่โปรไฟล์ Firestore เท่านั้น ไม่ใช่บัญชี Firebase Auth จริง (ดู userRepository.ts) */
  async function hardDeleteUser(uid: string) {
    await userRepository.remove(uid)
    users.value = users.value.filter((u) => u.id !== uid)
  }

  return {
    users,
    loading,
    error,
    fetchUsers,
    addLocalCopy,
    updateProfile,
    setActive,
    hardDeleteUser,
  }
})
