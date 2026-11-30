import { defineStore } from 'pinia'
import { trackLoading } from '@/stores/loading'
import { startLiveCollection, upsertFirst } from '@/utils/liveCollection'
import { ref } from 'vue'
import { driverRepository, sanitizeDriver } from '@/repositories/driverRepository'
import { driverAuthRepository } from '@/repositories/driverAuthRepository'
import { driverLoginCredentialsRepository } from '@/repositories/driverLoginCredentialsRepository'
import { internalDriverEmail } from '@/utils/driverAuth'

export type EmploymentStatus = 'active' | 'resigned'
export type IncomeType = 'daily' | 'monthly' | 'trip'
export type LicenseType = 'ท.1' | 'ท.2'

export interface DriverRecord {
  /** id เอกสารใน Firestore — เพิ่มเข้ามาเป็น Phase 2 ของการย้ายจาก localStorage ไป Firestore (ดู repositories/driverRepository.ts)
   *  ไม่มีค่าตอนที่ยังไม่ได้บันทึกจริง (เช่น record ว่างจาก emptyForm ใน DriversView.vue) */
  id?: string
  code: string
  prefix: string
  firstName: string
  lastName: string
  /** ชื่อเล่นที่หน้างานเรียกกันจริง (เช่น "โบ้อ้วน", "นัน") — ต่างจากชื่อ-นามสกุลจริงที่ใช้ในเอกสาร/บัญชีเงินเดือน
   *  ใช้จับคู่คนขับตอนนำเข้า Excel เป็นหลัก เพราะไฟล์จัดคิวจริงมักกรอกชื่อเล่นแทนชื่อจริง (ดู matchDriverForImport
   *  ใน BookingView.vue) ต้องเชื่อมกับทะเบียนรถที่ประจำคนขับคนนั้นด้วยเสมอกันชื่อเล่นซ้ำกันระหว่างคนขับหลายคน */
  nickname: string
  idCard: string
  licenseNo: string
  licenseType: LicenseType
  licenseExpiry: string
  address: string
  subDistrict: string
  district: string
  province: string
  zipCode: string
  phone: string
  lineId: string
  emergencyContact: string
  emergencyRelation: string
  startDate: string
  employmentStatus: EmploymentStatus
  resignDate: string
  incomeType: IncomeType
  incomeAmount: number
  commission: number
  phoneAllowance: number
  bankAccount: string
  photo: string | null
  avatarBg: string
  /** อีเมลที่ใช้ล็อกอิน Firebase Auth ของบัญชีคนขับคนนี้ (ถ้าผูกบัญชี Driver App ไว้แล้ว) — ค่าเริ่มต้นเป็นอีเมลภายใน
   *  d{code}@drivers.internal เสมอ (derive ได้ตรงๆ ไม่ต้องเก็บก็ได้) ฟิลด์นี้เก็บไว้แค่โชว์ในหน้าแอดมิน + เป็นสำเนาคู่กับ
   *  driverAuthEmails/{code} (ดู repositories/driverAuthRepository.ts) เวลาคนขับเปลี่ยนไปใช้อีเมลจริงภายหลัง */
  authEmail?: string
}

export const useDriversStore = defineStore('drivers', () => {
  const drivers = ref<DriverRecord[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  /** ไม่ auto-reseed ข้อมูลตัวอย่าง (mock) เข้า Firestore อีกต่อไป — ถ้า collection ว่าง แปลว่าว่างจริง (ล้าง mock
   *  data ทิ้งโดยตั้งใจ) ไม่ใช่ "ยังไม่เคย migrate" ต้องให้ผู้ใช้กรอกคนขับจริงเองผ่านหน้า สมุดรายชื่อ > พนักงานขับรถ */
  /** realtime: แสดงจากแคชในเครื่องทันที แล้ว sync อัตโนมัติเมื่อเครื่องอื่นแก้ไข (เดิม getAll ครั้งเดียว ต้องรอเซิร์ฟเวอร์ทุกครั้ง) */
  function fetchDrivers() {
    return startLiveCollection({
      subscribe: driverRepository.subscribe,
      apply: (list) => {
        drivers.value = list
      },
      loading,
      error,
      errorMessage: 'โหลดข้อมูลคนขับจาก Firestore ไม่สำเร็จ',
    })
  }

  trackLoading(fetchDrivers())

  const fullName = (driver: DriverRecord) => `${driver.prefix}${driver.firstName} ${driver.lastName}`.trim()

  async function createDriver(data: Omit<DriverRecord, 'id'>) {
    const clean = sanitizeDriver(data)
    const id = await driverRepository.create(clean)
    upsertFirst(drivers.value, { ...clean, id })
  }

  async function updateDriver(id: string, data: Omit<DriverRecord, 'id'>) {
    const clean = sanitizeDriver(data)
    await driverRepository.update(id, clean)
    const index = drivers.value.findIndex((d) => d.id === id)
    if (index !== -1) drivers.value[index] = { ...clean, id }
  }

  async function deleteDriver(id: string) {
    await driverRepository.delete(id)
    drivers.value = drivers.value.filter((d) => d.id !== id)
  }

  /** resolve รหัสคนขับ -> อีเมลที่ใช้กับ Firebase Auth จริง เรียกจากหน้า Login ก่อน authenticate เสมอ (ดู
   *  utils/driverAuth.ts + repositories/driverAuthRepository.ts) — ถ้ายังไม่เคยผูกอีเมลจริง (ไม่มี override ใน
   *  driverAuthEmails) คืนค่าอีเมลภายในที่ derive ได้ตรงๆ จาก code เสมอ ไม่มีทาง fail แค่เพราะยังไม่ตั้งอีเมลจริง */
  async function resolveLoginEmail(code: string): Promise<string> {
    const override = await driverAuthRepository.getAuthEmail(code)
    return override || internalDriverEmail(code)
  }

  /**
   * เปลี่ยนอีเมลล็อกอินของ "ตัวเอง" (เรียกหลัง Firebase Auth updateEmail สำเร็จแล้วเท่านั้น — ดู
   * authStore.updateOwnCredentials / DriverAppView.vue self-service) อัปเดตทั้ง DriverRecord.authEmail (โชว์ในหน้า
   * แอดมิน) และ driverAuthEmails/{code} (index ที่หน้า Login ใช้ resolve) พร้อมกันเสมอ กันข้อมูลสองที่ไม่ตรงกัน
   *
   * ใช้ driverRepository.get(id) (single-doc get() ตรงๆ) แทนการหาใน drivers.value/fetchDrivers() ที่เป็น list()
   * เจตนา — คนขับ (role DRIVER) มีสิทธิ์อ่านได้แค่ record ตัวเองเท่านั้น (ดู firestore.rules) ซึ่งใช้ได้กับ get()
   * เท่านั้น ไม่รองรับ list() ทั้ง collection แม้จะกรองเหลือแค่ของตัวเองก็ตาม
   */
  async function setAuthEmail(driverId: string, newEmail: string) {
    const driver = await driverRepository.get(driverId)
    if (!driver) return
    await driverAuthRepository.setAuthEmail(driver.code, newEmail)
    await driverRepository.update(driverId, sanitizeDriver({ ...driver, authEmail: newEmail }))
    const index = drivers.value.findIndex((d) => d.id === driverId)
    if (index !== -1) drivers.value[index] = { ...drivers.value[index], authEmail: newEmail }
  }

  /**
   * ตรวจ driverCode + driverLoginPassword ตอน Login (ก่อนมี Firebase Auth session) — เทียบกับ
   * driverLoginCredentials/{code} ตรงๆ (ค่า plaintext ตามข้อกำหนด) คืน authPassword (Auth Bootstrap Secret แยก
   * ต่างหาก ไม่ใช่ driverLoginPassword) ให้ LoginView เอาไปเรียก signInWithEmailAndPassword ต่อเมื่อตรงกันเท่านั้น
   */
  async function verifyDriverLogin(code: string, password: string): Promise<{ driverId: string; authPassword: string } | null> {
    if (!code || !password) return null
    const cred = await driverLoginCredentialsRepository.get(code)
    if (!cred || cred.loginPassword !== password) return null
    return { driverId: cred.driverId, authPassword: cred.authPassword }
  }

  /**
   * ใช้ตอนสร้างบัญชีคนขับใหม่เท่านั้น — บันทึก driverLoginPassword (ที่แอดมินตั้ง) คู่กับ Auth Bootstrap Secret
   * (authPassword) ที่ผู้เรียกสุ่มไว้และ "ใช้สร้างบัญชี Firebase Auth สำเร็จแล้ว" ต้องเรียกหลังสร้างบัญชี Auth สำเร็จเสมอ
   * ห้ามเรียกก่อน — ไม่งั้นถ้าสร้างบัญชี Auth ไม่สำเร็จ (เช่น อีเมลซ้ำ) ข้อมูลของคนขับเดิมที่ใช้งานอยู่จะถูกทับด้วย
   * secret ใหม่ที่ไม่ตรงกับบัญชี Auth จริง ทำให้ล็อกอินไม่ได้ทั้งที่รหัสถูก
   */
  async function saveDriverLoginCredentials(driverId: string, code: string, loginPassword: string, authPassword: string): Promise<void> {
    await driverLoginCredentialsRepository.set(code, {
      driverId,
      code,
      loginPassword,
      authPassword,
      updatedAt: new Date().toISOString(),
    })
  }

  /** แอดมินดู driverLoginPassword ปัจจุบันจากหน้าจัดการผู้ใช้งาน (คืน null ถ้าคนขับคนนี้ยังไม่เคยตั้งค่า Driver Login เลย) */
  async function getDriverLoginCredentials(code: string) {
    return driverLoginCredentialsRepository.get(code)
  }

  /** แอดมินเปลี่ยน driverLoginPassword — แตะเฉพาะ field นี้ ไม่ยุ่งกับ authPassword (Firebase Auth) เลยตามข้อกำหนด
   *  ห้าม sync กัน ถ้าคนขับคนนี้ยังไม่เคยมี credentials มาก่อน (ยังไม่เคย migrate จากระบบเดิม) ให้ throw แทนการสร้าง
   *  authPassword ใหม่เงียบๆ เพราะนั่นจะทำให้บัญชี Firebase Auth เดิมของคนขับ (ถ้ามี) ใช้ล็อกอินไม่ได้อีกต่อไป —
   *  ต้องสร้างผ่าน createDriverLoginCredentials ตอนสร้างบัญชีใหม่เท่านั้น
   */
  async function updateDriverLoginPassword(code: string, newPassword: string) {
    const existing = await driverLoginCredentialsRepository.get(code)
    if (!existing) throw new Error('คนขับคนนี้ยังไม่เคยตั้งค่า Driver Login ไว้ — ต้องสร้างผ่านการเพิ่มผู้ใช้งานใหม่เท่านั้น')
    await driverLoginCredentialsRepository.set(code, { ...existing, loginPassword: newPassword, updatedAt: new Date().toISOString() })
  }

  /**
   * แอดมินเปลี่ยน driverCode (Driver ID) — ย้าย driverLoginCredentials ไป document ใหม่ (id เอกสาร = code) และตั้ง
   * driverAuthEmails/{newCode} ให้ชี้ไปที่อีเมล Firebase Auth จริงเดิมเสมอ (เผื่อคนขับยังใช้อีเมลภายในแบบ default
   * ที่ derive จาก code เดิม — ถ้าไม่ตั้ง override ตัวนี้ resolveLoginEmail(newCode) จะคำนวณอีเมลผิดไปเป็น
   * d{newCode}@drivers.internal ซึ่งไม่ตรงกับบัญชี Firebase Auth จริงที่สร้างไว้ตั้งแต่แรกด้วย code เดิม) แล้วค่อย
   * อัปเดต DriverRecord.code เป็นค่าใหม่
   */
  async function changeDriverLoginCode(driverId: string, oldCode: string, newCode: string) {
    if (oldCode === newCode) return
    const cred = await driverLoginCredentialsRepository.get(oldCode)
    if (!cred) throw new Error('คนขับคนนี้ยังไม่เคยตั้งค่า Driver Login ไว้')
    const currentAuthEmail = await resolveLoginEmail(oldCode)
    await driverAuthRepository.setAuthEmail(newCode, currentAuthEmail)
    await driverLoginCredentialsRepository.move(oldCode, newCode, { ...cred, code: newCode, updatedAt: new Date().toISOString() })
    const driver = drivers.value.find((d) => d.id === driverId)
    if (driver) await updateDriver(driverId, { ...driver, code: newCode })
  }

  /** อ่าน DriverRecord ของ "ตัวเอง" ตรงๆ ด้วย get() เดี่ยว (ไม่ผ่าน drivers.value/list() ที่คนขับไม่มีสิทธิ์ — ดู
   *  setAuthEmail ด้านบน) ใช้เปิดหน้า "ตั้งค่าบัญชี" ฝั่ง Driver App ให้เห็นข้อมูลติดต่อปัจจุบันของตัวเองก่อนแก้ไข */
  async function fetchOwnDriver(driverId: string): Promise<DriverRecord | null> {
    return driverRepository.get(driverId)
  }

  /**
   * บันทึกข้อมูลติดต่อของ "ตัวเอง" จากหน้า Driver App (เบอร์โทร/LINE/ผู้ติดต่อฉุกเฉิน) — allowlist เฉพาะฟิลด์เหล่านี้
   * ตรงกับ firestore.rules ที่เปิดให้ตรงกันเป๊ะ ห้ามขยายรับฟิลด์อื่นเพิ่มจากนี้โดยไม่แก้ rules คู่กันเสมอ
   */
  async function updateOwnDriverContact(
    driverId: string,
    data: Partial<Pick<DriverRecord, 'phone' | 'lineId' | 'emergencyContact' | 'emergencyRelation'>>
  ) {
    const driver = await driverRepository.get(driverId)
    if (!driver) return
    const merged = { ...driver, ...data }
    await driverRepository.update(driverId, sanitizeDriver(merged))
    const index = drivers.value.findIndex((d) => d.id === driverId)
    if (index !== -1) drivers.value[index] = { ...drivers.value[index], ...data }
  }

  return {
    drivers,
    loading,
    error,
    fullName,
    createDriver,
    updateDriver,
    deleteDriver,
    sanitizeDriver,
    resolveLoginEmail,
    setAuthEmail,
    fetchOwnDriver,
    updateOwnDriverContact,
    verifyDriverLogin,
    saveDriverLoginCredentials,
    getDriverLoginCredentials,
    updateDriverLoginPassword,
    changeDriverLoginCode,
  }
})
