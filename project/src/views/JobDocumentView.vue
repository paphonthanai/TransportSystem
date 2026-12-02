<template>
  <div class="space-y-4">
    <div class="flex items-center justify-between flex-wrap gap-3 no-print">
      <button @click="router.back()" class="btn-secondary">
        <span class="material-symbols-rounded text-base">arrow_back</span>
        กลับ
      </button>
      <div v-if="booking" class="flex items-center gap-2">
        <span :class="['text-xs font-semibold px-2 py-1 rounded-full', bookingStatusClass[booking.status]]">{{ bookingStatusLabel[booking.status] }}</span>
        <!-- เที่ยวที่ของคนขับในวันนั้น (ที่เลือกตอนจัดรถ/จาก Excel/ตารางงาน; งานเก่าที่ไม่ได้ตั้งไว้นับตามลำดับเวลาจ่ายงาน) -->
        <span
          v-if="booking.driverName"
          class="text-xs font-bold px-2 py-1 rounded-full bg-indigo-100 text-indigo-700"
          :title="booking.tripSequence !== undefined ? 'เที่ยวที่ตั้งไว้' : 'นับตามลำดับเวลาจ่ายงาน (ยังไม่ได้ตั้งเลขเที่ยว)'"
        >
          เที่ยวที่ {{ bookingStore.tripNumberOf(booking) }}{{ booking.tripSequence === undefined ? ' (อัตโนมัติ)' : '' }}
        </span>
        <span v-for="badge in documentClaimBadges(booking)" :key="badge.label" :class="['text-xs font-semibold px-2 py-1 rounded-full', badge.class]">
          {{ badge.label }}
        </span>
        <button @click="printDoc" class="btn-primary">
          <span class="material-symbols-rounded text-base">print</span>
          พิมพ์เอกสาร
        </button>
      </div>
    </div>

    <div v-if="!booking" class="card-lg text-center text-muted py-12">ไม่พบงาน</div>

    <template v-else>
      <!-- Driver Tracking Timeline (สำหรับ Office ดูความคืบหน้า — ยังไม่มี GPS ใช้ BookingStatus ขับ Timeline ตรงๆ ไม่มี status ชุดใหม่) -->
      <div class="card-lg no-print">
        <div class="text-xs font-bold text-muted uppercase tracking-wide mb-3">ความคืบหน้างาน (Tracking)</div>
        <div class="flex items-center overflow-x-auto pb-1">
          <template v-for="(step, idx) in trackingSteps" :key="step.status">
            <div class="flex flex-col items-center flex-shrink-0 min-w-[84px]">
              <div
                :class="[
                  'w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0',
                  step.state === 'done' ? 'bg-green-600 text-white' : step.state === 'current' ? 'bg-primary text-white' : 'bg-surface-2 text-muted border border-border',
                ]"
              >
                <span v-if="step.state === 'done'" class="material-symbols-rounded text-sm">check</span>
                <span v-else>{{ idx + 1 }}</span>
              </div>
              <div :class="['text-[11px] text-center mt-1 leading-tight', step.state === 'upcoming' ? 'text-muted' : 'text-text font-medium']">{{ step.label }}</div>
            </div>
            <div v-if="idx < trackingSteps.length - 1" :class="['h-0.5 flex-1 min-w-[16px] mx-1', step.state === 'done' ? 'bg-green-600' : 'bg-border']"></div>
          </template>
        </div>
      </div>

      <!-- Printable PO / Work Order Sheet -->
      <div id="print-area" class="print-sheet bg-white text-black rounded-xl shadow-default border border-border p-10 max-w-3xl mx-auto relative">
        <div class="corner-flag"></div>
        <div class="absolute top-2.5 right-3 text-white text-xs font-bold z-10">1</div>

        <div class="flex items-start justify-between mb-6">
          <div class="max-w-[55%] space-y-4">
            <div class="flex items-start gap-3">
              <img v-if="documentSettingsStore.settings.company.logo" :src="documentSettingsStore.settings.company.logo" class="w-12 h-12 object-contain flex-shrink-0" />
              <div>
                <div class="text-base font-bold">{{ documentSettingsStore.settings.company.name }}</div>
                <CompanyInfoLines />
              </div>
            </div>
            <div>
              <div class="text-xs font-bold text-primary mb-0.5">ลูกค้า</div>
              <div class="font-bold text-sm">{{ booking.customer }}</div>
              <div class="text-xs leading-relaxed text-gray-700">{{ customer.address }}{{ customer.zipCode ? ' ' + customer.zipCode : '' }}</div>
              <div class="text-xs text-gray-700">เลขประจำตัวผู้เสียภาษี {{ customer.taxId || '-' }}</div>
            </div>
          </div>

          <div class="text-right flex-shrink-0">
            <div class="text-2xl font-bold text-primary">{{ docTitleTh }}</div>
            <div class="text-xs text-gray-500 mb-3">{{ docTitleEn }}</div>
            <div class="doc-meta-box text-left text-xs w-64">
              <div class="flex justify-between gap-4">
                <span class="text-gray-500">เลขที่ PO ลูกค้า</span>
                <span class="font-semibold text-right max-w-[60%] truncate">{{ booking.reference || '-' }}</span>
              </div>
              <div class="flex justify-between gap-4">
                <span class="text-gray-500">เลขที่ใบปล่อยรถ</span>
                <span class="font-semibold">{{ booking.releaseNo || '-' }}</span>
              </div>
              <div class="flex justify-between gap-4">
                <span class="text-gray-500">วันที่ออกเอกสาร</span>
                <span class="font-semibold">{{ formatDate(booking.createdAt) }}</span>
              </div>
              <div v-if="booking.shipDate" class="flex justify-between gap-4">
                <span class="text-gray-500">วันที่ขนส่ง</span>
                <span class="font-semibold">{{ formatDate(booking.shipDate) }}</span>
              </div>
            </div>
          </div>
        </div>

        <table class="w-full text-sm border border-gray-400 mb-4">
          <thead class="bg-gray-100">
            <tr>
              <th class="border border-gray-400 px-2 py-1 text-left w-8">#</th>
              <th class="border border-gray-400 px-2 py-1 text-left">รายละเอียด (ปลายทาง / สินค้า)</th>
              <th class="border border-gray-400 px-2 py-1 text-right w-20">ปริมาณ</th>
              <th class="border border-gray-400 px-2 py-1 text-left w-16">หน่วย</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) in productRows" :key="row.destinationName + row.product + i">
              <td class="border border-gray-400 px-2 py-1">{{ row.seq }}</td>
              <td class="border border-gray-400 px-2 py-1">
                {{ row.destinationName }} ({{ row.province }} · {{ row.district }}) · {{ row.product }}
                <span v-if="row.jobType" class="text-xs text-gray-600">· {{ jobTypeCode(row.jobType) }}</span>
              </td>
              <td class="border border-gray-400 px-2 py-1 text-right">{{ row.qty }}</td>
              <td class="border border-gray-400 px-2 py-1">{{ row.unit }}</td>
            </tr>
            <tr v-for="n in fillerRows" :key="'filler' + n">
              <td class="border border-gray-400 px-2 py-1 h-7">&nbsp;</td>
              <td class="border border-gray-400 px-2 py-1"></td>
              <td class="border border-gray-400 px-2 py-1"></td>
              <td class="border border-gray-400 px-2 py-1"></td>
            </tr>
            <tr v-for="s in qtySummaryRows" :key="'sum-' + s.unit" class="font-semibold bg-gray-50">
              <td class="border border-gray-400 px-2 py-1"></td>
              <td class="border border-gray-400 px-2 py-1 text-right">รวม</td>
              <td class="border border-gray-400 px-2 py-1 text-right">{{ s.qty }}</td>
              <td class="border border-gray-400 px-2 py-1">{{ s.unit }}</td>
            </tr>
          </tbody>
        </table>

        <div class="flex justify-between items-start mb-6">
          <div class="text-sm">
            <div class="text-gray-600 text-xs">จำนวนเงินเป็นตัวอักษร</div>
            <div class="font-semibold">({{ grandTotal > 0 ? bahtText(grandTotal) : PRICE_NOT_SET_LABEL }})</div>
          </div>
          <div class="w-64 text-sm space-y-1">
            <div class="flex justify-between">
              <span class="text-gray-600">รวมเป็นเงิน</span>
              <span>{{ priceCellText(booking.tripFee, formatBaht) }}</span>
            </div>
            <div v-if="discountTotal > 0" class="flex justify-between">
              <span class="text-gray-600">ส่วนลดรวม</span>
              <span>-{{ formatBaht(discountTotal) }}</span>
            </div>
            <div v-if="showVatRow" class="flex justify-between">
              <span class="text-gray-600">ภาษีมูลค่าเพิ่ม{{ booking.vatRate ? ` ${booking.vatRate}%` : '' }}</span>
              <span>{{ formatBaht(vatAmount) }}</span>
            </div>
            <div class="flex justify-between font-bold border-t border-black pt-1">
              <span>จำนวนเงินรวมทั้งสิ้น</span>
              <span>{{ priceCellText(grandTotal, formatBaht) }}</span>
            </div>
          </div>
        </div>

        <div class="grid grid-cols-2 gap-8 text-sm mt-16">
          <div>
            <div class="font-semibold mb-8">ในนาม {{ booking.customer }}</div>
            <div class="grid grid-cols-2 gap-4 text-center">
              <div class="border-t border-gray-500 pt-2">ผู้สั่งซื้อ / ผู้อนุมัติ</div>
              <div class="border-t border-gray-500 pt-2">วันที่</div>
            </div>
          </div>
          <div class="relative">
            <img
              v-if="documentSettingsStore.settings.company.stamp"
              :src="documentSettingsStore.settings.company.stamp"
              class="w-14 h-14 object-contain absolute right-6 -top-12 opacity-90"
            />
            <div class="font-semibold mb-8">ในนาม {{ documentSettingsStore.settings.company.name }}</div>
            <div class="grid grid-cols-2 gap-4 text-center">
              <div class="border-t border-gray-500 pt-2">ผู้เสนอราคา</div>
              <div class="border-t border-gray-500 pt-2">วันที่</div>
            </div>
          </div>
        </div>
      </div>

      <!-- เอกสารที่เกี่ยวข้อง -->
      <div v-if="relatedBatchId || relatedInvoice" class="flex flex-wrap gap-2 no-print">
        <button v-if="relatedBatchId" @click="router.push(`/billing?batch=${relatedBatchId}`)" class="btn-sm">
          <span class="material-symbols-rounded text-base">receipt_long</span>
          ดูรายการวางบิล
        </button>
        <button v-if="relatedInvoice" @click="router.push(`/documents/${relatedInvoice.id}`)" class="btn-sm">
          <span class="material-symbols-rounded text-base">description</span>
          ดูใบแจ้งหนี้
        </button>
      </div>

      <!-- ข้อมูลลูกค้า -->
      <div class="card-lg no-print">
        <h3 class="font-semibold text-text mb-3">ข้อมูลลูกค้า</h3>
        <div class="text-sm mb-4">
          <div class="font-bold text-text">{{ booking.customer }}</div>
          <div class="text-muted">{{ customer.address }}{{ customer.zipCode ? ' ' + customer.zipCode : '' }}</div>
          <div class="text-muted">เลขประจำตัวผู้เสียภาษี: {{ customer.taxId || '-' }}</div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3 text-sm">
          <div>
            <div class="text-muted text-xs">เลขที่ PO ลูกค้า</div>
            <template v-if="refEditing === 'reference'">
              <input v-model="refDraft" class="input-field h-8 px-2 text-sm w-full max-w-[14rem]" @keyup.enter="saveRef" />
              <span class="flex gap-1 mt-1">
                <button @click="saveRef" class="btn-primary h-8 px-3 text-xs">บันทึก</button>
                <button @click="refEditing = null" class="btn-secondary h-8 px-3 text-xs">ยกเลิก</button>
              </span>
              <span v-if="refError" class="block text-xs text-red-600 mt-1">{{ refError }}</span>
            </template>
            <div v-else class="font-semibold text-text flex items-center gap-2 flex-wrap">
              {{ booking.reference || '-' }}
              <button v-if="!refBlockedReason" @click="startEditRef('reference')" class="inline-flex items-center gap-0.5 text-xs font-normal text-primary hover:underline" title="แก้เลขที่ PO ลูกค้า">
              <span class="material-symbols-rounded text-sm">edit</span>
              แก้
            </button>
            </div>
          </div>
          <div>
            <div class="text-muted text-xs">เลขที่ใบปล่อยรถ</div>
            <div class="font-semibold text-text">{{ booking.releaseNo || '-' }}</div>
          </div>
          <div>
            <div class="text-muted text-xs">รายละเอียด</div>
            <div class="font-semibold text-text">{{ booking.description || '-' }}</div>
          </div>
        </div>
      </div>

      <!-- ข้อมูลต้นทาง-ปลายทาง -->
      <div class="card-lg no-print">
        <h3 class="font-semibold text-text mb-3">ข้อมูลต้นทาง-ปลายทาง</h3>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          <div><span class="text-muted">ต้นทาง:</span> {{ booking.origin || '-' }}</div>
          <div><span class="text-muted">เส้นทาง:</span> {{ booking.route || '-' }}</div>
          <div>
            <span class="text-muted">เลขชิพเม้น:</span>
            <template v-if="refEditing === 'shipmentNo'">
              <input v-model="refDraft" class="input-field h-8 px-2 text-sm w-full max-w-[14rem]" @keyup.enter="saveRef" />
              <span class="flex gap-1 mt-1">
                <button @click="saveRef" class="btn-primary h-8 px-3 text-xs">บันทึก</button>
                <button @click="refEditing = null" class="btn-secondary h-8 px-3 text-xs">ยกเลิก</button>
              </span>
              <span v-if="refError" class="block text-xs text-red-600 mt-1">{{ refError }}</span>
            </template>
            <span v-else class="inline-flex items-center gap-2 flex-wrap">
              {{ booking.shipmentNo || '-' }}
              <button v-if="!refBlockedReason" @click="startEditRef('shipmentNo')" class="inline-flex items-center gap-0.5 text-xs font-normal text-primary hover:underline" title="แก้เลขชิพเม้น">
              <span class="material-symbols-rounded text-sm">edit</span>
              แก้
            </button>
            </span>
          </div>
          <div v-for="f in extraRefFields" :key="f.field">
            <span class="text-muted">{{ f.label }}:</span>
            <template v-if="refEditing === f.field">
              <input v-model="refDraft" class="input-field h-8 px-2 text-sm w-full max-w-[14rem]" @keyup.enter="saveRef" />
              <span class="flex gap-1 mt-1">
                <button @click="saveRef" class="btn-primary h-8 px-3 text-xs">บันทึก</button>
                <button @click="refEditing = null" class="btn-secondary h-8 px-3 text-xs">ยกเลิก</button>
              </span>
              <span v-if="refError" class="block text-xs text-red-600 mt-1">{{ refError }}</span>
            </template>
            <span v-else class="inline-flex items-center gap-2 flex-wrap">
              {{ f.display() }}
              <button v-if="!refBlockedReason" @click="startEditRef(f.field)" class="inline-flex items-center gap-0.5 text-xs font-normal text-primary hover:underline" :title="`แก้${f.label}`">
              <span class="material-symbols-rounded text-sm">edit</span>
              แก้
            </button>
            </span>
          </div>
        </div>
      </div>

      <!-- ข้อมูลรถ-คนขับ -->
      <div class="card-lg no-print">
        <h3 class="font-semibold text-text mb-3">ข้อมูลรถ-คนขับ</h3>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          <!-- ทะเบียน/คนขับ: แก้ผ่านหน้าต่าง "จัดรถ / เปลี่ยนคนขับ/รถ" ในหน้า Booking (คำนวณเรทน้ำมัน/เลขไมล์/คนขับในแอปให้ครบ)
               ได้จนกว่าจะส่งของเสร็จ — หลังจากนั้นผูกกับรายได้คนขับ/รายได้รถแล้วจึงไม่เปิดให้เปลี่ยน -->
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-muted">ทะเบียนรถ:</span> {{ booking.plate || '-' }}
            <button v-if="canChangeVehicle" @click="goChangeVehicle" class="inline-flex items-center gap-0.5 text-xs font-normal text-primary hover:underline" title="เปลี่ยนรถ/คนขับ">
              <span class="material-symbols-rounded text-sm">edit</span>
              แก้
            </button>
          </div>
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-muted">คนขับ:</span> {{ booking.driverName || '-' }}
            <button v-if="canChangeVehicle" @click="goChangeVehicle" class="inline-flex items-center gap-0.5 text-xs font-normal text-primary hover:underline" title="เปลี่ยนรถ/คนขับ">
              <span class="material-symbols-rounded text-sm">edit</span>
              แก้
            </button>
            <span v-if="booking.status === 'DELIVERED' && canEditBookingRole" class="text-xs text-muted">(เปลี่ยนรถ/คนขับได้ก่อนส่งของเสร็จเท่านั้น)</span>
          </div>
          <div v-if="booking.dispatchedAt"><span class="text-muted">วันที่จ่ายงาน:</span> {{ formatDate(booking.dispatchedAt) }}</div>
          <div v-if="booking.transitStartedAt"><span class="text-muted">วันที่เริ่มขนส่ง:</span> {{ formatDate(booking.transitStartedAt) }}</div>
          <div v-if="booking.completedAt" class="flex items-center gap-2 flex-wrap">
            <span class="text-muted">วันที่ส่งของสำเร็จ:</span>
            <template v-if="completedDateEditing">
              <input v-model="completedDateValue" type="date" :max="todayInputValue" class="input-field h-8 px-2 text-sm" />
              <span class="text-xs font-semibold text-text" title="ช่องวันที่แสดงตามภาษาของเบราว์เซอร์ (อาจเป็น เดือน/วัน/ปี) — ตรวจวันที่ที่จะบันทึกจากตรงนี้">= {{ completedDatePreview }}</span>
              <button @click="saveCompletedDate" class="btn-primary h-8 px-3 text-xs">บันทึก</button>
              <button @click="completedDateEditing = false" class="btn-secondary h-8 px-3 text-xs">ยกเลิก</button>
              <span v-if="completedDateError" class="basis-full text-xs text-red-600">{{ completedDateError }}</span>
              <span v-if="issuedDocsLabel" class="basis-full text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                ⚠ งานนี้ออก{{ issuedDocsLabel }}ไปแล้ว — เอกสารที่ออกไปแล้วจะยังแสดงวันที่เดิม ถ้าต้องให้เอกสารใช้วันที่ใหม่ ต้องยกเลิกแล้วออกเอกสารใหม่
              </span>
            </template>
            <template v-else>
              {{ formatDate(booking.completedAt) }}
              <span v-if="booking.status === 'DELIVERED' && completedDateBlockedReason" class="text-xs text-muted">({{ completedDateBlockedReason }})</span>
              <button
                v-else-if="booking.status === 'DELIVERED'"
                @click="startEditCompletedDate"
                class="inline-flex items-center gap-0.5 text-xs text-primary hover:underline"
                title="แก้วันที่ส่งของสำเร็จ"
              >
                <span class="material-symbols-rounded text-sm">edit</span>
                แก้
              </button>
            </template>
          </div>
          <div v-if="booking.odometerBefore !== undefined"><span class="text-muted">เลขไมล์เริ่มต้น:</span> {{ booking.odometerBefore }} กม.</div>
          <div v-if="booking.odometerAfter !== undefined"><span class="text-muted">เลขไมล์สิ้นสุด:</span> {{ booking.odometerAfter }} กม.</div>
        </div>
        <div v-if="mileageSummary" class="border-t border-border mt-3 pt-3">
          <div class="text-xs font-bold text-muted uppercase tracking-wide mb-2">สรุประยะทาง/น้ำมัน</div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm bg-surface-2 rounded-lg p-3 border border-border">
            <div>ระยะทางเที่ยวนี้: <span class="font-semibold text-text">{{ mileageSummary.distanceKm }} กม.</span></div>
            <div>สะสม: <span class="font-semibold text-text">{{ mileageSummary.cumulativeKm }} กม.</span></div>
            <div>เฉลี่ย: <span class="font-semibold text-text">{{ mileageSummary.avgKmPerLiter ?? '-' }} กม./ลิตร</span></div>
            <div>น้ำมันที่กำหนด: <span class="font-semibold text-text">{{ mileageSummary.standardFuelLiters ?? '-' }} ล.</span></div>
            <div class="sm:col-span-2">
              ชดเชยน้ำมัน:
              <span :class="['font-semibold', (mileageSummary.fuelCompensation ?? 0) >= 0 ? 'text-green-700' : 'text-red-700']">
                {{ mileageSummary.fuelCompensation !== null ? formatBaht(mileageSummary.fuelCompensation) : '-' }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- รายการขนส่ง -->
      <div v-if="booking.items.length" class="card-lg no-print">
        <h3 class="font-semibold text-text mb-3">รายการขนส่ง</h3>
        <div class="space-y-2">
          <div
            v-for="(item, idx) in booking.items"
            :key="item.id"
            class="text-sm bg-surface-2 rounded-lg p-3 border border-border space-y-1"
          >
            <div class="font-semibold text-text flex items-center justify-between">
              <span>{{ idx + 1 }}. {{ item.siteName }}</span>
              <span :class="item.deliveryStatus === 'DELIVERED' ? 'text-green-600' : 'text-amber-600'" class="text-xs font-semibold">
                {{ item.deliveryStatus === 'DELIVERED' ? `ส่งแล้ว (ผู้รับ: ${item.deliveredBy})` : 'รอส่ง' }}
              </span>
            </div>
            <div class="text-xs text-muted">{{ item.province }} · {{ item.district }}</div>
            <div><span class="text-muted">สินค้า:</span> {{ item.product }} {{ item.qty }} {{ item.unit }}</div>
            <div v-for="(ep, epIdx) in item.extraProducts || []" :key="epIdx">
              <span class="text-muted">สินค้าอื่น:</span> {{ ep.product }} {{ ep.qty }} {{ ep.unit }}
            </div>
            <div><span class="text-muted">เวลาลงสินค้า:</span> {{ loadingTimeOf(booking, item) || '-' }}</div>
            <div v-if="booking.category === 'cements'">
              <span class="text-muted">ประเภท:</span>
              <span :class="item.jobType ? 'font-semibold' : 'text-amber-700'">{{ jobTypeCode(item.jobType) || 'ยังไม่ระบุ' }}</span>
            </div>
            <div><span class="text-muted">ต้นทาง:</span> {{ item.pickupOriginName || booking.origin || '-' }}</div>
            <div><span class="text-muted">ผู้ติดต่อ:</span> {{ item.siteContactName || '-' }} {{ item.sitePhone ? '· ' + item.sitePhone : '' }}</div>
            <div>
              <span class="text-muted">พิกัด:</span>
              {{ item.latitude !== undefined && item.longitude !== undefined ? `${item.latitude}, ${item.longitude}` : item.mapUrl || '-' }}
            </div>
            <div v-if="isMulti" class="font-semibold text-text">
              <span class="text-muted font-normal">ค่าเที่ยว:</span>
              {{ formatBaht(item.tripFee || 0) }} x {{ item.tripCount || 1 }} = {{ formatBaht((item.tripFee || 0) * (item.tripCount || 1)) }}
            </div>

            <!-- POD ต่อรายการ — แนบ/เปลี่ยนได้เฉพาะรายการที่ส่งของแล้ว (deliveryStatus=DELIVERED) ไม่บังคับต้องมี
                 "ยืนยันแล้ว" = มี podImage แล้วเท่านั้น ไม่มี field สถานะแยก (ดู stores/booking.ts's confirmPodImage) -->
            <div v-if="item.deliveryStatus === 'DELIVERED'" class="pt-1 space-y-1.5">
              <img
                v-if="item.podImage"
                :src="item.podImage"
                class="w-full max-h-32 object-contain rounded border border-border cursor-zoom-in"
                title="กดเพื่อขยาย / ดาวน์โหลด"
                @click="openImage(item.podImage, 'POD - ' + item.siteName)"
              />
              <div class="flex items-center justify-between gap-2">
                <span :class="['text-xs font-semibold px-2 py-1 rounded-full', item.podImage ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700']">
                  {{ item.podImage ? 'ยืนยันแล้ว (มี POD)' : 'ยังไม่มี POD' }}
                </span>
                <label class="btn-sm cursor-pointer">
                  <span class="material-symbols-rounded text-base">{{ item.podImage ? 'sync' : 'add_a_photo' }}</span>
                  {{ podUploadingItemId === item.id ? 'กำลังบันทึก...' : item.podImage ? 'เปลี่ยนรูป' : 'แนบรูป POD' }}
                  <input type="file" accept="image/*" class="hidden" :disabled="podUploadingItemId === item.id" @change="onPodFileSelected(item, $event)" />
                </label>
              </div>
              <div v-if="podErrorByItemId[item.id]" class="text-xs text-red-600 flex items-center gap-1">
                <span class="material-symbols-rounded text-sm">error</span>
                {{ podErrorByItemId[item.id] }}
              </div>
              <!-- รูปใบส่งของ — คนขับถ่ายจากแอป หรือออฟฟิศแนบให้ทีหลังตรงนี้ (ไม่บังคับ) -->
              <img
                v-if="item.deliveryNoteImage"
                :src="item.deliveryNoteImage"
                class="w-full max-h-32 object-contain rounded border border-border cursor-zoom-in"
                title="กดเพื่อขยาย / ดาวน์โหลด"
                @click="openImage(item.deliveryNoteImage, 'ใบส่งของ - ' + item.siteName)"
              />
              <div class="flex items-center justify-between gap-2">
                <span :class="['text-xs font-semibold px-2 py-1 rounded-full', item.deliveryNoteImage ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600']">
                  {{ item.deliveryNoteImage ? 'มีรูปใบส่งของ' : 'ยังไม่มีรูปใบส่งของ' }}
                </span>
                <label class="btn-sm cursor-pointer">
                  <span class="material-symbols-rounded text-base">{{ item.deliveryNoteImage ? 'sync' : 'add_a_photo' }}</span>
                  {{ photoBusyKey === 'note-' + item.id ? 'กำลังอัปโหลด...' : item.deliveryNoteImage ? 'เปลี่ยนรูปใบส่งของ' : 'แนบรูปใบส่งของ' }}
                  <input type="file" accept="image/*" class="hidden" :disabled="!!photoBusyKey" @change="onOfficePhoto('note', item, $event)" />
                </label>
              </div>
            </div>
          </div>
        </div>
        <div v-if="isMulti" class="text-sm text-text mt-2 text-right font-semibold">
          รวมค่าเที่ยวทั้งงาน: {{ priceCellText(booking.tripFee, formatBaht) }}
        </div>
      </div>

      <!-- ราคา/ค่าใช้จ่าย -->
      <div class="card-lg no-print space-y-3">
        <div class="flex items-center justify-between">
          <h3 class="font-semibold text-text">ราคา/ค่าใช้จ่าย</h3>
        </div>
        <div v-if="isMulti" class="text-[11px] text-muted -mt-2">
          งานนี้แยกค่าเที่ยวตามปลายทาง — แก้ไขราคาแบบแยกปลายทางได้ที่หน้าแก้ไขงาน (ปุ่มแก้ไขงานในรายการงาน)
        </div>
        <div v-if="!isEditing" class="grid grid-cols-1 gap-3">
          <div class="bg-surface-2 rounded-lg p-3">
            <div class="text-xs text-muted mb-1">ค่าเที่ยว</div>
            <div class="font-bold text-text flex items-center gap-2 flex-wrap">
              {{ formatBaht(booking.tripFee) }}
              <button v-if="canEditPrice" @click="startEdit" class="inline-flex items-center gap-0.5 text-xs font-normal text-primary hover:underline" title="แก้ค่าเที่ยว">
                <span class="material-symbols-rounded text-sm">edit</span>
                แก้
              </button>
              <span v-else-if="!isMulti && priceBlockedReason" class="text-xs font-normal text-muted">({{ priceBlockedReason }})</span>
            </div>
          </div>
        </div>
        <div v-else class="grid grid-cols-1 gap-3">
          <div>
            <label class="block text-xs font-semibold text-muted mb-1">ค่าเที่ยว</label>
            <input v-model.number="priceForm.tripFee" type="number" class="input-field w-full" />
          </div>
          <div class="flex justify-end gap-2">
            <button @click="isEditing = false" class="btn-secondary">ยกเลิก</button>
            <button @click="savePrice" class="btn-sm text-primary">
              <span class="material-symbols-rounded text-base">save</span>
              บันทึกราคา
            </button>
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div class="bg-surface-2 rounded-lg p-3">
            <div class="text-xs text-muted mb-1">น้ำมัน</div>
            <div class="font-bold text-text">{{ booking.fuelLiters || 0 }} ล. x {{ formatBaht(booking.fuelRate) }}</div>
            <div v-if="booking.fuelRatePriceDate" class="text-[11px] text-muted mt-0.5">ราคาน้ำมันประจำวันที่ {{ booking.fuelRatePriceDate }}</div>
            <div v-else-if="booking.fuelRateManual" class="text-[11px] text-muted mt-0.5">เรทกรอกเอง</div>
            <div v-else-if="!(booking.fuelRate > 0)" class="text-[11px] text-amber-700 mt-0.5">ยังไม่มีราคาน้ำมันของวันนี้ในประวัติราคา</div>
          </div>
          <div class="bg-surface-2 rounded-lg p-3">
            <div class="text-xs text-muted mb-1">เบี้ยเลี้ยง</div>
            <div class="font-bold text-text flex items-center gap-2 flex-wrap">
              {{ formatBaht(booking.allowance) }}
              <template v-if="booking.status === 'DELIVERED'">
                <button v-if="!driverIncomeBlockedReason" @click="driverIncomeTarget = booking" class="inline-flex items-center gap-0.5 text-xs font-normal text-primary hover:underline" title="แก้เบี้ยเลี้ยง/เพิ่ม-ลดหนี้ของงานที่จบแล้ว">
                <span class="material-symbols-rounded text-sm">edit</span>
                แก้
              </button>
                <span v-else class="text-xs font-normal text-muted">({{ driverIncomeBlockedReason }})</span>
              </template>
            </div>
          </div>
          <div v-if="booking.finalAllowance !== undefined" class="bg-primary text-white rounded-lg p-3 sm:col-span-2">
            <div class="text-xs opacity-90 mb-1">เบี้ยเลี้ยงสุทธิ</div>
            <div class="font-bold">{{ formatBaht(booking.finalAllowance) }}</div>
            <div v-for="adj in booking.debtAdjustments || []" :key="adj.id" class="text-[11px] opacity-90 mt-0.5">
              {{ adj.label || 'เพิ่ม/ลดหนี้' }}: {{ adj.amount > 0 ? '-' : '+' }}{{ formatBaht(Math.abs(adj.amount)) }}
            </div>
          </div>
        </div>

        <div v-if="booking.extraCharges?.length">
          <div class="text-xs font-semibold text-muted mb-1">ค่าใช้จ่ายเพิ่มเติม (extra)</div>
          <div v-for="extra in booking.extraCharges" :key="extra.id" class="flex items-center justify-between text-sm py-1 border-b border-border last:border-0">
            <span class="text-text">{{ extra.label }}</span>
            <span class="text-text">{{ formatBaht(extra.amount) }}</span>
          </div>
        </div>

        <div v-if="booking.debtAdjustments?.length">
          <div class="text-xs font-semibold text-muted mb-1">รายการเพิ่ม/ลดหนี้</div>
          <div v-for="adj in booking.debtAdjustments" :key="adj.id" class="flex items-center justify-between text-sm py-1 border-b border-border last:border-0">
            <span class="text-text">{{ adj.label || '-' }}</span>
            <span :class="adj.amount >= 0 ? 'text-red-500' : 'text-green-600'">{{ adj.amount >= 0 ? '-' : '+' }}{{ formatBaht(Math.abs(adj.amount)) }}</span>
          </div>
        </div>
      </div>

      <!-- รูปที่ออฟฟิศแนบให้คนขับดู (แนบตอนจัดรถ หรือเพิ่ม/ลบที่นี่ภายหลัง) -->
      <div v-if="canEditBookingRole || booking.driverAttachments?.length" class="card-lg no-print space-y-2">
        <h3 class="font-semibold text-text">รูปแนบให้คนขับดู</h3>
        <BookingPhotoList :booking="booking" :editable="canEditBookingRole" />
      </div>

      <!-- รูปที่คนขับแนบเพิ่มเองจากแอป -->
      <div v-if="booking.driverPhotos?.length" class="card-lg no-print space-y-2">
        <h3 class="font-semibold text-text">รูปเพิ่มเติมจากคนขับ</h3>
        <BookingPhotoList :booking="booking" field="driverPhotos" />
      </div>

      <!-- รูปตอนขึ้นสินค้า — คนขับถ่ายจากแอป ถ้าไม่ได้ถ่ายออฟฟิศแนบให้ที่นี่ (ไม่บังคับ) -->
      <div v-if="booking.status !== 'WAITING_DISPATCH'" class="card-lg no-print space-y-2">
        <h3 class="font-semibold text-text">รูปตอนขึ้นสินค้า</h3>
        <img
          v-if="booking.loadingImage"
          :src="booking.loadingImage"
          class="w-full max-h-64 object-contain rounded-lg border border-border cursor-zoom-in"
          title="กดเพื่อขยาย / ดาวน์โหลด"
          @click="openImage(booking.loadingImage, 'รูปขึ้นสินค้า')"
        />
        <label class="btn-sm cursor-pointer inline-flex">
          <span class="material-symbols-rounded text-base">{{ booking.loadingImage ? 'sync' : 'add_a_photo' }}</span>
          {{ photoBusyKey === 'loading' ? 'กำลังอัปโหลด...' : booking.loadingImage ? 'เปลี่ยนรูป' : 'แนบรูปขึ้นสินค้า' }}
          <input type="file" accept="image/*" class="hidden" :disabled="!!photoBusyKey" @change="onOfficePhoto('loading', undefined, $event)" />
        </label>
        <div v-if="officePhotoError" class="text-xs text-red-600">{{ officePhotoError }}</div>
      </div>

      <!-- POD: รูปหลักฐานการส่งมอบทั้งหมด + ปุ่มดำเนินการ (จบงาน / ยืนยัน POD / ยืนยันการจบงาน) ไว้การ์ดเดียวกัน
           กติกาเดียวกับเมนู "⋮" ของตารางหน้า Booking — แนบ/เปลี่ยนรูป POD รายจุดส่งยังทำที่การ์ดรายการสินค้าด้านบน -->
      <div v-if="podPhotos.length || actionHint" class="card-lg no-print space-y-3">
        <h3 class="font-semibold text-text">รูปหลักฐานการส่งมอบสินค้า (POD)</h3>
        <div v-if="podPhotos.length" class="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <figure v-for="photo in podPhotos" :key="photo.src" class="space-y-1">
            <img
              :src="photo.src"
              :alt="photo.label"
              class="w-full h-32 object-contain rounded-lg border border-border bg-white cursor-zoom-in"
              title="กดเพื่อขยาย / ดาวน์โหลด"
              @click="openImage(photo.src, photo.label)"
            />
            <figcaption class="text-xs text-muted truncate" :title="photo.label">{{ photo.label }}</figcaption>
          </figure>
        </div>
        <div v-else class="text-sm text-muted">ยังไม่มีรูป POD</div>

        <div v-if="actionHint" class="border-t border-border pt-3 flex items-center justify-between gap-3 flex-wrap">
          <div class="min-w-0 text-sm text-text">{{ actionHint }}</div>
          <div class="flex flex-wrap items-center gap-2">
            <button
              v-if="canComplete"
              type="button"
              :disabled="!!completeBlockedReason"
              :title="completeBlockedReason ? 'จบงานไม่ได้: ' + completeBlockedReason : 'จบงานโดยออฟฟิศ'"
              class="btn-primary disabled:opacity-40 disabled:cursor-not-allowed"
              @click="completeTarget = booking"
            >
              <span class="material-symbols-rounded text-base">task_alt</span>
              จบงาน{{ booking.status === 'IN_TRANSIT' || booking.status === 'DELIVERING' ? '' : ' (ข้ามขั้นตอน)' }}
            </button>
            <button v-if="canApprovePod || canReviewLegacyPod" type="button" class="btn-primary" @click="approvePod">
              <span class="material-symbols-rounded text-base">check_circle</span>
              {{ canReviewLegacyPod ? 'ยืนยัน POD' : 'ยืนยัน POD และจบงาน' }}
            </button>
            <button
              v-if="canConfirmCompletion"
              type="button"
              :disabled="!!confirmBlockedReason"
              :title="confirmBlockedReason ? 'ข้อมูลยังไม่ครบ: ' + confirmBlockedReason : 'ยืนยันการจบงาน (ขั้นสุดท้ายก่อนวางบิล)'"
              class="btn-primary disabled:opacity-40 disabled:cursor-not-allowed"
              @click="confirmCompletion"
            >
              <span class="material-symbols-rounded text-base">flag_circle</span>
              ยืนยันการจบงาน
            </button>
          </div>
          <div v-if="canComplete && completeBlockedReason" class="basis-full text-xs text-amber-700">จบงานไม่ได้: {{ completeBlockedReason }} — แก้ที่ "แก้ไขงาน" ก่อน</div>
          <div v-else-if="canConfirmCompletion && confirmBlockedReason" class="basis-full text-xs text-amber-700">ข้อมูลยังไม่ครบ: {{ confirmBlockedReason }}</div>
        </div>
      </div>

      <!-- เงื่อนไขลูกค้า (คนขับเห็น) -->
      <div class="card-lg no-print">
        <div class="flex items-center justify-between gap-3 mb-3">
          <h3 class="font-semibold text-text">เงื่อนไขลูกค้า <span class="text-xs font-normal text-amber-700">(คนขับเห็นในแอป)</span></h3>
        </div>
        <template v-if="conditionEditing">
          <textarea v-model="conditionDraft" rows="3" class="input-field w-full" placeholder="ขึ้นบรรทัดใหม่ = ข้อใหม่ · ลบข้อความทั้งหมดแล้วกดบันทึก = ล้างเงื่อนไข"></textarea>
          <div class="flex justify-end gap-2 mt-2">
            <button type="button" class="btn-sm" @click="conditionEditing = false">ยกเลิก</button>
            <button type="button" class="btn-primary" @click="saveCondition">บันทึก</button>
          </div>
        </template>
        <div v-else class="text-sm text-text">
          <span class="whitespace-pre-wrap">{{ booking.customerCondition || '-' }}</span>
          <button @click="startConditionEdit" class="ml-2 inline-flex items-center gap-0.5 text-xs font-normal text-primary hover:underline" title="แก้เงื่อนไขลูกค้า">
            <span class="material-symbols-rounded text-sm">edit</span>
            แก้
          </button>
        </div>
      </div>

      <!-- หมายเหตุ -->
      <div class="card-lg no-print">
        <div class="flex items-center justify-between gap-3 mb-3">
          <h3 class="font-semibold text-text">หมายเหตุ <span class="text-xs font-normal text-muted">(ภายในออฟฟิศ คนขับไม่เห็น)</span></h3>
        </div>
        <template v-if="noteEditing">
          <textarea v-model="noteDraft" rows="3" class="input-field w-full" placeholder="ลบข้อความทั้งหมดแล้วกดบันทึก = ล้างหมายเหตุ"></textarea>
          <div class="flex justify-end gap-2 mt-2">
            <button type="button" class="btn-sm" @click="noteEditing = false">ยกเลิก</button>
            <button type="button" class="btn-primary" @click="saveNote">บันทึก</button>
          </div>
        </template>
        <div v-else class="text-sm text-text">
          <span class="whitespace-pre-wrap">{{ booking.note || '-' }}</span>
          <button @click="startNoteEdit" class="ml-2 inline-flex items-center gap-0.5 text-xs font-normal text-primary hover:underline" title="แก้หมายเหตุ">
                <span class="material-symbols-rounded text-sm">edit</span>
                แก้
              </button>
        </div>
      </div>

      <!-- ประวัติ -->
      <div class="card-lg no-print">
        <h3 class="font-semibold text-text mb-3">ประวัติ</h3>
        <EntityTimeline :booking-id="booking.id" />
      </div>
    </template>

    <!-- ดูรูปเต็มจอ (ขยาย/ดาวน์โหลด) และไดอะล็อกจบงาน -->
    <ImageLightbox :image="lightbox" @close="lightbox = null" />
    <BookingCompleteDialog :booking="completeTarget" @close="completeTarget = null" @done="backToBooking" />
    <DriverIncomeEditDialog :booking="driverIncomeTarget" @close="driverIncomeTarget = null" />
  </div>
</template>

<script setup lang="ts">
import { bookingProductNames } from '@/utils/bookingProducts'
import CompanyInfoLines from '@/components/documents/CompanyInfoLines.vue'
import { bookingDocNo, bookingRefNo } from '@/utils/customerShipment'
import { jobTypeCode } from '@/utils/jobType'
import { loadingTimeOf } from '@/utils/loadingTime'
import { ref, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useBookingStore } from '@/stores/booking'
import { useAuthStore } from '@/stores/auth'
import { useDocumentSettingsStore } from '@/stores/documentSettings'
import { useCustomerStore } from '@/stores/customers'
import { useFuelRateStore } from '@/stores/fuelRates'
import { useVehiclesStore } from '@/stores/vehicles'
import { bahtText } from '@/utils/companyInfo'
import { bookingStatusLabel, bookingStatusClass, documentClaimBadges } from '@/utils/bookingStatus'
import { computeRowDiscountBaht, computeRowAmount, computeRowVat } from '@/utils/documentTotals'
import { uploadJobPhoto, photoPaths } from '@/utils/photoUpload'
import { priceCellText, PRICE_NOT_SET_LABEL } from '@/utils/priceDisplay'
import { toDateInputValue, fromDateInputValue, localDateFromInput } from '@/utils/dateRanges'
import EntityTimeline from '@/components/shared/EntityTimeline.vue'
import ImageLightbox from '@/components/shared/ImageLightbox.vue'
import BookingPhotoList from '@/components/booking/BookingPhotoList.vue'
import BookingCompleteDialog from '@/components/booking/BookingCompleteDialog.vue'
import DriverIncomeEditDialog from '@/components/booking/DriverIncomeEditDialog.vue'
import { bookingCompletionIssues, describeCompletionIssues, STATIC_COMPLETION_CODES } from '@/utils/bookingCompletion'
import type { Booking, BookingStatus, JobItem } from '@/types'

const route = useRoute()
const router = useRouter()
const bookingStore = useBookingStore()
const authStore = useAuthStore()
const documentSettingsStore = useDocumentSettingsStore()
const customerStore = useCustomerStore()
const fuelRateStore = useFuelRateStore()
const vehiclesStore = useVehiclesStore()

const isAdmin = computed(() => authStore.role === 'ADMIN')

const booking = computed(() => bookingStore.bookings.find((b) => b.id === route.params.bookingId))

// ---- รูป: กดขยาย/ดาวน์โหลด ----
const lightbox = ref<{ src: string; title: string; filename?: string } | null>(null)
const openImage = (src: string, title: string) => {
  const docNo = booking.value ? bookingRefNo(booking.value) : ''
  lightbox.value = { src, title: docNo ? `${docNo} · ${title}` : title, filename: `${docNo || 'งาน'} ${title}` }
}

// ---- แก้วันที่ส่งของสำเร็จของงานที่จบแล้ว (กดแก้ที่บรรทัดในการ์ดข้อมูลรถ-คนขับ) ----
const completedDateEditing = ref(false)
const completedDateValue = ref('')
/** วันที่ที่จะบันทึกแบบไทย — ช่อง type=date แสดงตามภาษาเบราว์เซอร์ (เครื่องที่ตั้งอังกฤษเป็น เดือน/วัน/ปี) ผู้ใช้เคยตั้งใจเลือก
 *  1 ธ.ค. แต่บันทึกเป็น 1 พ.ย. — แสดงผลลัพธ์ให้เห็นก่อนกดบันทึก */
const completedDatePreview = computed(() => {
  const d = localDateFromInput(completedDateValue.value)
  return d ? formatDate(d) : '-'
})
const completedDateError = ref('')
const todayInputValue = ref(toDateInputValue(new Date()))
/** เอกสารการเงินที่ผูกกับงานนี้แล้ว — เอกสารเก็บวันที่ไว้ตอนออก แก้ที่งานจะไม่เปลี่ยนตามจึงต้องเตือน (แก้ได้ ไม่บล็อก) */
// ---- แก้เลขที่ PO ลูกค้า / เลขชิพเม้น ในหน้านี้ (ดู bookingStore.updateBookingRefs) ----
const canEditBookingRole = computed(() => ['ADMIN', 'DISPATCHER', 'STAFF'].includes(authStore.role || ''))
const refBlockedReason = computed(() => {
  if (!booking.value) return 'ไม่พบงาน'
  if (!canEditBookingRole.value) return 'ไม่มีสิทธิ์แก้ไขงาน'
  return bookingStore.staffBilledEditBlockedReason(booking.value)
})
type RefField = 'reference' | 'shipmentNo' | 'customerDocNo' | 'ticketNo'
const refEditing = ref<RefField | null>(null)
const refDraft = ref('')
const refError = ref('')
/** เลขที่เอกสาร (ว่าง = แสดงเลขที่ระบบรัน) และเลขตั๋ว — แก้ได้ที่หน้านี้เหมือนเลข PO/ชิพเม้น */
const extraRefFields: { field: RefField; label: string; display: () => string }[] = [
  { field: 'customerDocNo', label: 'เลขที่เอกสาร', display: () => (booking.value ? bookingDocNo(booking.value) : '-') },
  { field: 'ticketNo', label: 'เลขตั๋ว', display: () => booking.value?.ticketNo || '-' },
]
const startEditRef = (field: RefField) => {
  if (!booking.value) return
  refDraft.value = booking.value[field] || ''
  refError.value = ''
  refEditing.value = field
}
const saveRef = () => {
  if (!booking.value || !refEditing.value) return
  const result = bookingStore.updateBookingRefs(booking.value.id, { [refEditing.value]: refDraft.value })
  if (!result.ok) {
    refError.value = result.message || 'บันทึกไม่สำเร็จ'
    return
  }
  refEditing.value = null
}

// ---- เปลี่ยนรถ/คนขับ: พาไปเปิดหน้าต่างจัดรถในหน้า Booking ของ Fleet นี้ (BookingView อ่าน ?dispatch=<id>) ----
const canChangeVehicle = computed(() => !!booking.value && booking.value.status !== 'DELIVERED' && canEditBookingRole.value)
const goChangeVehicle = () => {
  if (!booking.value) return
  router.push({ path: `/booking/${booking.value.category}`, query: { dispatch: booking.value.id } })
}

/** เสมียนแก้วันที่ส่งของสำเร็จไม่ได้เมื่องานถูกนำไปวางบิลแล้ว (ดู staffBilledEditBlockedReason) */
const completedDateBlockedReason = computed(() => (booking.value ? bookingStore.staffBilledEditBlockedReason(booking.value) : ''))
const issuedDocsLabel = computed(() => {
  const b = booking.value
  if (!b) return ''
  const docs = [b.billingNoteDocId && 'ใบวางบิล', b.taxInvoiceDocId && 'ใบกำกับภาษี', b.receiptDocId && 'ใบเสร็จ'].filter(Boolean)
  return docs.join(' / ')
})
const startEditCompletedDate = () => {
  if (!booking.value?.completedAt) return
  todayInputValue.value = toDateInputValue(new Date())
  completedDateValue.value = toDateInputValue(booking.value.completedAt)
  completedDateError.value = ''
  completedDateEditing.value = true
}
const saveCompletedDate = () => {
  if (!booking.value?.completedAt) return
  const now = new Date()
  const picked = fromDateInputValue(completedDateValue.value, now)
  if (!picked) {
    completedDateError.value = 'เลือกวันที่ให้ถูกต้อง (ห้ามวันล่วงหน้า)'
    return
  }
  // วันที่ที่เลือก + เวลาเดิมของงาน (ถ้าเลือกวันนี้แล้วเวลาเดิมเลยตอนนี้ไป = ใช้ตอนนี้)
  const old = new Date(booking.value.completedAt)
  const withOldTime = new Date(picked.getFullYear(), picked.getMonth(), picked.getDate(), old.getHours(), old.getMinutes(), old.getSeconds())
  const value = withOldTime.getTime() > now.getTime() ? now : withOldTime
  const result = bookingStore.updateCompletedAt(booking.value.id, value)
  if (!result.ok) {
    completedDateError.value = result.message || 'บันทึกไม่สำเร็จ'
    return
  }
  completedDateEditing.value = false
}

// ---- ปุ่มดำเนินการ: จบงาน / ยืนยัน POD / ยืนยันการจบงาน (กติกาเดียวกับเมนู "⋮" ของตารางหน้า Booking) ----
const completeTarget = ref<Booking | null>(null)
const driverIncomeTarget = ref<Booking | null>(null)
const driverIncomeBlockedReason = computed(() => (booking.value ? bookingStore.driverIncomeEditBlockedReason(booking.value) : ''))
const standardFuel = computed(() => (booking.value ? fuelRateStore.standardFuelLiters(booking.value.items, booking.value.pricingMode) || undefined : undefined))
/** สิ่งที่ยังขาดที่ต้องไปแก้ที่หน้าแก้ไขงาน (ทะเบียน/คนขับ/ค่าเที่ยว) — เลขไมล์/ลิตรน้ำมันกรอกในไดอะล็อกจบงานเอง */
const completeBlockedReason = computed(() =>
  booking.value
    ? describeCompletionIssues(bookingCompletionIssues(booking.value, { standardFuelLiters: standardFuel.value, tripNumber: bookingStore.tripNumberOf(booking.value) }).filter((i) => STATIC_COMPLETION_CODES.includes(i.code)))
    : ''
)
const confirmBlockedReason = computed(() => (booking.value ? describeCompletionIssues(bookingCompletionIssues(booking.value, { standardFuelLiters: standardFuel.value, tripNumber: bookingStore.tripNumberOf(booking.value) })) : ''))
const canComplete = computed(() => !!booking.value && booking.value.status !== 'DELIVERED' && booking.value.items.length > 0)
const canApprovePod = computed(() => booking.value?.podReviewStatus === 'PENDING_REVIEW')
/** งานที่ออฟฟิศปิดเองแต่มี POD และยังไม่เคยตรวจ (แสดงเป็น "รอตรวจสอบ POD") — ยืนยันได้จากปุ่มเดียวกัน (ดู approveLegacyPod) */
const canReviewLegacyPod = computed(() => !!booking.value && bookingStore.canApproveLegacyPod(booking.value))
const canConfirmCompletion = computed(
  () => !!booking.value && booking.value.status === 'DELIVERED' && booking.value.podReviewStatus === 'APPROVED' && !booking.value.completionConfirmedAt
)
/** รูป POD ทั้งหมดของงาน (รูปรวมระดับงาน + รูปรายจุดส่ง) ไม่ซ้ำกัน — ใช้โชว์ในการ์ด POD */
const podPhotos = computed(() => {
  const b = booking.value
  if (!b) return []
  const photos: { src: string; label: string }[] = []
  if (b.podImage) photos.push({ src: b.podImage, label: 'POD (รวมทั้งงาน)' })
  b.items.forEach((item, idx) => {
    if (item.podImage && !photos.some((p) => p.src === item.podImage)) {
      photos.push({ src: item.podImage, label: b.items.length > 1 ? `POD จุดที่ ${idx + 1} - ${item.siteName}` : `POD - ${item.siteName}` })
    }
    ;(item.extraPodImages || []).forEach((src, n) => {
      photos.push({ src, label: `รูปเพิ่มเติม ${n + 1}${b.items.length > 1 ? ` จุดที่ ${idx + 1}` : ''} - ${item.siteName}` })
    })
  })
  return photos
})

const actionHint = computed(() => {
  const b = booking.value
  if (!b) return ''
  if (canReviewLegacyPod.value) return 'รอตรวจสอบ POD — ตรวจรูปด้านบน แล้วกด "ยืนยัน POD"'
  if (canApprovePod.value) return 'คนขับส่งของแล้ว — ตรวจรูป POD ด้านล่าง (กดรูปเพื่อขยาย) แล้วกด "ยืนยัน POD และจบงาน"'
  if (canConfirmCompletion.value) return 'POD ตรวจแล้ว — กด "ยืนยันการจบงาน" เพื่อปิดงานและนำไปวางบิลได้'
  if (canComplete.value) return 'งานยังไม่จบ — กด "จบงาน" เพื่อปิดงานโดยออฟฟิศ'
  if (b.status === 'DELIVERED') return 'งานนี้จบแล้ว'
  return ''
})

const approvePod = () => {
  const b = booking.value
  if (!b) return
  const question = canReviewLegacyPod.value
    ? `ยืนยันว่ารูป POD ของงาน ${bookingRefNo(b)} ตรงกับข้อมูลในระบบ?`
    : `ยืนยันว่ารูป POD ของงาน ${bookingRefNo(b)} ตรงกับข้อมูลในระบบ และจบงาน? หลังยืนยันจะนำไปวางบิลได้ และงานจะย้ายไปหน้า "งานเสร็จสิ้น"`
  if (!confirm(question)) return
  // งานที่ออฟฟิศปิดเองและยังไม่เคยตรวจ POD: ยืนยัน POD อย่างเดียว (งานถือว่ายืนยันจบงานแล้ว ไม่กระทบการวางบิล)
  if (canReviewLegacyPod.value) {
    bookingStore.approveLegacyPod(b.id)
    return
  }
  // ยืนยัน POD = ยืนยันการจบงานด้วยในคลิกเดียว — ข้อมูลไม่ครบ = ไม่แตะอะไร อยู่หน้านี้ต่อให้ไปแก้ก่อน
  const result = bookingStore.approvePodAndConfirmCompletion(b.id)
  if (!result.ok) {
    if (result.issues.length) alert(`ยืนยัน POD/จบงานไม่ได้ ข้อมูลยังไม่ครบ:\n- ${result.issues.map((i) => i.message).join('\n- ')}`)
    return
  }
  backToBooking(b.id)
}

/** จบงาน/ยืนยัน POD/ยืนยันการจบงานสำเร็จแล้ว → กลับไปหน้า Booking ของ fleet งานนี้ พร้อมไฮไลต์แถวงานที่เพิ่งเปลี่ยนสถานะ */
const backToBooking = (bookingId: string) => {
  const b = bookingStore.bookings.find((x) => x.id === bookingId)
  if (!b) return
  router.push({ path: `/booking/${b.category}`, query: { highlight: b.id } })
}

const confirmCompletion = () => {
  const b = booking.value
  if (!b) return
  if (!confirm(`ยืนยันการจบงาน ${bookingRefNo(b)}? หลังยืนยันจะสามารถนำไปวางบิลได้ และงานจะย้ายไปหน้า "งานเสร็จสิ้น"`)) return
  const result = bookingStore.confirmJobCompletion(b.id)
  if (!result.ok && result.issues.length) alert(`จบงานไม่ได้ ข้อมูลยังไม่ครบ:\n- ${result.issues.map((i) => i.message).join('\n- ')}`)
  if (result.ok) backToBooking(b.id)
}
/** งาน MULTI_DESTINATION = แต่ละรายการมีค่าเที่ยวเป็นของตัวเอง — แก้ไขราคาต้องทำผ่านหน้าแก้ไขงานเท่านั้น ไม่ใช่หน้านี้ */
const isMulti = computed(() => (booking.value?.pricingMode ?? 'SINGLE_DESTINATION') === 'MULTI_DESTINATION')
const customer = computed(() => customerStore.lookupCustomer(booking.value?.customer || ''))
const relatedBatchId = computed(() => booking.value?.batchId)
const relatedInvoice = computed(() => bookingStore.documents.find((d) => booking.value && d.bookingIds.includes(booking.value.id)))

/**
 * Driver Tracking Timeline สำหรับ Office (Phase 1 ข้อ 5) — ยังไม่มี GPS ใช้ BookingStatus 9 สถานะเดิมขับ Timeline
 * ตรงๆ ไม่สร้าง status ชุดใหม่เลย (WAITING_DISPATCH ไม่นับเป็นขั้นของ Timeline เพราะยังไม่ได้จ่ายงาน — Timeline
 * เริ่มนับตั้งแต่ ASSIGNED เป็นต้นไปตามลำดับสถานะจริงใน stores/booking.ts BOOKING_STATUS_SEQUENCE)
 */
const TRACKING_STATUSES: BookingStatus[] = ['ASSIGNED', 'ACCEPTED', 'FUEL_RECEIVED', 'LOADING', 'LOADED', 'IN_TRANSIT', 'DELIVERING', 'DELIVERED']
const trackingSteps = computed(() => {
  const current = booking.value?.status
  const currentIdx = current ? TRACKING_STATUSES.indexOf(current) : -1
  return TRACKING_STATUSES.map((status, idx) => ({
    status,
    label: bookingStatusLabel[status],
    state: idx < currentIdx ? 'done' : idx === currentIdx ? 'current' : 'upcoming',
  }))
})

/** ยังไม่จัดคนขับ = ใบสั่งซื้อสินค้า (Purchase Order), จัดคนขับแล้ว = ใบสั่งงานขนส่ง (Work Order) */
const isDispatched = computed(() => !!booking.value?.driverName)
const docTitleTh = computed(() => (isDispatched.value ? 'ใบสั่งงานขนส่ง' : 'ใบสั่งซื้อสินค้า'))
const docTitleEn = computed(() => (isDispatched.value ? 'WORK ORDER' : 'PURCHASE ORDER'))

const fillerRows = computed(() => 3)

const productLabel = (b: Booking) => {
  const names = bookingProductNames(b)
  return names.length ? names.join(', ') : '-'
}

/**
 * แต่ละรายการสินค้าในงานนี้ ขึ้นแถวของตัวเองในตารางเอกสาร คนละแถวไม่รวมกัน ระดับเดียวกันทุกแถว — สินค้าอื่น
 * (extraProducts) ของแต่ละรายการก็ขึ้นเป็นแถวปกติต่อท้ายสินค้าหลักเช่นกัน (เลข # เรียงต่อเนื่อง ไม่ติด prefix
 * "+ สินค้าอื่น" หรือแยกสไตล์พิเศษอีกต่อไป — แสดงเป็นรายการที่ N เหมือนรายการหลักทุกประการตาม requirement)
 * ไม่มีคอลัมน์ราคาในตารางนี้อยู่แล้ว จึงไม่กระทบยอดรวมไม่ว่าจะเพิ่มแถวสินค้าอื่นเข้าไปกี่แถวก็ตาม ไม่แก้ข้อมูลใน
 * Booking.items[]/extraProducts[] เพื่อการแสดงผลนี้เลย (ยังเก็บอยู่ที่เดิมใน Firestore ทุกประการ)
 */
const productRows = computed(() => {
  if (!booking.value) return []
  let seq = 0
  return booking.value.items.flatMap((item) => [
    {
      seq: ++seq,
      product: item.product,
      qty: item.qty,
      unit: item.unit,
      destinationName: item.siteName,
      province: item.province,
      district: item.district,
      jobType: item.jobType,
    },
    ...(item.extraProducts || []).map((ep) => ({
      seq: ++seq,
      product: ep.product,
      qty: ep.qty,
      unit: ep.unit,
      destinationName: item.siteName,
      province: item.province,
      district: item.district,
      jobType: item.jobType,
    })),
  ])
})

/** Row รวมท้ายตาราง: SUM(qty) ของทุกแถวที่แสดงจริงใน productRows (รายการหลัก + extraProducts ที่ตอนนี้แสดงเป็น
 *  รายการปกติแล้ว) จัดกลุ่มตามหน่วย — ไม่แก้ข้อมูลใน Booking.items[] */
const qtySummaryRows = computed(() => {
  const byUnit = new Map<string, number>()
  productRows.value.forEach((row) => {
    byUnit.set(row.unit, (byUnit.get(row.unit) || 0) + (row.qty || 0))
  })
  return [...byUnit.entries()].map(([unit, qty]) => ({ unit, qty }))
})

/** สรุประยะทาง/อัตราสิ้นเปลืองน้ำมัน/ชดเชยน้ำมัน เมื่อมีเลขไมล์เริ่มต้น-สิ้นสุดครบแล้ว */
const mileageSummary = computed(() => {
  const b = booking.value
  if (!b || b.odometerBefore === undefined || b.odometerAfter === undefined) return null
  const distanceKm = b.odometerAfter - b.odometerBefore
  if (distanceKm <= 0) return null
  const cumulativeKm =
    bookingStore.bookings
      .filter((x) => vehiclesStore.plateKey(x.plate) === vehiclesStore.plateKey(b.plate) && x.id !== b.id && x.odometerBefore !== undefined && x.odometerAfter !== undefined)
      .reduce((sum, x) => sum + ((x.odometerAfter || 0) - (x.odometerBefore || 0)), 0) + distanceKm
  const avgKmPerLiter = b.fuelLiters ? Math.round((distanceKm / b.fuelLiters) * 100) / 100 : null
  const standardFuelLiters = fuelRateStore.standardFuelLiters(b.items, b.pricingMode) || null
  // ปัด 2 ตำแหน่งเหมือนหน้าจัดการงาน (BookingView) — เดิมหน้านี้ปัดเต็มบาท ทำให้งานเดียวกันแสดงค่าชดเชยน้ำมันไม่ตรงกัน
  const fuelCompensation = standardFuelLiters !== null ? Math.round((standardFuelLiters - (b.fuelLiters || 0)) * (b.fuelRate || 0) * 100) / 100 : null
  return { distanceKm, cumulativeKm, avgKmPerLiter, standardFuelLiters, fuelCompensation }
})

const subtotalAmount = computed(() => booking.value?.agreedPrice || booking.value?.tripFee || 0)
// ต้องมี booking.vatRate จริงๆ ด้วย ไม่ใช่แค่เช็ค calcMode ของระบบ — เดิมทุกงานมี vatRate ติดมา (ดู
// BookingCreateView.vue/BookingView.vue's confirmImport) เลยไม่เคยเป็น undefined จนแสดงแถว VAT ฟรีทุกใบ ตอนนี้งาน
// ที่ไม่มีใครกรอก VAT จะไม่มี vatRate เลย จึงต้องไม่โชว์แถว VAT (ไม่ใช่โชว์แถว VAT ฿0.00 ที่ดูเหมือนตั้งใจไม่คิดภาษี)
const showVatRow = computed(() => documentSettingsStore.settings.calcMode.purchase.vat !== 'included' && !!booking.value?.vatRate)

/** แถวสังเคราะห์ 1 แถวป้อนเข้า documentTotals.ts engine เดียวกับที่ BookingCreateView.vue ใช้ — ไม่เขียนสูตรคำนวณใหม่
 *  ใช้ discountMode/discountPercent/discountAmount/vatRate ของงานนี้เอง แทนค่าคงที่ระดับระบบเหมือนเดิม */
const pricingRow = computed(() => ({
  qty: 1,
  unitPrice: subtotalAmount.value,
  discountMode: booking.value?.discountMode,
  discountPercent: booking.value?.discountPercent,
  discountAmount: booking.value?.discountAmount,
  vatRate: booking.value?.vatRate,
}))
const discountTotal = computed(() => computeRowDiscountBaht(pricingRow.value))
const afterDiscount = computed(() => computeRowAmount(pricingRow.value))
const vatAmount = computed(() => (showVatRow.value ? computeRowVat(pricingRow.value) : 0))
const grandTotal = computed(() => afterDiscount.value + vatAmount.value)

const formatBaht = (value: number) =>
  `${documentSettingsStore.settings.currency.symbol}${(value || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const formatDate = (date?: Date) => (date ? new Date(date).toLocaleDateString('th-TH', { year: 'numeric', month: 'long', day: 'numeric' }) : '-')

const printDoc = () => window.print()

// --- Price edit ---
const isEditing = ref(false)

// ---- แก้หมายเหตุในหน้านี้ได้เลย (ลบจนว่างแล้วบันทึก = ล้างหมายเหตุ ปุ่ม "!" ในตาราง Booking หายตาม) ----
const noteEditing = ref(false)
const noteDraft = ref('')
const startNoteEdit = () => {
  noteDraft.value = booking.value?.note || ''
  noteEditing.value = true
}
const saveNote = () => {
  if (!booking.value) return
  bookingStore.updateBookingNote(booking.value.id, noteDraft.value)
  noteEditing.value = false
}
// ---- แก้เงื่อนไขลูกค้า (ข้อความที่คนขับเห็น) แยกจากหมายเหตุภายใน ----
const conditionEditing = ref(false)
const conditionDraft = ref('')
const startConditionEdit = () => {
  conditionDraft.value = booking.value?.customerCondition || ''
  conditionEditing.value = true
}
const saveCondition = () => {
  if (!booking.value) return
  bookingStore.updateBookingCustomerCondition(booking.value.id, conditionDraft.value)
  conditionEditing.value = false
}
const priceForm = ref({ tripFee: 0 })

/** ราคาแก้ไขได้อิสระตอน WAITING_DISPATCH หลังจากนั้น ADMIN และเสมียน (จนกว่างานจะถูกนำไปวางบิล) — ดู tripFeeEditBlockedReason */
const priceBlockedReason = computed(() => (booking.value ? bookingStore.tripFeeEditBlockedReason(booking.value) : ''))
const canEditPrice = computed(() => !!booking.value && !isMulti.value && !priceBlockedReason.value)

const startEdit = () => {
  if (!booking.value || !canEditPrice.value) return
  priceForm.value = { tripFee: booking.value.tripFee }
  isEditing.value = true
}

/** "ราคาที่ตกลง" ไม่ใช่ field ที่แสดง/แก้แยกให้ผู้ใช้เห็นอีกต่อไป (ตามคำสั่ง) — ให้เท่ากับค่าเที่ยวเสมอ เพื่อไม่ให้
 *  ค่าเดิมที่เคย mismatch กันค้างอยู่ (เช่นจากงาน import เก่า) ไปกวนจุดอื่นที่ยังอ่าน agreedPrice || tripFee อยู่ */
const savePrice = () => {
  if (!booking.value) return
  const result = bookingStore.updateBookingPrice(booking.value.id, { tripFee: priceForm.value.tripFee, agreedPrice: priceForm.value.tripFee })
  if (!result.ok) {
    alert(result.message || 'แก้ไขราคาไม่สำเร็จ')
    return
  }
  isEditing.value = false
}

/**
 * แนบ/เปลี่ยนรูป POD ให้รายการที่ส่งของแล้ว — ย่อ/บีบรูปแล้วอัปโหลดขึ้น Firebase Storage เก็บแค่ URL (ดู utils/photoUpload.ts)
 * แล้วบันทึกลง Firestore ตรงๆ ไม่ผ่าน Firebase Storage อีกต่อไป ทำได้โดยผู้มีสิทธิ์ที่เข้าหน้านี้ได้เท่านั้น (router meta
 * จำกัด role ไว้แล้ว: ADMIN/DISPATCHER/STAFF/ACCOUNTING — คนขับเข้าหน้านี้ไม่ได้) ล้มเหลวแล้วต้องไม่ย้อนกลับสถานะส่งของใดๆ
 * (deliveryStatus ไม่ถูกแตะในฟังก์ชันนี้เลย — เป็นแค่การแนบหลักฐานเพิ่มเติมทีหลัง)
 */
const photoBusyKey = ref<string | null>(null)
const officePhotoError = ref('')
/** ออฟฟิศแนบรูปใบส่งของ/รูปขึ้นสินค้าแทนคนขับ — อัปโหลดขึ้น Firebase Storage แล้วเก็บ URL ลงงาน */
const onOfficePhoto = async (kind: 'note' | 'loading', item: JobItem | undefined, event: Event) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !booking.value) return
  photoBusyKey.value = kind === 'note' ? `note-${item!.id}` : 'loading'
  officePhotoError.value = ''
  try {
    if (kind === 'note' && item) {
      const url = await uploadJobPhoto(photoPaths.deliveryNote(booking.value.id, item.id, 'office'), file)
      bookingStore.setDeliveryNoteImage(booking.value.id, item.id, url)
    } else {
      const url = await uploadJobPhoto(photoPaths.loading(booking.value.id, 'office'), file)
      bookingStore.setLoadingImage(booking.value.id, url)
    }
  } catch (err: any) {
    officePhotoError.value = err?.message || 'อัปโหลดรูปไม่สำเร็จ กรุณาลองใหม่'
    if (item) podErrorByItemId.value = { ...podErrorByItemId.value, [item.id]: officePhotoError.value }
  } finally {
    photoBusyKey.value = null
  }
}

const podUploadingItemId = ref<string | null>(null)
const podErrorByItemId = ref<Record<string, string>>({})

const onPodFileSelected = async (item: JobItem, event: Event) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !booking.value) return
  if (!file.type.startsWith('image/')) {
    podErrorByItemId.value = { ...podErrorByItemId.value, [item.id]: 'ไฟล์ที่แนบไม่ใช่รูปภาพ กรุณาแนบรูป POD ที่ถูกต้อง' }
    return
  }
  podUploadingItemId.value = item.id
  podErrorByItemId.value = { ...podErrorByItemId.value, [item.id]: '' }
  try {
    const url = await uploadJobPhoto(photoPaths.delivery(booking.value.id, item.id, 'office'), file)
    bookingStore.confirmPodImage(booking.value.id, item.id, url)
  } catch (err: any) {
    podErrorByItemId.value = { ...podErrorByItemId.value, [item.id]: err?.message || 'บันทึกรูป POD ไม่สำเร็จ กรุณาลองใหม่' }
  } finally {
    podUploadingItemId.value = null
  }
}
</script>

<style scoped>
.corner-flag {
  position: absolute;
  top: 0;
  right: 0;
  width: 0;
  height: 0;
  border-style: solid;
  border-width: 0 56px 56px 0;
  border-color: transparent var(--primary) transparent transparent;
}

.doc-meta-box {
  @apply border border-gray-300 rounded-lg p-3 space-y-1;
}
</style>
