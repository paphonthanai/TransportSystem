import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { useBookingStore } from '@/stores/booking'
import { useDriverPayroll } from './useDriverPayroll'
import { defaultCompletedJobsFilters, useCompletedJobs } from './useCompletedJobs'
import { makeBooking } from '../../tests/fixtures/booking'

vi.stubEnv('TZ', 'Asia/Bangkok')

beforeEach(() => {
  setActivePinia(createPinia())
})

const done = (docNo: string, over: Record<string, unknown> = {}) =>
  makeBooking({ status: 'DELIVERED', docNo, driverName: 'สมชาย ใจดี', shipDate: new Date(2026, 10, 10, 8, 0), completedAt: new Date(2026, 10, 10, 15, 0), ...over })

describe('เงินเดือนคนขับ — นับงานชุดเดียวกับหน้างานเสร็จสิ้น', () => {
  it('ไม่นับงานจากแอปที่ยังไม่ยืนยันจบงาน, งานไม่มีคนขับแยกเป็นรายการเตือน, จำนวนรวมตรงกับหน้างานเสร็จสิ้น', () => {
    const store = useBookingStore()
    store.bookings.push(
      done('OFFICE'),
      done('APP-CONFIRMED', { podReviewStatus: 'APPROVED', completionConfirmedAt: new Date(2026, 10, 10, 16, 0) }),
      done('APP-WAITING', { podReviewStatus: 'PENDING_REVIEW' }),
      done('NO-DRIVER', { driverName: undefined }),
      done('ENDS-NEXT-MONTH', { shipDate: new Date(2026, 10, 30, 8, 0), completedAt: new Date(2026, 11, 1, 2, 0) }),
    )
    const payroll = useDriverPayroll(() => true, 'test')
    payroll.range.value = { from: '2026-11-01', to: '2026-11-30' }
    payroll.mode.value = 'detail'

    const counted = payroll.detailRows.value.map((r) => r.booking.docNo).sort()
    expect(counted).toEqual(['APP-CONFIRMED', 'ENDS-NEXT-MONTH', 'OFFICE'])
    expect(payroll.jobsWithoutDriver.value.map((b) => b.docNo)).toEqual(['NO-DRIVER'])

    const completed = useCompletedJobs(ref({ ...defaultCompletedJobsFilters(), dateFrom: '2026-11-01', dateTo: '2026-11-30' }))
    expect(completed.completedBookings.value.length).toBe(counted.length + payroll.jobsWithoutDriver.value.length)
  })
})
