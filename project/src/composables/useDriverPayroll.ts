import { ref, computed } from 'vue'
import { useBookingStore } from '@/stores/booking'
import { useVehiclesStore } from '@/stores/vehicles'
import { usePayrollDeductionsStore } from '@/stores/payrollDeductions'
import { useDriverPaymentsStore } from '@/stores/driverPayments'
import { useDriversStore } from '@/stores/drivers'
import { normalizeDriverName } from '@/utils/driverIdentity'
import { isBookingConfirmedForBilling } from '@/utils/bookingStatus'
import { exportRowsToExcel } from '@/utils/exportExcel'
import { fuelCostOf } from '@/utils/bookingMoney'
import { bookingRefNo } from '@/utils/customerShipment'
import { useCompletedJobs, defaultCompletedJobsFilters } from '@/composables/useCompletedJobs'
import { currentMonthRange, inPayrollRange, payrollDateOf, payrollRangeFileKey, payrollRangeMonth, toBEPeriodLabel, wholeMonthOf } from '@/utils/payrollRange'
import type { Booking, VehicleType, DriverPaymentStatusValue } from '@/types'

function destinationLabel(booking: Booking): string {
  if (!booking.items.length) return '-'
  const first = booking.items[0].siteName
  return booking.items.length > 1 ? `${first} +${booking.items.length - 1} ที่อื่น` : first
}

/**
 * รวม logic เงินเดือนคนขับที่ใช้ร่วมกันทั้งหน้า "พนักงานขับรถ" (รถบริษัท) และหน้า "รถร่วม" (รถร่วมใน/นอก/หุ้นส่วน)
 * แยกกันแค่ departmentFilter — ทุกอย่างอื่นเหมือนกันเป๊ะ (โหมดสรุป/รายเที่ยว, ช่วงวันที่, รายการหัก, Export Excel)
 */
export function useDriverPayroll(departmentFilter: (department: VehicleType | undefined) => boolean, exportPrefix: string) {
  const bookingStore = useBookingStore()
  const vehiclesStore = useVehiclesStore()
  const deductionsStore = usePayrollDeductionsStore()
  const paymentsStore = useDriverPaymentsStore()
  const driversStore = useDriversStore()
  /** แถว Excel ข้อมูลงานชุดเดียวกับหน้า "งานเสร็จสิ้น" — Excel รายเที่ยวของเงินเดือนออกพร้อมข้อมูลงานครบ เทียบกันได้ทีละแถว */
  const { buildExportRow } = useCompletedJobs(ref(defaultCompletedJobsFilters()))

  const mode = ref<'summary' | 'detail'>('summary')
  const range = ref(currentMonthRange())
  const selectedDriver = ref('')

  const periodLabel = computed(() => toBEPeriodLabel(payrollRangeMonth(range.value)))
  /** สถานะจ่ายรายเดือนล็อกงานทั้งเดือน จึงตั้งได้เฉพาะตอนดูเต็มเดือน — ตัดรอบเป็นช่วงวันให้จ่ายที่เอกสารรายได้แทน */
  const isWholeMonth = computed(() => !!wholeMonthOf(range.value))

  const categoryFor = (booking: Booking): VehicleType | undefined =>
    booking.plate ? vehiclesStore.findByFullPlate(booking.plate)?.department : undefined

  /**
   * ชื่อคนขับที่ใช้เป็น key จับกลุ่มรายได้/หา deduction/payment status — อ่านจาก snapshot ที่บันทึกไว้บน Booking เอง
   * ตรงๆ (driverFirstName/driverLastName ณ ตอน dispatch) ไม่ไป match driverId กับทะเบียนคนขับปัจจุบันเพื่อเอาชื่อ
   * เพราะทะเบียนคนขับแก้ชื่อภายหลังได้ — ถ้าคำนวณเงินเดือนจากชื่อปัจจุบันของทะเบียน งานเก่าจะถูกคำนวณด้วยชื่อที่ไม่ตรงกับ
   * ตอนเกิดรายการจริง (ดู Booking.driverFirstName ใน types/index.ts) งานเก่าก่อนมี snapshot fields นี้ (ยังไม่ backfill)
   * fallback ไปใช้ driverName เดิมตรงๆ — payrollDeductions/driverPayments เองก็ผูกกับชื่อนี้ (ไม่ใช่ id) อยู่แล้ว จึงต้อง
   * resolve ชื่อให้นิ่งก่อนใช้เป็น key ร่วมกันทั้งหมด
   */
  const driverKeyFor = (booking: Booking): string => {
    if (booking.driverFirstName || booking.driverLastName) {
      return `${booking.driverFirstName || ''} ${booking.driverLastName || ''}`.trim()
    }
    return booking.driverName as string
  }

  /** driverId ของคนขับกลุ่มนี้ — ใช้พาไปหน้าออกเอกสารรายได้ (ต้องมี DriverRecord.id จริง) และหาสถานะจ่ายรายเดือน */
  const driverIdFor = (driverKey: string): string | undefined => {
    // จับคู่จากชื่อคนขับกับทะเบียนก่อน (ชื่อตรงกันพอดี 1 คน — ไม่สนคำนำหน้า/ช่องว่าง) ไม่ขึ้นกับรหัสที่ติดมากับงาน ซึ่งอาจเป็นรหัสเก่า
    // ที่ไม่มีในทะเบียนแล้ว (ทะเบียนถูกลบแล้วเพิ่มใหม่) — ชื่อซ้ำ/ไม่เจอในทะเบียน ค่อยใช้รหัสจากงาน โดยเลือกรหัสที่มีในทะเบียนก่อน
    const byName = driversStore.drivers.filter((d) => d.id && normalizeDriverName(`${d.firstName}${d.lastName}`) === normalizeDriverName(driverKey))
    if (byName.length === 1) return byName[0].id
    const ids = [...new Set(bookingsInScope.value.filter((b) => driverKeyFor(b) === driverKey && b.driverId).map((b) => b.driverId as string))]
    const registryIds = new Set(driversStore.drivers.map((d) => d.id))
    return ids.find((id) => registryIds.has(id)) ?? ids[0]
  }

  const bookingsInScope = computed(() =>
    bookingStore.bookings.filter(
      // นับเฉพาะงานที่ยืนยันการจบงานแล้ว (กฎเดียวกับหน้างานเสร็จสิ้น) — งานจากแอปคนขับที่ยังรอออฟฟิศตรวจ POD
      // และกด "ยืนยันการจบงาน" ยังไม่เข้าเงินเดือน (เข้ารอบตามวันที่ส่งงานเมื่อยืนยันแล้ว)
      (b) =>
        b.status === 'DELIVERED' &&
        isBookingConfirmedForBilling(b) &&
        !!b.driverName &&
        departmentFilter(categoryFor(b)) &&
        inPayrollRange(payrollDateOf(b), range.value)
    )
  )

  /** งานเสร็จแล้วในรอบนี้ที่ไม่มีชื่อคนขับ — ไม่ถูกนับเงินเดือน (แต่นับในหน้างานเสร็จสิ้น) แสดงเตือนให้ไปใส่คนขับ */
  const jobsWithoutDriver = computed(() =>
    bookingStore.bookings.filter(
      (b) => b.status === 'DELIVERED' && isBookingConfirmedForBilling(b) && !b.driverName && departmentFilter(categoryFor(b)) && inPayrollRange(payrollDateOf(b), range.value)
    )
  )

  const driverOptions = computed(() => [...new Set(bookingsInScope.value.map((b) => driverKeyFor(b)))].sort())

  const fuelCost = (booking: Booking) => fuelCostOf(booking)

  const summaryRows = computed(() => {
    const byDriver = new Map<string, { trips: number; baseAllowance: number; debtNet: number; netIncome: number; fuelCost: number }>()
    bookingsInScope.value.forEach((b) => {
      const driver = driverKeyFor(b)
      const entry = byDriver.get(driver) || { trips: 0, baseAllowance: 0, debtNet: 0, netIncome: 0, fuelCost: 0 }
      const debtNet = b.debtAdjustments?.reduce((sum, d) => sum + d.amount, 0) || 0
      entry.trips += b.items.length
      entry.baseAllowance += b.allowance || 0
      entry.debtNet += debtNet
      entry.netIncome += b.finalAllowance ?? b.allowance ?? 0
      entry.fuelCost += fuelCost(b)
      byDriver.set(driver, entry)
    })
    return Array.from(byDriver.entries()).map(([driver, data]) => {
      const additionTotal = deductionsStore.additionsInRange(driver, range.value).reduce((sum, d) => sum + d.amount, 0)
      const deductionTotal = deductionsStore.deductionsInRange(driver, range.value).reduce((sum, d) => sum + d.amount, 0)
      const paymentStatus = paymentsStore.statusFor(driver, periodLabel.value, driverIdFor(driver))
      return { driver, ...data, additionTotal, deductionTotal, finalNet: data.netIncome + additionTotal - deductionTotal, paymentStatus }
    })
  })

  /** เปลี่ยนสถานะจ่ายรายได้คนขับของรอบที่กำลังดูอยู่ — ไม่แตะ Booking/Operational Status ใดๆ เลย (ดู driverPayments.ts) */
  const setPaymentStatus = (driver: string, status: DriverPaymentStatusValue) => paymentsStore.setStatus(driver, periodLabel.value, status, driverIdFor(driver))
  /** ตั้งสถานะจ่ายรายเดือน/แก้รายการหักได้เฉพาะ ADMIN (ฝ่ายบัญชีดูอย่างเดียว ตาม Firestore Rules) */
  const canEditPayroll = computed(() => paymentsStore.canEdit())

  const detailRows = computed(() =>
    bookingsInScope.value
      .filter((b) => !selectedDriver.value || driverKeyFor(b) === selectedDriver.value)
      .map((b) => ({
        booking: b,
        shipDate: b.shipDate || b.completedAt,
        shipmentNo: bookingRefNo(b),
        siteName: destinationLabel(b),
        driverName: driverKeyFor(b),
        driverIncome: b.finalAllowance ?? b.allowance ?? 0,
        fuelCost: fuelCost(b),
      }))
      .sort((a, b) => (a.shipDate && b.shipDate ? new Date(a.shipDate).getTime() - new Date(b.shipDate).getTime() : 0))
  )

  const formatDate = (date?: Date) => (date ? new Date(date).toLocaleDateString('th-TH') : '-')
  const formatBaht = (value: number) => `฿${(value || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

  function exportSummary() {
    exportRowsToExcel(
      `${exportPrefix}-สรุป-${payrollRangeFileKey(range.value)}`,
      summaryRows.value.map((r) => ({
        คนขับ: r.driver,
        จำนวนเที่ยว: r.trips,
        เบี้ยเลี้ยงรวม: r.baseAllowance,
        'เพิ่ม/ลดหนี้สะสม': r.debtNet,
        รายได้สุทธิก่อนหัก: r.netIncome,
        รายได้อื่นๆ: r.additionTotal,
        รายการหักรวม: r.deductionTotal,
        รายได้สุทธิ: r.finalNet,
      }))
    )
  }

  function exportDetail() {
    exportRowsToExcel(
      `${exportPrefix}-รายเที่ยว-${payrollRangeFileKey(range.value)}`,
      detailRows.value.map((r) => ({
        // ข้อมูลงานครบชุดเดียวกับ Excel หน้างานเสร็จสิ้น (มีคอลัมน์ "วันที่ส่งงาน" ที่ใช้ตัดรอบอยู่แล้ว)
        ...buildExportRow(r.booking),
        คนขับ: r.driverName,
        รายได้คนขับ: r.driverIncome,
        ค่าน้ำมันที่ใช้: r.fuelCost,
      }))
    )
  }

  return {
    mode,
    range,
    isWholeMonth,
    periodLabel,
    selectedDriver,
    driverOptions,
    summaryRows,
    detailRows,
    jobsWithoutDriver,
    driverIdFor,
    formatDate,
    formatBaht,
    exportSummary,
    exportDetail,
    setPaymentStatus,
    canEditPayroll,
  }
}
