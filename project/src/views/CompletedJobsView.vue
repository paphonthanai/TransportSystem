<template>
  <div class="space-y-6">
    <!-- Filters -->
    <div class="card-lg space-y-3">
      <div class="flex gap-3 flex-wrap items-center">
        <div class="flex items-center gap-2 px-3 h-10 rounded-lg bg-surface border border-border flex-1 max-w-sm">
          <span class="material-symbols-rounded text-muted">search</span>
          <input
            v-model="filters.search"
            type="text"
            placeholder="ค้นหาเลข PO ลูกค้า, ลูกค้า, ทะเบียนรถ..."
            class="border-0 outline-0 bg-transparent text-sm text-text w-full placeholder:text-muted"
          />
        </div>
        <select v-model="filters.fleet" class="input-field w-40">
          <option :value="undefined">ทุกกองรถ</option>
          <option value="cements">Fleet Cements</option>
          <option value="ceramics">Fleet Ceramics</option>
        </select>
        <select v-model="filters.customer" class="input-field w-48">
          <option value="">ทุกลูกค้า</option>
          <option v-for="c in distinctCustomers" :key="c" :value="c">{{ c }}</option>
        </select>
        <select v-model="filters.driverName" class="input-field w-40">
          <option value="">ทุกคนขับ</option>
          <option v-for="d in distinctDrivers" :key="d" :value="d">{{ d }}</option>
        </select>
        <select v-model="filters.docClaim" class="input-field w-48">
          <option value="">ทุกสถานะเอกสาร</option>
          <option v-for="opt in docClaimOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
        </select>
        <select v-model="filters.price" class="input-field w-44" title="กรองตามราคา">
          <option value="">ราคา: ทั้งหมด</option>
          <option value="NOT_SET">ยังไม่ระบุราคา</option>
          <option value="SET">ระบุราคาแล้ว</option>
        </select>
        <select v-model="filters.money" class="input-field w-48" title="กรองตามการคิดเงิน">
          <option value="">การเงิน: ทั้งหมด</option>
          <option value="UNCOMPUTABLE">คิดเงินไม่ได้ (ข้อมูลไม่ครบ)</option>
        </select>
        <input v-model="filters.site" type="text" placeholder="ค้นหาหน้างาน..." class="input-field w-40" />
        <select v-model="filters.district" class="input-field w-40">
          <option value="">ทุกเขตอำเภอ</option>
          <option v-for="d in distinctDistricts" :key="d" :value="d">{{ d }}</option>
        </select>
      </div>
      <div class="flex gap-3 flex-wrap items-center">
        <div class="flex items-center gap-2">
          <span class="text-xs text-muted" title="ใช้วันที่ส่งงาน ถ้าไม่มีใช้วันที่ส่งของสำเร็จ — กฎเดียวกับหน้าเงินเดือน">วันที่ส่งงาน</span>
          <input v-model="filters.dateFrom" type="date" class="input-field" />
          <span class="text-xs text-muted">ถึง</span>
          <input v-model="filters.dateTo" type="date" class="input-field" />
        </div>
        <button v-if="hasActiveDateOrPicks" @click="clearFilters" class="btn-sm">
          <span class="material-symbols-rounded text-base">close</span>
          ล้างตัวกรอง
        </button>
      </div>
    </div>

    <!-- Table -->
    <div>
      <div class="flex items-center justify-between flex-wrap gap-2 mb-3">
        <div class="font-bold text-text">งานที่เสร็จสิ้นทั้งหมด ({{ completedBookings.length }})</div>
        <div class="flex items-center gap-2 flex-wrap">
          <div class="flex items-center gap-1">
            <span class="text-xs text-muted">เลือก</span>
            <input v-model.number="pickCount" type="number" min="1" step="1" class="input-field !h-8 w-24 text-right" />
            <button @click="selectFirstN" :disabled="completedBookings.length === 0 || !(pickCount >= 1)" class="btn-sm disabled:opacity-50" title="ติ๊กงานแรกตามลำดับในตาราง แทนที่ที่เลือกไว้เดิม">งานแรก</button>
            <button v-if="selectedTargets.length > 0" @click="clearSelection" class="btn-sm">ล้างที่เลือก</button>
          </div>
          <button @click="exportToExcel" :disabled="completedBookings.length === 0" class="btn-sm !border-green-200 !bg-green-50 !text-green-700 disabled:opacity-50">
            <span class="material-symbols-rounded text-base">download</span>
            {{ selectedTargets.length > 0 ? `นำออก Excel ที่เลือกไว้ (${selectedTargets.length})` : `นำออก Excel ทั้งหมดที่กรอง (${completedBookings.length})` }}
          </button>
          <button
            v-if="isAdmin && selectedTargets.length > 0"
            @click="bulkDeleteSelected"
            :disabled="bulkDeleting"
            class="btn-sm !border-red-200 !bg-red-50 !text-red-700 disabled:opacity-50"
          >
            <span class="material-symbols-rounded text-base">delete_forever</span>
            ลบถาวรที่เลือกไว้ ({{ selectedTargets.length }})
          </button>
        </div>
      </div>
      <div class="card-lg overflow-hidden">
        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead class="bg-surface-2 border-b border-border">
              <tr>
                <th class="px-4 py-3 w-8">
                  <input type="checkbox" :checked="allVisibleSelected" @change="toggleSelectAll" />
                </th>
                <th class="text-left px-4 py-3 font-semibold text-muted whitespace-nowrap">เลขที่เอกสาร</th>
                <th class="text-left px-4 py-3 font-semibold text-muted whitespace-nowrap">เลขชิพเม้นลูกค้า</th>
                <th class="text-left px-4 py-3 font-semibold text-muted">กองรถ</th>
                <th class="text-left px-4 py-3 font-semibold text-muted">ลูกค้า</th>
                <th class="text-left px-4 py-3 font-semibold text-muted">ปลายทาง</th>
                <th class="text-left px-4 py-3 font-semibold text-muted">สินค้า</th>
                <th class="text-right px-4 py-3 font-semibold text-muted">น้ำหนัก/จำนวน</th>
                <th class="text-left px-4 py-3 font-semibold text-muted">รถ / คนขับ</th>
                <th class="text-left px-4 py-3 font-semibold text-muted">วันที่ส่งของสำเร็จ</th>
                <th class="text-right px-4 py-3 font-semibold text-muted">ราคา</th>
                <th class="text-left px-4 py-3 font-semibold text-muted">สถานะเอกสาร</th>
                <th class="text-left px-4 py-3 font-semibold text-muted">ตรวจสอบ POD</th>
                <th class="text-left px-4 py-3 font-semibold text-muted">สถานะการจัดการ</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="booking in pagedRows" :key="booking.id" class="border-b border-border hover:bg-surface-2 transition-colors">
                <td class="px-4 py-3">
                  <input
                    type="checkbox"
                    :checked="!!selected[booking.id]"
                    @change="(e) => (selected[booking.id] = (e.target as HTMLInputElement).checked)"
                  />
                </td>
                <td class="px-4 py-3 whitespace-nowrap">
                  <div class="font-bold text-text font-mono text-xs whitespace-pre-line">{{ bookingDocNo(booking) }}</div>
                  <div v-if="booking.ticketNo" class="text-[11px] text-muted font-mono">ตั๋ว {{ booking.ticketNo }}</div>
                </td>
                <td class="px-4 py-3 whitespace-nowrap">
                  <div class="font-bold text-primary font-mono text-xs">{{ customerShipmentNo(booking) || '-' }}</div>
                </td>
                <td class="px-4 py-3">
                  <span :class="['text-xs font-semibold px-2 py-1 rounded-full', booking.category === 'cements' ? 'bg-orange-100 text-orange-700' : 'bg-purple-100 text-purple-700']">
                    {{ booking.category === 'cements' ? 'Cements' : 'Ceramics' }}
                  </span>
                </td>
                <td class="px-4 py-3 text-text">
                  <span class="inline-flex items-center gap-1.5" :title="booking.customer">
                    <span
                      v-if="customerStore.findByName(booking.customer)?.color"
                      :style="{ background: customerStore.findByName(booking.customer)!.color }"
                      class="w-2.5 h-2.5 rounded-full flex-shrink-0"
                    ></span>
                    {{ customerStore.findByName(booking.customer)?.code || booking.customer }}
                  </span>
                </td>
                <td class="px-4 py-3 font-semibold text-text">
                  {{ destinationLabel(booking) }}
                  <span class="ml-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-surface-2 text-muted">{{ booking.items.length }} เที่ยว</span>
                </td>
                <td class="px-4 py-3 text-text">{{ productLabel(booking) }}</td>
                <td class="px-4 py-3 text-right text-text">{{ weightQtyLabel(booking) }}</td>
                <td class="px-4 py-3 text-text">
                  <div class="font-semibold">{{ booking.plate || '-' }}</div>
                  <div class="text-xs text-muted"><BookingDriverFixCell :booking="booking" /></div>
                </td>
                <td class="px-4 py-3 text-muted whitespace-nowrap">{{ formatShortDate(booking.completedAt) }}</td>
                <td class="px-4 py-3 text-right font-semibold" :class="completedJobPriceOf(booking) > 0 ? 'text-text' : 'text-amber-600 font-normal text-xs'">
                  {{ priceCellText(completedJobPriceOf(booking), formatBaht) }}
                </td>
                <td class="px-4 py-3">
                  <div class="flex flex-wrap gap-1">
                    <span v-for="badge in documentClaimBadges(booking)" :key="badge.label" :class="['text-xs font-semibold px-2 py-1 rounded-full', badge.class]">
                      {{ badge.label }}
                    </span>
                    <span v-if="documentClaimBadges(booking).length === 0" class="text-xs font-semibold px-2 py-1 rounded-full bg-gray-100 text-gray-700">ยังไม่ดำเนินการ</span>
                  </div>
                </td>
                <td class="px-4 py-3">
                  <!-- หน้านี้โชว์เฉพาะงานที่ "ยืนยันการจบงาน" แล้วเท่านั้น (ดู isBookingConfirmedForBilling ใน
                       useCompletedJobs.ts) งานที่มี podReviewStatus เลยเป็น APPROVED เสมอ ไม่มีทาง PENDING_REVIEW จริง
                       โผล่มาที่นี่ได้อีก — เอาปุ่มอนุมัติ/ตีกลับออก (ย้ายไปตรวจที่ตาราง "งานที่กำลังขนส่ง" ใน
                       BookingView.vue แทนแล้ว) เหลือไว้แค่แสดงสถานะให้ดู -->
                  <div v-if="booking.podReviewStatus" class="space-y-1">
                    <span :class="['text-xs font-semibold px-2 py-1 rounded-full inline-block', podReviewStatusClass[booking.podReviewStatus]]">
                      {{ podReviewStatusLabel[booking.podReviewStatus] }}
                    </span>
                    <div v-if="booking.podReviewNote" class="text-[11px] text-muted">{{ booking.podReviewNote }}</div>
                  </div>
                  <!-- ยังไม่เคยผ่านขั้นตรวจ POD (ออฟฟิศปิดเอง) = แสดงเป็น "รอตรวจสอบ POD" เสมอ ไม่ใช่ "-" — มีรูปแล้วกดยืนยันได้เลย
                       ยังไม่มีรูปให้กด "แนบ POD" ในช่องจัดการก่อน (ดู approveLegacyPod ใน stores/booking.ts) -->
                  <div v-else class="space-y-1">
                    <span :class="['text-xs font-semibold px-2 py-1 rounded-full inline-block', podReviewStatusClass.PENDING_REVIEW]">
                      {{ podReviewStatusLabel.PENDING_REVIEW }}
                    </span>
                    <button
                      v-if="bookingStore.canApproveLegacyPod(booking)"
                      @click="approveLegacyPod(booking)"
                      class="flex items-center gap-1 text-xs font-semibold text-green-700 hover:underline"
                    >
                      <span class="material-symbols-rounded text-sm">check_circle</span>
                      ยืนยัน POD
                    </button>
                  </div>
                </td>
                <td class="px-4 py-3">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <button @click="router.push(`/job/${booking.id}`)" class="btn-sm" title="รายละเอียดงาน">
                      <span class="material-symbols-rounded text-base">visibility</span>
                    </button>
                    <!-- งานที่ออฟฟิศจบเอง (ไม่ผ่านแอปคนขับ) ไม่มี podReviewStatus เลย — ถ้ายังไม่มี POD ของรายการไหนแนบอยู่
                         ต้องมีทางแนบได้ตรงนี้เลย ไม่ต้องเดาว่าต้องไปกด "รายละเอียดงาน" ก่อนถึงจะเจอ (ดู confirmPodImage ใน stores/booking.ts) -->
                    <button
                      v-if="!booking.podReviewStatus && hasMissingPod(booking)"
                      @click="router.push(`/job/${booking.id}`)"
                      class="btn-sm !border-amber-200 !bg-amber-50 !text-amber-700"
                      title="ยังไม่มี POD — กดเพื่อแนบ"
                    >
                      <span class="material-symbols-rounded text-base">add_a_photo</span>
                      แนบ POD
                    </button>
                    <button v-if="bookingPhotos(booking).length" @click="openPod(booking)" class="btn-sm" title="ดูรูปทั้งหมด (ขึ้นสินค้า/สินค้าตอนลง/ใบส่งของ)">
                      <span class="material-symbols-rounded text-base">photo_camera</span>
                      รูป ({{ bookingPhotos(booking).length }})
                    </button>
                    <button v-if="documentsForBooking(booking).billing" @click="router.push(`/documents/${documentsForBooking(booking).billing!.id}`)" class="btn-sm" title="ใบวางบิล">
                      <span class="material-symbols-rounded text-base">receipt_long</span>
                    </button>
                    <button v-if="documentsForBooking(booking).taxInvoice" @click="router.push(`/documents/${documentsForBooking(booking).taxInvoice!.id}`)" class="btn-sm" title="ใบแจ้งหนี้/ใบกำกับภาษี">
                      <span class="material-symbols-rounded text-base">description</span>
                    </button>
                    <button v-if="documentsForBooking(booking).receipt" @click="router.push(`/documents/${documentsForBooking(booking).receipt!.id}`)" class="btn-sm" title="ใบเสร็จรับเงิน">
                      <span class="material-symbols-rounded text-base">receipt</span>
                    </button>
                    <button @click="resetBooking(booking)" class="btn-sm !border-amber-200 !bg-amber-50 !text-amber-700" title="รีเซตสถานะกลับไปแก้ไข">
                      <span class="material-symbols-rounded text-base">undo</span>
                      รีเซต
                    </button>
                  </div>
                </td>
              </tr>
              <tr v-if="completedBookings.length === 0">
                <td colspan="14" class="px-4 py-8 text-center text-muted">ไม่พบงานที่ตรงกับตัวกรอง</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <TablePagination v-model:page="page" v-model:per-page="perPage" :total="completedBookings.length" />
    </div>

    <!-- POD Preview -->
    <Teleport to="body">
      <div v-if="podPreview" class="fixed inset-0 bg-black bg-opacity-60 z-50 flex items-center justify-center p-6" @click="podPreview = null">
        <div class="bg-surface rounded-xl shadow-2xl max-w-4xl w-full max-h-full overflow-y-auto p-4 space-y-3" @click.stop>
          <div class="flex items-center justify-between">
            <div class="font-bold text-text">รูปงาน {{ podPreview.docNo }}</div>
            <button @click="podPreview = null" class="btn-sm"><span class="material-symbols-rounded text-base">close</span></button>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div v-for="photo in podPreview.photos" :key="photo.url" class="space-y-1">
              <div class="text-xs font-semibold text-muted">{{ photo.label }}</div>
              <a :href="photo.url" target="_blank" rel="noopener"><img :src="photo.url" class="w-full max-h-72 object-contain rounded-lg border border-border bg-white" /></a>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import BookingDriverFixCell from '@/components/booking/BookingDriverFixCell.vue'
import TablePagination from '@/components/TablePagination.vue'
import { useRememberedState } from '@/composables/useRememberedState'
import { usePagedRows } from '@/composables/usePagedRows'
import { bookingDocNo, bookingRefNo, customerShipmentNo } from '@/utils/customerShipment'
import { useCompletedJobs, useCompletedJobsFilters, completedJobPriceOf, type CompletedJobsDocClaimFilter } from '@/composables/useCompletedJobs'
import { useBookingStore } from '@/stores/booking'
import { useCustomerStore } from '@/stores/customers'
import { priceCellText } from '@/utils/priceDisplay'
import { exportRowsToExcel } from '@/utils/exportExcel'
import { useAuthStore } from '@/stores/auth'
import { documentClaimBadges, podReviewStatusLabel, podReviewStatusClass, bookingStatusLabel } from '@/utils/bookingStatus'
import type { Booking } from '@/types'

const router = useRouter()
const customerStore = useCustomerStore()
const bookingStore = useBookingStore()
const authStore = useAuthStore()

/** เฉพาะ ADMIN เท่านั้นที่เห็นช่อง checkbox เลือกหลายรายการ + ปุ่มลบถาวร — ตาม convention เดียวกับ BookingView.vue's
 *  isAdmin (ซ่อนที่ UI ชั้นแรก บังคับสิทธิ์ซ้ำอีกชั้นที่ bookingStore.hardDeleteBooking และ Firestore Rules) */
const isAdmin = computed(() => authStore.role === 'ADMIN')

const filters = useCompletedJobsFilters()
// จำตัวกรองไว้ — กดดู/แก้ไขงานแล้วกลับมา ไม่ต้องกรองใหม่ (ดู useRememberedState)
useRememberedState('completed-jobs', { filters })

// ลิงก์จาก Dashboard "ต้องดำเนินการ" ตั้งตัวกรองมาให้ผ่าน query (?price=NOT_SET / ?money=UNCOMPUTABLE)
const route = useRoute()
watch(
  () => route.query,
  (q) => {
    if (q.price === 'NOT_SET' || q.price === 'SET') filters.value.price = q.price
    if (q.money === 'UNCOMPUTABLE') filters.value.money = 'UNCOMPUTABLE'
  },
  { immediate: true }
)
/** สถานะเอกสารทั้ง 3 ประเภทเป็นอิสระต่อกัน (ดู documentClaimBadges) — ตัวกรองนี้จึงเลือกได้ทีละ "ด้าน" (วางบิล/ใบแจ้งหนี้/ใบเสร็จ x ดำเนินการแล้ว/ยัง) ไม่ใช่ enum เดียวแบบเดิม */
const docClaimOptions: { value: CompletedJobsDocClaimFilter; label: string }[] = [
  { value: 'BILLING_PENDING', label: 'ยังไม่วางบิล' },
  { value: 'BILLING_DONE', label: 'วางบิลแล้ว' },
  { value: 'INVOICE_PENDING', label: 'ยังไม่ออกใบแจ้งหนี้' },
  { value: 'INVOICE_DONE', label: 'ออกใบแจ้งหนี้แล้ว' },
  { value: 'RECEIPT_PENDING', label: 'ยังไม่รับเงิน' },
  { value: 'RECEIPT_DONE', label: 'รับเงินแล้ว' },
]

const {
  completedBookings,
  productLabel,
  destinationLabel,
  weightQtyLabel,
  firstPodImage,
  bookingPhotos,
  documentsForBooking,
  buildExportRow,
  distinctCustomers,
  distinctDrivers,
  distinctDistricts,
  formatBaht,
  formatShortDate,
} = useCompletedJobs(filters)

const { page, perPage, pagedRows } = usePagedRows(completedBookings, 'completed-jobs')
watch(filters, () => (page.value = 1), { deep: true })

const hasActiveDateOrPicks = computed(
  () =>
    !!(
      filters.value.dateFrom ||
      filters.value.dateTo ||
      filters.value.customer ||
      filters.value.driverName ||
      filters.value.docClaim ||
      filters.value.price ||
      filters.value.money ||
      filters.value.fleet ||
      filters.value.site ||
      filters.value.district
    )
)

const clearFilters = () => {
  filters.value = { fleet: undefined, search: filters.value.search, dateFrom: '', dateTo: '', customer: '', driverName: '', docClaim: '', price: '', money: '', site: '', district: '' }
}

const approveLegacyPod = (booking: Booking) => {
  if (!confirm(`ยืนยันว่ารูป POD ของงาน ${bookingRefNo(booking)} ตรงกับข้อมูลในระบบ? (กด "รูป" เพื่อดูรูปก่อนได้)`)) return
  bookingStore.approveLegacyPod(booking.id)
}

/** งานที่ออฟฟิศจบเอง (podReviewStatus undefined) แต่ยังไม่มีรายการไหนแนบ POD เลยสักรูป — ให้แสดงปุ่มแนบ POD แทนขีด "-" */
const hasMissingPod = (booking: Booking) => !firstPodImage(booking)

const podPreview = ref<{ docNo: string; photos: { label: string; url: string }[] } | null>(null)
const openPod = (booking: Booking) => {
  const photos = bookingPhotos(booking)
  podPreview.value = photos.length ? { docNo: bookingRefNo(booking), photos } : null
}

/** งานที่หน้านี้แสดงเป็น DELIVERED เสมอ — Reset ถอยกลับไปเป็น DELIVERING หนึ่งขั้น (reuse bookingStore.resetBookingStatus
 *  ตัวเดียวกับที่ SalesOrderListView.vue ใช้อยู่แล้ว) พองานพ้นสถานะ DELIVERED จะหลุดจากรายการหน้านี้ไปอยู่ในหน้า
 *  "ตารางขนส่ง" (BookingView.vue) แทน ที่ซึ่งแก้ไขงานได้ (ดู BookingActionMenu.vue's v-if edit: status !== 'DELIVERED')
 *  ไม่ลบข้อมูลการส่งของจริง (POD/ผู้รับ/เวลา) หรือแตะเอกสารขายที่ผูกอยู่เลย ตาม resetBookingStatus เดิมทุกประการ */
const resetBooking = (booking: Booking) => {
  const confirmed = confirm(
    `ยืนยัน Reset สถานะงาน ${bookingRefNo(booking)} จาก "${bookingStatusLabel.DELIVERED}" กลับไปเป็น "${bookingStatusLabel.DELIVERING}" เพื่อแก้ไข?\n\nข้อมูลการส่งของที่เกิดขึ้นจริงแล้ว (รูป POD/ชื่อผู้รับ/เวลาส่ง) จะไม่ถูกลบ และเอกสารวางบิล/ใบแจ้งหนี้/ใบเสร็จที่ผูกกับงานนี้ (ถ้ามี) จะไม่ถูกแตะต้องเลย — ต้องไปยกเลิก/แก้ไขจากหน้าเอกสารนั้นโดยตรงถ้าต้องการ\n\nหลัง Reset งานนี้จะย้ายไปแสดงที่หน้า "ตารางขนส่ง" แทน`
  )
  if (!confirmed) return
  const result = bookingStore.resetBookingStatus(booking.id)
  if (!result.ok && result.message) alert(result.message)
}

// --- เลือกหลายรายการ + ลบถาวรพร้อมกัน (เฉพาะ ADMIN) — หน้านี้เดิมไม่มีทางลบ Booking ได้เลยแม้แต่ทีละรายการ
// (ต่างจาก BookingView.vue's BookingActionMenu ที่มีปุ่มลบถาวรต่อแถวอยู่แล้ว) เพิ่ม checkbox ต่อแถวไว้เลือกได้หลายอัน
// แล้วลบทีเดียว กันต้องกดยืนยัน popup ทีละรายการเวลามีของค้างต้องเคลียร์เยอะๆ (เช่น ข้อมูลทดสอบจาก import ผิดพลาด)
const selected = ref<Record<string, boolean>>({})
/** งานที่ติ๊กและยังอยู่ในตัวกรองปัจจุบัน — ตัวเลขบนปุ่มตรงกับจำนวนที่นำออก/ลบจริง แม้เปลี่ยนตัวกรองหลังติ๊กไว้ */
const selectedTargets = computed(() => completedBookings.value.filter((b) => selected.value[b.id]))
// ติ๊กทั้งหมด = เฉพาะแถวในหน้าที่เห็นอยู่ กันลบถาวรโดนงานหน้าอื่นที่มองไม่เห็น
const allVisibleSelected = computed(() => pagedRows.value.length > 0 && pagedRows.value.every((b) => selected.value[b.id]))
const toggleSelectAll = () => {
  const next = !allVisibleSelected.value
  pagedRows.value.forEach((b) => {
    selected.value[b.id] = next
  })
}

/** ติ๊กงาน N แรกตามลำดับในตาราง (ตามตัวกรองปัจจุบัน) แทนที่ที่เลือกไว้เดิม ติ๊กเพิ่ม/เอาออกทีละงานต่อได้ */
const pickCount = ref(1000)
const selectFirstN = () => {
  if (!(pickCount.value >= 1)) return
  selected.value = Object.fromEntries(completedBookings.value.slice(0, Math.floor(pickCount.value)).map((b) => [b.id, true]))
}
const clearSelection = () => {
  selected.value = {}
}

/** นำออกเฉพาะรายการที่ติ๊กเลือก ถ้าไม่ได้เลือกเลยจะนำออกทั้งหมดที่ผ่านตัวกรองอยู่ ณ ตอนนี้ — ลูกค้าใช้ชื่อเต็มเสมอ (ไม่ใช่ชื่อย่อ) */
const exportToExcel = () => {
  const targets = selectedTargets.value.length > 0 ? selectedTargets.value : completedBookings.value
  if (!targets.length) return
  exportRowsToExcel(`งานเสร็จสิ้น_${new Date().toISOString().slice(0, 10)}`, targets.map(buildExportRow), 'งานเสร็จสิ้น')
}

const bulkDeleting = ref(false)
const bulkDeleteSelected = async () => {
  if (!isAdmin.value || bulkDeleting.value) return
  const targets = selectedTargets.value
  if (!targets.length) return

  const preview = targets.slice(0, 20).map((b) => `- ${bookingRefNo(b)} (${b.customer || '-'})`).join('\n')
  const more = targets.length > 20 ? `\n...และอีก ${targets.length - 20} รายการ` : ''
  const confirmed = confirm(
    `⚠️ ลบ Booking ถาวร ${targets.length} รายการ\n\n${preview}${more}\n\nการลบเป็นการลบถาวร ไม่สามารถกู้คืนได้ (รวมเอกสารที่อ้างอิงทุกรายการด้วย)`
  )
  if (!confirmed) return

  bulkDeleting.value = true
  let ok = 0
  const failed: string[] = []
  for (const booking of targets) {
    const result = await bookingStore.hardDeleteBooking(booking.id)
    if (result.ok) {
      ok++
      delete selected.value[booking.id]
    } else {
      failed.push(`${bookingRefNo(booking)}: ${result.message || 'ไม่ทราบสาเหตุ'}`)
    }
  }
  bulkDeleting.value = false
  alert(`ลบสำเร็จ ${ok}/${targets.length} รายการ` + (failed.length ? `\n\nรายการที่ลบไม่สำเร็จ:\n${failed.join('\n')}` : ''))
}
</script>

<style scoped>
.input-field {
  @apply h-10 px-3 border border-border rounded-lg bg-surface text-text text-sm font-medium focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary focus:ring-opacity-20 transition-all;
}

.btn-sm {
  @apply h-8 px-2.5 rounded-lg border border-border bg-surface font-medium text-xs inline-flex items-center gap-1 cursor-pointer hover:bg-surface-2;
}

.card-lg {
  @apply bg-surface border border-border rounded-xl shadow-default p-5;
}
</style>
