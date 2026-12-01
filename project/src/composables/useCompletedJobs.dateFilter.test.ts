import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { useBookingStore } from '@/stores/booking'
import { defaultCompletedJobsFilters, useCompletedJobs } from './useCompletedJobs'
import { makeBooking } from '../../tests/fixtures/booking'

// ผู้ใช้อยู่ไทย (UTC+7) — new Date('2026-11-07') คือเที่ยงคืน UTC = 07:00 เวลาไทย ทำให้งานที่ส่งสำเร็จช่วง 00:00–06:59 หลุดไป
vi.stubEnv('TZ', 'Asia/Bangkok')

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('งานเสร็จสิ้น — ตัวกรองวันที่ส่งสำเร็จ', () => {
  it('กรองวันที่ 7 ถึง 7 ได้ทุกงานที่ส่งสำเร็จวันที่ 7 ตั้งแต่ 00:00 ถึง 23:59 ตามเวลาไทย', () => {
    const store = useBookingStore()
    store.bookings.push(
      makeBooking({ status: 'DELIVERED', docNo: 'EARLY', completedAt: new Date(2026, 10, 7, 0, 30) }),
      makeBooking({ status: 'DELIVERED', docNo: 'MORNING', completedAt: new Date(2026, 10, 7, 6, 59) }),
      makeBooking({ status: 'DELIVERED', docNo: 'NIGHT', completedAt: new Date(2026, 10, 7, 23, 59) }),
      makeBooking({ status: 'DELIVERED', docNo: 'DAY6', completedAt: new Date(2026, 10, 6, 23, 59) }),
      makeBooking({ status: 'DELIVERED', docNo: 'DAY8', completedAt: new Date(2026, 10, 8, 0, 0) }),
    )
    const filters = ref({ ...defaultCompletedJobsFilters(), dateFrom: '2026-11-07', dateTo: '2026-11-07' })
    const { completedBookings } = useCompletedJobs(filters)
    expect(completedBookings.value.map((b) => b.docNo).sort()).toEqual(['EARLY', 'MORNING', 'NIGHT'])
  })
})

describe('งานเสร็จสิ้น — ตัดรอบตามวันที่ส่งงาน (กฎเดียวกับเงินเดือน)', () => {
  it('งานลงวันสุดท้ายของรอบแต่จบงานวันถัดไป นับในรอบที่ลงงาน, ไม่มีวันที่ส่งงานใช้วันที่ส่งของสำเร็จ', () => {
    const store = useBookingStore()
    store.bookings.push(
      makeBooking({ status: 'DELIVERED', docNo: 'SHIP31', shipDate: new Date(2026, 9, 31, 8, 0), completedAt: new Date(2026, 10, 1, 2, 0) }),
      makeBooking({ status: 'DELIVERED', docNo: 'SHIP-NOV1', shipDate: new Date(2026, 10, 1, 8, 0), completedAt: new Date(2026, 10, 1, 15, 0) }),
      makeBooking({ status: 'DELIVERED', docNo: 'NO-SHIPDATE', completedAt: new Date(2026, 9, 15, 10, 0) }),
    )
    const oct = useCompletedJobs(ref({ ...defaultCompletedJobsFilters(), dateFrom: '2026-10-01', dateTo: '2026-10-31' }))
    expect(oct.completedBookings.value.map((b) => b.docNo).sort()).toEqual(['NO-SHIPDATE', 'SHIP31'])
    const nov = useCompletedJobs(ref({ ...defaultCompletedJobsFilters(), dateFrom: '2026-11-01', dateTo: '2026-11-30' }))
    expect(nov.completedBookings.value.map((b) => b.docNo)).toEqual(['SHIP-NOV1'])
  })
})
