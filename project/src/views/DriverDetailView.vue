<template>
  <div class="space-y-4">
    <div class="flex items-center gap-3 flex-wrap">
      <button @click="router.push('/settings/drivers')" class="btn-secondary">
        <span class="material-symbols-rounded text-base">arrow_back</span>
        กลับ
      </button>
      <h2 class="text-lg font-bold text-text flex-1">{{ driver ? driversStore.fullName(driver) : 'รายละเอียดพนักงานขับรถ' }}</h2>
      <PayrollRangePicker v-model="range" />
    </div>

    <div v-if="!driver && driversStore.loading" class="card-lg text-center text-muted py-10">กำลังโหลดข้อมูลคนขับ...</div>
    <!-- รหัสคนขับใน URL มาจากงาน (Booking.driverId) แต่ไม่มีในทะเบียนแล้ว — ให้ผูกงานเหล่านั้นกับคนขับในทะเบียนแทน -->
    <div v-else-if="!driver" class="card-lg space-y-3 text-sm">
      <div class="font-semibold text-text">ไม่พบคนขับรหัสนี้ในทะเบียนพนักงานขับรถ</div>
      <template v-if="orphanBookings.length">
        <div class="text-muted">
          มีงาน {{ orphanBookings.length }} งานที่ยังอ้างรหัสนี้อยู่ (ชื่อในงาน: {{ orphanNames.join(', ') || '-' }}) — มักเกิดจากทะเบียนคนขับถูกลบแล้วเพิ่มใหม่
          จึงได้รหัสใหม่ งานเก่าเลยหาคนขับไม่เจอ และออกเอกสารรายได้ไม่ได้
        </div>
        <div v-if="relinkCandidates.length === 1" class="flex items-center gap-3 flex-wrap">
          <span>
            พบคนขับชื่อตรงกันในทะเบียน: <span class="font-semibold">{{ driversStore.fullName(relinkCandidates[0]) }}</span>
            <span class="text-muted">(รหัสพนักงาน {{ relinkCandidates[0].code || '-' }})</span>
          </span>
          <button v-if="isAdmin" @click="relinkTo(relinkCandidates[0])" class="btn-primary">
            <span class="material-symbols-rounded text-base">link</span>
            ผูก {{ orphanBookings.length }} งานกับคนขับคนนี้
          </button>
          <span v-else class="text-xs text-muted">(ผูกงานได้เฉพาะผู้ดูแลระบบ)</span>
        </div>
        <div v-else-if="relinkCandidates.length > 1" class="text-amber-700">
          พบคนขับชื่อตรงกันในทะเบียนมากกว่า 1 คน ({{ relinkCandidates.map((d) => driversStore.fullName(d)).join(', ') }}) — แก้ทะเบียนให้เหลือคนเดียวก่อน
        </div>
        <div v-else class="text-amber-700">
          ไม่พบคนขับชื่อนี้ในทะเบียน — เพิ่มคนขับที่หน้า
          <RouterLink to="/settings/drivers" class="text-primary underline">ตั้งค่า → พนักงานขับรถ</RouterLink> แล้วกลับมาหน้านี้อีกครั้ง
        </div>
      </template>
      <div v-else class="text-muted">ไม่มีงานที่อ้างรหัสนี้ — กลับไปเลือกคนขับใหม่จากหน้าเงินเดือนหรือหน้าตั้งค่าพนักงานขับรถ</div>
      <div v-if="relinkError" class="text-red-600">{{ relinkError }}</div>
    </div>

    <template v-else>
      <div class="card-lg grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
        <div>
          <div class="text-xs text-muted">รหัสพนักงาน</div>
          <div class="font-semibold text-text">{{ driver.code }}</div>
        </div>
        <div>
          <div class="text-xs text-muted">เบอร์โทร</div>
          <div class="font-semibold text-text">{{ driver.phone || '-' }}</div>
        </div>
        <div>
          <div class="text-xs text-muted">รถที่ผูกอยู่ปัจจุบัน</div>
          <div class="font-semibold text-text">{{ assignedVehicleLabel }}</div>
        </div>
        <div>
          <div class="text-xs text-muted">สถานะ</div>
          <span :class="['text-xs font-semibold px-2 py-1 rounded-full', driver.employmentStatus === 'active' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700']">
            {{ driver.employmentStatus === 'active' ? 'ทำงานปกติ' : 'ลาออกแล้ว' }}
          </span>
        </div>
      </div>

      <div class="card-lg grid grid-cols-2 sm:grid-cols-6 gap-4 text-sm">
        <div>
          <div class="text-xs text-muted">จำนวนเที่ยว (รอบนี้)</div>
          <div class="font-semibold text-text">{{ countedRows.length }}</div>
        </div>
        <div>
          <div class="text-xs text-muted">ค่าเที่ยวรวม</div>
          <div class="font-semibold text-text">{{ formatBaht(totalTripFee) }}</div>
        </div>
        <div>
          <div class="text-xs text-muted">รายได้รวม (เบี้ยเลี้ยง)</div>
          <div class="font-semibold text-text">{{ formatBaht(totalIncome) }}</div>
        </div>
        <div>
          <div class="text-xs text-muted">รายได้อื่นๆ</div>
          <div class="font-semibold text-green-600">+{{ formatBaht(additionTotal) }}</div>
        </div>
        <div>
          <div class="text-xs text-muted">รายการหักรวม</div>
          <div class="font-semibold text-red-500">-{{ formatBaht(deductionTotal) }}</div>
        </div>
        <div>
          <div class="text-xs text-muted mb-1">สถานะการจ่ายเงิน (รอบนี้)</div>
          <div v-if="!isWholeMonth" class="text-xs text-muted">จ่ายที่เอกสารรายได้ (สถานะรายเดือนตั้งได้เมื่อเลือกเต็มเดือน)</div>
          <select
            v-else
            :value="paymentStatus"
            :disabled="!paymentsStore.canEdit()"
            @change="setPaymentStatus(($event.target as HTMLSelectElement).value as 'UNPAID' | 'PAID')"
            :class="['status-select disabled:cursor-default', paymentStatus === 'PAID' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700']"
          >
            <option value="UNPAID">ยังไม่จ่าย</option>
            <option value="PAID">จ่ายแล้ว</option>
          </select>
          <div v-if="isWholeMonth && !paymentsStore.canEdit()" class="text-[11px] text-muted mt-1">(ตั้งได้เฉพาะผู้ดูแลระบบ)</div>
        </div>
      </div>

      <div class="card-lg flex items-center justify-between text-sm">
        <span class="font-semibold text-text">รายได้สุทธิ (เบี้ยเลี้ยง + รายได้อื่นๆ − รายการหัก)</span>
        <span class="text-lg font-bold text-primary">{{ formatBaht(totalIncome + additionTotal - deductionTotal) }}</span>
      </div>

      <div v-if="conflictRows.length" class="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3 space-y-1">
        <div class="font-semibold">
          พบ {{ conflictRows.length }} งานที่ข้อมูลคนขับไม่ตรงกับทะเบียน — ไม่นำมารวมยอดด้านบนและเลือกออกเอกสารไม่ได้ จนกว่าจะแก้ข้อมูลในงานให้ตรง
        </div>
        <div v-for="row in conflictRows" :key="row.booking.id" class="text-xs">
          <RouterLink :to="`/job/${row.booking.id}`" class="font-mono underline">{{ bookingRefNo(row.booking) }}</RouterLink>: {{ row.identityIssue }}
        </div>
      </div>

      <div v-if="paymentConflictRows.length" class="bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg p-3 space-y-1">
        <div class="font-semibold">
          พบ {{ paymentConflictRows.length }} งานที่สถานะจ่ายรายเดือนบันทึกไว้ไม่ตรงกับข้อมูลคนขับในงาน — ระบบไม่เปลี่ยนสถานะ/ไม่ปลดล็อกให้อัตโนมัติ กรุณาตรวจสอบ
        </div>
        <div v-for="row in paymentConflictRows" :key="row.booking.id" class="text-xs">
          <RouterLink :to="`/job/${row.booking.id}`" class="font-mono underline">{{ bookingRefNo(row.booking) }}</RouterLink>: {{ row.paymentConflict }}
        </div>
      </div>

      <div v-if="staleBookings.length" class="bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg p-3 flex items-center gap-3 flex-wrap">
        <span class="flex-1">
          มีงานชื่อ "{{ driversStore.fullName(driver) }}" อีก {{ staleBookings.length }} งาน (ทุกเดือน) ที่ยังอ้างรหัสคนขับเก่าซึ่งไม่มีในทะเบียนแล้ว
          — งานเหล่านี้ไม่ขึ้นในหน้านี้และออกเอกสารรายได้ไม่ได้ จนกว่าจะผูกกับคนขับคนนี้
        </span>
        <button v-if="isAdmin" @click="relinkStale" class="btn-primary">
          <span class="material-symbols-rounded text-base">link</span>
          ผูก {{ staleBookings.length }} งานกับคนขับคนนี้
        </button>
        <span v-else class="text-xs">(ผูกงานได้เฉพาะผู้ดูแลระบบ)</span>
      </div>

      <div v-if="actionError" class="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3 whitespace-pre-line">{{ actionError }}</div>

      <div class="card-lg overflow-x-auto">
        <div class="flex items-center justify-between flex-wrap gap-3 mb-3">
          <h3 class="font-semibold text-text">ประวัติงาน — รอบ {{ rangeLabel }}</h3>
          <div v-if="selectedIds.size > 0" class="flex items-center gap-3 text-sm">
            <span class="text-muted">เลือกแล้ว {{ selectedIds.size }} งาน • รวม <span class="font-bold text-primary">{{ formatBaht(selectedIncomeTotal) }}</span></span>
            <button v-if="!createPanelOpen" @click="openCreatePanel" class="btn-primary">
              <span class="material-symbols-rounded text-base">receipt_long</span>
              สร้างเอกสาร
            </button>
          </div>
        </div>
        <!-- ก่อนออกเอกสาร: หัก % (คิดจากรายได้จากงาน) + รายได้ส่วนเพิ่ม/หักค่าใช้จ่ายที่พิมพ์เอง — แบบเดียวกับรถร่วม -->
        <div v-if="createPanelOpen && selectedIds.size > 0" class="mb-3 rounded-lg border border-primary/40 bg-surface-2 p-4 space-y-3 text-sm">
          <div class="font-semibold text-text">รายการหัก % (คิดจากรายได้จากงาน {{ formatBaht(selectedIncomeTotal) }})</div>
          <div class="flex items-center gap-2 flex-wrap">
            <input type="checkbox" v-model="deductWht" class="w-4 h-4" />
            <span>หักภาษี ณ ที่จ่าย</span>
            <template v-if="deductWht">
              <input v-model.number="whtPercent" type="number" min="0" max="100" step="0.01" placeholder="%" class="input-field !h-8 w-24 text-right" />
              <span>%</span>
              <span class="flex-1 text-right tabular-nums text-red-600">-{{ formatBaht(previewPercent(whtPercent || 0)) }}</span>
            </template>
          </div>
          <div class="flex items-center gap-2 flex-wrap">
            <input type="checkbox" v-model="deductOther" class="w-4 h-4" />
            <span>หักอื่นๆ</span>
            <template v-if="deductOther">
              <input v-model="otherLabel" type="text" placeholder="ระบุรายการ" class="input-field !h-8 w-48" />
              <input v-model.number="otherPercent" type="number" min="0" max="100" step="0.01" class="input-field !h-8 w-24 text-right" />
              <span>%</span>
              <span class="flex-1 text-right tabular-nums text-red-600">-{{ formatBaht(previewPercent(otherPercent || 0)) }}</span>
            </template>
          </div>
          <div class="border-t border-border pt-3">
            <IncomeAdjustmentEditor v-model="adjustments" />
          </div>
          <div class="flex items-center justify-between border-t border-border pt-3 flex-wrap gap-2">
            <span class="text-muted">
              ยอดในเอกสารจะรวมรายได้อื่นๆ/รายการหักจากหน้าเงินเดือนของรอบนี้ด้วย • ส่วนที่เพิ่มตรงนี้
              <span class="font-semibold" :class="previewExtraNet >= 0 ? 'text-green-700' : 'text-red-600'">{{ previewExtraNet >= 0 ? '+' : '-' }}{{ formatBaht(Math.abs(previewExtraNet)) }}</span>
            </span>
            <div class="flex gap-2">
              <button @click="createPanelOpen = false" class="btn-secondary !h-9">ยกเลิก</button>
              <button @click="createDocument" :disabled="creating" class="btn-primary disabled:opacity-40">
                <span class="material-symbols-rounded text-base">receipt_long</span>
                ยืนยันออกเอกสาร
              </button>
            </div>
          </div>
        </div>
        <table class="min-w-[960px] w-full text-sm border-separate border-spacing-0">
          <thead class="bg-surface-2 text-left text-xs text-muted">
            <tr>
              <th class="px-3 py-2 w-8">
                <input type="checkbox" :checked="allSelectableChecked" :disabled="selectableRows.length === 0" @change="toggleSelectAll" class="w-4 h-4" />
              </th>
              <th class="px-3 py-2 font-semibold">เลข PO ลูกค้า</th>
              <th class="px-3 py-2 font-semibold">วันที่</th>
              <th class="px-3 py-2 font-semibold">รถ</th>
              <th class="px-3 py-2 font-semibold">รายละเอียดงาน</th>
              <th class="px-3 py-2 font-semibold text-right">ค่าเที่ยว</th>
              <th class="px-3 py-2 font-semibold text-right">รายได้</th>
              <th class="px-3 py-2 font-semibold">รายการหัก</th>
              <th class="px-3 py-2 font-semibold">สถานะงาน</th>
              <th class="px-3 py-2 font-semibold">สถานะเอกสาร</th>
              <th class="px-3 py-2 font-semibold"></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.booking.id" class="border-t border-border hover:bg-surface-2 transition-colors">
              <td class="px-3 py-2">
                <input
                  v-if="!row.booking.driverPayrollDocId && !row.identityIssue"
                  type="checkbox"
                  :checked="selectedIds.has(row.booking.id)"
                  @change="toggleSelect(row.booking.id)"
                  class="w-4 h-4"
                />
              </td>
              <td class="px-3 py-2 font-mono text-text">{{ bookingRefNo(row.booking) }}</td>
              <td class="px-3 py-2 text-muted">{{ formatDate(row.booking.shipDate || row.booking.completedAt) }}</td>
              <td class="px-3 py-2 text-muted">{{ row.booking.plate || '-' }}</td>
              <td class="px-3 py-2 text-text">{{ destinationLabel(row.booking) }}</td>
              <td class="px-3 py-2 text-right text-text">{{ formatBaht(row.booking.tripFee) }}</td>
              <td class="px-3 py-2 text-right text-text">
                <div class="font-semibold">{{ formatBaht(row.income) }}</div>
                <div v-if="row.booking.debtAdjustments?.length" class="text-[11px] text-muted">เบี้ยเลี้ยง {{ formatBaht(row.booking.allowance || 0) }}</div>
                <div v-for="adj in row.booking.debtAdjustments || []" :key="adj.id" class="text-[11px]" :class="adj.amount >= 0 ? 'text-red-500' : 'text-green-600'">
                  {{ adj.label || (adj.amount >= 0 ? 'หัก' : 'คืน') }} {{ adj.amount >= 0 ? '-' : '+' }}{{ formatBaht(Math.abs(adj.amount)) }}
                </div>
                <div v-if="row.identityIssue" class="text-[11px] text-red-600">ไม่นำมารวมยอด</div>
              </td>
              <td class="px-3 py-2 whitespace-nowrap">
                <button v-if="!incomeBlockedReason(row.booking)" @click="incomeEditTarget = row.booking" class="edit-link" title="แก้เบี้ยเลี้ยง/เพิ่ม-ลดหนี้ของงานนี้">
                  <span class="material-symbols-rounded text-sm">edit</span>รายการหัก
                </button>
                <span v-else class="text-[11px] text-muted" :title="incomeBlockedReason(row.booking)">({{ shortReason(incomeBlockedReason(row.booking)) }})</span>
              </td>
              <td class="px-3 py-2">
                <span :class="['text-xs font-semibold px-2 py-1 rounded-full', bookingStatusClass[row.booking.status]]">{{ bookingStatusLabel[row.booking.status] }}</span>
              </td>
              <td class="px-3 py-2">
                <template v-if="row.booking.driverPayrollDocId && driverPayrollDocumentsStore.isOrphanedBooking(row.booking)">
                  <span class="text-xs font-semibold px-2 py-1 rounded-full bg-red-100 text-red-700">ไม่พบเอกสาร</span>
                  <button v-if="canManageDocs" @click="releaseOrphan(row.booking)" class="edit-link ml-1" title="ปลดป้ายออกเอกสารแล้ว ให้เลือกออกเอกสารใหม่ได้">
                    <span class="material-symbols-rounded text-sm">lock_open</span>ปลดล็อก
                  </button>
                </template>
                <span v-else-if="row.booking.driverPayrollDocId" class="text-xs font-semibold px-2 py-1 rounded-full bg-teal-100 text-teal-700">ออกเอกสารแล้ว</span>
                <span v-else-if="row.identityIssue" class="text-xs font-semibold px-2 py-1 rounded-full bg-red-100 text-red-700" :title="row.identityIssue">ข้อมูลคนขับไม่ตรง</span>
                <span v-else class="text-xs font-semibold px-2 py-1 rounded-full bg-amber-50 text-amber-700">ยังไม่ได้ออก</span>
              </td>
              <td class="px-3 py-2 text-right">
                <RouterLink :to="`/job/${row.booking.id}`" class="text-primary hover:underline text-xs">ดูงาน</RouterLink>
              </td>
            </tr>
            <tr v-if="rows.length === 0">
              <td colspan="11" class="px-3 py-8 text-center text-muted">ยังไม่มีงานในรอบนี้</td>
            </tr>
          </tbody>
        </table>
        <div class="text-[11px] text-muted mt-2">
          หมายเหตุ: สถานะการจ่ายเงิน (ด้านบน) เป็นสถานะระดับ "รอบเดือน" ต่อคนขับ ไม่ใช่ระดับงานแต่ละเที่ยว จึงไม่มีผลต่อสถานะงาน (สถานะงาน) หรือสถานะเอกสาร (คอลัมน์ขวา) ของแต่ละแถวด้านบนเลย — สถานะเอกสารมาจากการเลือกงานสร้างเอกสารรายได้จริงต่างหาก
        </div>
      </div>

      <div class="card-lg overflow-x-auto">
        <h3 class="font-semibold text-text mb-3">เอกสารที่ออกแล้ว</h3>
        <table class="min-w-[700px] w-full text-sm border-separate border-spacing-0">
          <thead class="bg-surface-2 text-left text-xs text-muted">
            <tr>
              <th class="px-3 py-2 font-semibold">เลขที่เอกสาร</th>
              <th class="px-3 py-2 font-semibold">รอบ</th>
              <th class="px-3 py-2 font-semibold text-right">จำนวนงาน</th>
              <th class="px-3 py-2 font-semibold text-right">รายได้สุทธิ</th>
              <th class="px-3 py-2 font-semibold">สถานะจ่าย</th>
              <th class="px-3 py-2 font-semibold"></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="doc in issuedDocuments" :key="doc.id" class="border-t border-border hover:bg-surface-2 transition-colors">
              <td class="px-3 py-2 font-mono text-primary font-semibold">{{ doc.number }}</td>
              <td class="px-3 py-2 text-muted">{{ documentPeriodLabel(doc) }}</td>
              <td class="px-3 py-2 text-right text-text">{{ doc.bookingIds.length }}</td>
              <td class="px-3 py-2 text-right font-semibold text-text">{{ formatBaht(doc.netIncome) }}</td>
              <td class="px-3 py-2">
                <span :class="['text-xs font-semibold px-2 py-1 rounded-full', doc.paymentStatus === 'PAID' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700']">
                  {{ doc.paymentStatus === 'PAID' ? `จ่ายแล้ว${doc.paidDate ? ` (${formatDate(doc.paidDate)})` : ''}` : 'รอจ่าย' }}
                </span>
              </td>
              <td class="px-3 py-2 text-right whitespace-nowrap space-x-3">
                <template v-if="canManageDocs">
                  <template v-if="doc.paymentStatus === 'UNPAID'">
                    <button @click="markDocPaid(doc.id)" class="edit-link">
                      <span class="material-symbols-rounded text-sm">payments</span>บันทึกจ่ายแล้ว
                    </button>
                    <button @click="cancelDoc(doc.id, doc.number)" class="inline-flex items-center gap-0.5 text-xs text-red-600 hover:underline">
                      <span class="material-symbols-rounded text-sm">cancel</span>ยกเลิกเอกสาร
                    </button>
                  </template>
                  <button v-else @click="resetDoc(doc.id, doc.number)" class="edit-link">
                    <span class="material-symbols-rounded text-sm">undo</span>รีเซ็ตเป็นรอจ่าย
                  </button>
                </template>
                <span v-else class="text-[11px] text-muted">(จัดการเอกสารได้เฉพาะผู้ดูแลระบบ/ฝ่ายบัญชี)</span>
                <RouterLink :to="`/payroll/drivers/documents/${doc.id}`" class="text-primary hover:underline text-xs">ดู/พิมพ์</RouterLink>
              </td>
            </tr>
            <tr v-if="issuedDocuments.length === 0">
              <td colspan="6" class="px-3 py-8 text-center text-muted">ยังไม่เคยออกเอกสารรายได้ให้คนขับคนนี้</td>
            </tr>
          </tbody>
        </table>
      </div>

      <PayrollDeductionPanel :driver-name="driversStore.fullName(driver)" :period-label="periodLabel" :range="range" kind="ADDITION" :readonly="!paymentsStore.canEdit()" />
      <PayrollDeductionPanel :driver-name="driversStore.fullName(driver)" :period-label="periodLabel" :range="range" kind="DEDUCTION" :readonly="!paymentsStore.canEdit()" />
    </template>

    <DriverIncomeEditDialog :booking="incomeEditTarget" @close="incomeEditTarget = null" />
  </div>
</template>

<script setup lang="ts">
import { bookingRefNo } from '@/utils/customerShipment'
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useDriversStore } from '@/stores/drivers'
import { useVehiclesStore } from '@/stores/vehicles'
import { useBookingStore } from '@/stores/booking'
import { usePayrollDeductionsStore } from '@/stores/payrollDeductions'
import { useDriverPaymentsStore } from '@/stores/driverPayments'
import {
  percentDeductionItems,
  useDriverPayrollDocumentsStore,
  type DriverPayrollPercentDeduction,
} from '@/stores/driverPayrollDocuments'
import IncomeAdjustmentEditor from '@/components/payroll/IncomeAdjustmentEditor.vue'
import { emptyAdjustments, sumAdjustmentLines, type IncomeAdjustments } from '@/utils/incomeAdjustments'
import PayrollDeductionPanel from '@/components/payroll/PayrollDeductionPanel.vue'
import PayrollRangePicker from '@/components/payroll/PayrollRangePicker.vue'
import { documentPeriodLabel, inPayrollRange, payrollDateOf, payrollRangeFromQuery, payrollRangeLabel, payrollRangeMonth, toBEPeriodLabel, wholeMonthOf } from '@/utils/payrollRange'
import DriverIncomeEditDialog from '@/components/booking/DriverIncomeEditDialog.vue'
import { bookingStatusLabel, bookingStatusClass } from '@/utils/bookingStatus'
import { bookingDriverNameOf, driverIdentityIssue, normalizeDriverName } from '@/utils/driverIdentity'
import { useAuthStore } from '@/stores/auth'
import type { Booking, DriverPaymentStatusValue } from '@/types'

const props = defineProps<{ id: string }>()
const route = useRoute()
const router = useRouter()
const driversStore = useDriversStore()
const vehiclesStore = useVehiclesStore()
const bookingStore = useBookingStore()
const deductionsStore = usePayrollDeductionsStore()
const paymentsStore = useDriverPaymentsStore()
const driverPayrollDocumentsStore = useDriverPayrollDocumentsStore()

const driver = computed(() => driversStore.drivers.find((d) => d.id === props.id) || null)

/** งานที่อ้างรหัสคนขับใน URL ซึ่งไม่มีในทะเบียน + คนขับในทะเบียนที่ชื่อตรงกับชื่อในงาน (ใช้กู้คืนการผูกงาน) */
const orphanBookings = computed(() => (driver.value ? [] : bookingStore.bookings.filter((b) => b.driverId === props.id)))
const orphanNames = computed(() => [...new Set(orphanBookings.value.map((b) => bookingDriverNameOf(b)).filter(Boolean))])
const relinkCandidates = computed(() => {
  const names = new Set(orphanNames.value.map((n) => normalizeDriverName(n)))
  return driversStore.drivers.filter((d) => d.id && names.has(normalizeDriverName(`${d.firstName}${d.lastName}`)))
})
const isAdmin = computed(() => useAuthStore().role === 'ADMIN')
const relinkError = ref('')
const registryIds = computed(() => driversStore.drivers.map((d) => d.id).filter((id): id is string => !!id))

/** งานชื่อเดียวกับคนขับคนนี้ที่อ้างรหัสคนขับซึ่งไม่มีในทะเบียน (ไม่จำกัดรอบเดือน) — เสนอให้ผูกกลับมาที่คนขับคนนี้ */
const staleBookings = computed(() => {
  if (!driver.value?.id || driversStore.loading) return []
  const ids = new Set(registryIds.value)
  const name = normalizeDriverName(`${driver.value.firstName}${driver.value.lastName}`)
  return bookingStore.bookings.filter((b) => b.driverId && !ids.has(b.driverId) && normalizeDriverName(bookingDriverNameOf(b)) === name)
})
const relinkStale = () => {
  const target = driver.value
  if (!target?.id) return
  if (!confirm(`ยืนยันผูกงาน ${staleBookings.value.length} งานเข้ากับ ${driversStore.fullName(target)}?`)) return
  actionError.value = ''
  for (const oldId of new Set(staleBookings.value.map((b) => b.driverId as string))) {
    const result = bookingStore.relinkMissingDriverId(oldId, { id: target.id, firstName: target.firstName, lastName: target.lastName }, registryIds.value)
    if (!result.ok) {
      actionError.value = result.message || 'ผูกงานไม่สำเร็จ'
      return
    }
  }
}
const relinkTo = (target: (typeof driversStore.drivers)[number]) => {
  if (!target.id) return
  if (!confirm(`ยืนยันผูกงาน ${orphanBookings.value.length} งานเข้ากับ ${driversStore.fullName(target)}?`)) return
  relinkError.value = ''
  const result = bookingStore.relinkMissingDriverId(props.id, { id: target.id, firstName: target.firstName, lastName: target.lastName }, registryIds.value)
  if (!result.ok) {
    relinkError.value = result.message || 'ผูกงานไม่สำเร็จ'
    return
  }
  router.replace({ path: `/settings/drivers/${target.id}`, query: route.query })
}
const assignedVehicleLabel = computed(() => {
  if (!driver.value) return '-'
  const vehicle = vehiclesStore.vehicleForDriver(driver.value.code)
  return vehicle ? vehiclesStore.fullPlate(vehicle) : '-'
})

/** ช่วงวันเริ่มต้นมาจาก query ?from&to ถ้ามี (เช่น เข้ามาจากหน้า /payroll/drivers ที่เลือกช่วงไว้แล้ว) ไม่งั้น fallback เป็นเดือนปัจจุบัน */
const range = ref(payrollRangeFromQuery(route.query))
const period = computed(() => payrollRangeMonth(range.value))
const periodLabel = computed(() => toBEPeriodLabel(period.value))
const rangeLabel = computed(() => payrollRangeLabel(range.value))
const isWholeMonth = computed(() => !!wholeMonthOf(range.value))

/**
 * จับคู่งานกับคนขับคนนี้: ใช้ driverId ก่อนถ้ามี (แม่นยำกว่า ไม่พลาดเรื่องรูปแบบชื่อ) ถ้าไม่มีค่อย fallback ไปเทียบ
 * driverName แบบเดิม (งานเก่าก่อนมี driverId) — Booking เป็น Source of Truth ของรายได้คนขับอยู่แล้ว ไม่สร้างข้อมูลรายได้ใหม่
 */
const rows = computed(() => {
  if (!driver.value) return []
  const fullName = driversStore.fullName(driver.value)
  return bookingStore.bookings
    .filter((b) => b.status === 'DELIVERED')
    .filter((b) => (driver.value!.id ? b.driverId === driver.value!.id || (!b.driverId && b.driverName === fullName) : b.driverName === fullName))
    .filter((b) => inPayrollRange(payrollDateOf(b), range.value))
    .map((b) => ({ booking: b, income: b.finalAllowance ?? b.allowance ?? 0, identityIssue: driverIdentityIssue(b, driver.value!, fullName) }))
    .sort((a, b) => new Date(b.booking.shipDate || b.booking.completedAt || 0).getTime() - new Date(a.booking.shipDate || a.booking.completedAt || 0).getTime())
})
/** งานที่ driverId/ชื่อคนขับขัดกับทะเบียน — แสดงให้เห็นแต่ไม่นำมารวมยอด/ออกเอกสารอัตโนมัติ ต้องให้ผู้ใช้ตรวจสอบก่อน */
const conflictRows = computed(() => rows.value.filter((r) => r.identityIssue))
const countedRows = computed(() => rows.value.filter((r) => !r.identityIssue))

const totalTripFee = computed(() => countedRows.value.reduce((sum, r) => sum + (r.booking.tripFee || 0), 0))
const totalIncome = computed(() => countedRows.value.reduce((sum, r) => sum + r.income, 0))
const deductionTotal = computed(() => {
  if (!driver.value) return 0
  return deductionsStore.deductionsInRange(driversStore.fullName(driver.value), range.value).reduce((sum, d) => sum + d.amount, 0)
})
const additionTotal = computed(() => {
  if (!driver.value) return 0
  return deductionsStore.additionsInRange(driversStore.fullName(driver.value), range.value).reduce((sum, d) => sum + d.amount, 0)
})

/** สถานะจ่ายรายได้คนขับของรอบนี้ — คนละเรื่องกับสถานะงาน (bookingStatusLabel ด้านบนในตาราง) โดยเจตนา ไม่แตะกันเลย */
const paymentStatus = computed(() =>
  driver.value ? paymentsStore.statusFor(driversStore.fullName(driver.value), periodLabel.value, driver.value.id) : 'UNPAID'
)
const setPaymentStatus = async (status: DriverPaymentStatusValue) => {
  if (!driver.value) return
  actionError.value = ''
  const result = await paymentsStore.setStatus(driversStore.fullName(driver.value), periodLabel.value, status, driver.value.id)
  if (!result.ok) actionError.value = result.message || 'บันทึกสถานะจ่ายไม่สำเร็จ'
}
/** งานที่สถานะจ่ายรายเดือนบันทึกไว้ขัดกับ driverId/ชื่อในงาน — แสดงเตือน ไม่ปลดล็อก/เปลี่ยนสถานะให้อัตโนมัติ (ดู monthlyPaidCheck) */
const paymentConflictRows = computed(() =>
  rows.value.map((r) => ({ ...r, paymentConflict: bookingStore.driverPaymentConflict(r.booking) })).filter((r) => r.paymentConflict)
)

const destinationLabel = (booking: { items: { siteName: string }[] }) => {
  if (!booking.items.length) return '-'
  const first = booking.items[0].siteName || '-'
  return booking.items.length > 1 ? `${first} +${booking.items.length - 1} ที่อื่น` : first
}

const formatBaht = (value: number) => `฿${(value || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const formatDate = (date?: Date) => (date ? new Date(date).toLocaleDateString('th-TH') : '-')

/** เลือกงานเพื่อสร้างเอกสารรายได้ — งานที่ออกเอกสารไปแล้ว (driverPayrollDocId) เลือกซ้ำไม่ได้ ไม่มี checkbox ให้เลย */
const selectedIds = ref<Set<string>>(new Set())
const selectableRows = computed(() => countedRows.value.filter((r) => !r.booking.driverPayrollDocId))
const allSelectableChecked = computed(() => selectableRows.value.length > 0 && selectableRows.value.every((r) => selectedIds.value.has(r.booking.id)))
const toggleSelect = (id: string) => {
  if (selectedIds.value.has(id)) selectedIds.value.delete(id)
  else selectedIds.value.add(id)
  selectedIds.value = new Set(selectedIds.value)
}
const toggleSelectAll = () => {
  selectedIds.value = allSelectableChecked.value ? new Set() : new Set(selectableRows.value.map((r) => r.booking.id))
}
const selectedIncomeTotal = computed(() => rows.value.filter((r) => selectedIds.value.has(r.booking.id)).reduce((sum, r) => sum + r.income, 0))

/** จัดการเอกสารรายได้ (สร้าง/จ่าย/รีเซ็ต/ยกเลิก/ปลดล็อก) — ADMIN และฝ่ายบัญชี (store/Rules บังคับซ้ำ) */
const canManageDocs = computed(() => driverPayrollDocumentsStore.canManage())
const actionError = ref('')
const creating = ref(false)

// ตัวเลือกก่อนออกเอกสาร (ไม่ติ๊ก/ไม่เพิ่มอะไร = ออกเอกสารแบบเดิม)
const createPanelOpen = ref(false)
const deductWht = ref(false)
const deductOther = ref(false)
/** % หักภาษีให้ผู้ใช้กรอกเองทุกครั้ง (ไม่มีค่าตั้งต้น) */
const whtPercent = ref<number | undefined>()
const otherLabel = ref('')
const otherPercent = ref<number>(0)
const adjustments = ref<IncomeAdjustments>(emptyAdjustments())
const openCreatePanel = () => {
  actionError.value = ''
  createPanelOpen.value = true
}
const percentDeductions = computed<DriverPayrollPercentDeduction[]>(() => [
  ...(deductWht.value ? [{ kind: 'WHT' as const, percent: Number(whtPercent.value) }] : []),
  ...(deductOther.value ? [{ kind: 'OTHER' as const, percent: Number(otherPercent.value), label: otherLabel.value }] : []),
])
const previewPercent = (percent: number) => percentDeductionItems(selectedIncomeTotal.value, [{ kind: 'WHT', percent }])[0].amount
/** ยอดสุทธิที่เปลี่ยนจากส่วนที่เลือก/พิมพ์ตรงนี้ (ไม่รวมรายการจากหน้าเงินเดือน) */
const previewExtraNet = computed(
  () =>
    sumAdjustmentLines(adjustments.value.additions) -
    sumAdjustmentLines(adjustments.value.deductions) -
    percentDeductionItems(selectedIncomeTotal.value, percentDeductions.value).reduce((sum, d) => sum + d.amount, 0)
)

const createDocument = async () => {
  if (!driver.value || selectedIds.value.size === 0 || creating.value) return
  actionError.value = ''
  creating.value = true
  // DriverRecord.id เป็น optional เฉพาะ record ฟอร์มว่างที่ยังไม่บันทึก (ดู DriversView.vue) — driver ที่มาจาก
  // driversStore.drivers (โหลดจาก Firestore จริง) มี id เสมอ จึง assert ได้ปลอดภัยตรงนี้
  const result = await driverPayrollDocumentsStore.createDriverPayrollDocument(driver.value.id!, [...selectedIds.value], period.value, {
    percentDeductions: percentDeductions.value,
    adjustments: adjustments.value,
    range: range.value,
  })
  creating.value = false
  if (!result.ok || !result.doc) {
    const details = (result.mismatches || []).map((m) => `• ${m.docNo}: ${m.issue}`).join('\n')
    actionError.value = `สร้างเอกสารไม่สำเร็จ — ${result.message || 'กรุณารีเฟรชหน้านี้แล้วลองใหม่'}${details ? `\n${details}` : ''}`
    return
  }
  selectedIds.value = new Set()
  createPanelOpen.value = false
  router.push(`/payroll/drivers/documents/${result.doc.id}`)
}

const issuedDocuments = computed(() => (driver.value ? driverPayrollDocumentsStore.documentsForDriver(driver.value.id!) : []))
const runAction = async (action: () => Promise<{ ok: boolean; message?: string }> | { ok: boolean; message?: string }) => {
  actionError.value = ''
  const result = await action()
  if (!result.ok) actionError.value = result.message || 'ทำรายการไม่สำเร็จ'
}
const markDocPaid = (docId: string) => {
  if (!confirm('ยืนยันบันทึกว่าจ่ายเงินเอกสารนี้แล้ว (วันที่จ่าย = วันนี้ แก้ได้ที่หน้าเอกสาร)?')) return
  runAction(() => driverPayrollDocumentsStore.recordPayment(docId))
}
const cancelDoc = (docId: string, number: string) => {
  if (!confirm(`ยืนยันยกเลิกเอกสาร ${number}? เอกสารจะถูกลบ และงานในเอกสารจะกลับมาเลือกออกเอกสารใหม่ได้`)) return
  runAction(() => driverPayrollDocumentsStore.cancelDriverPayrollDocument(docId))
}
const resetDoc = (docId: string, number: string) => {
  if (!confirm(`ยืนยันรีเซ็ตเอกสาร ${number} จาก "จ่ายแล้ว" กลับเป็น "รอจ่าย"?`)) return
  runAction(() => driverPayrollDocumentsStore.resetPayment(docId))
}
const releaseOrphan = (booking: Booking) => {
  if (!confirm(`งาน ${bookingRefNo(booking)} ติดป้าย "ออกเอกสารแล้ว" แต่ไม่พบเอกสารในระบบ — ยืนยันปลดล็อกให้เลือกออกเอกสารใหม่ได้?`)) return
  runAction(() => driverPayrollDocumentsStore.releaseOrphanedBooking(booking.id))
}

/** ปุ่ม "รายการหัก" ต่องาน = ไดอะล็อกแก้เบี้ยเลี้ยง/เพิ่ม-ลดหนี้ตัวเดียวกับหน้ารายละเอียดงาน ล็อกตามกฎเดิม (driverIncomeEditBlockedReason) */
const incomeEditTarget = ref<Booking | null>(null)
const incomeBlockedReason = (booking: Booking) => bookingStore.driverIncomeEditBlockedReason(booking)
const shortReason = (reason: string) => (reason.includes('เอกสารรายได้คนขับ') ? 'อยู่ในเอกสารแล้ว' : reason.includes('จ่ายรายได้') ? 'จ่ายแล้ว' : reason.split(' ')[0])
</script>

<style scoped>
.input-field {
  @apply h-10 px-3 border border-border rounded-lg bg-surface text-text text-sm font-medium focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary focus:ring-opacity-20 transition-all;
}

.btn-secondary {
  @apply h-10 px-3 rounded-lg border border-border bg-surface text-text font-medium text-sm flex items-center gap-2 cursor-pointer hover:bg-surface-2;
}

.btn-primary {
  @apply h-9 px-3 rounded-lg border-0 bg-primary text-white font-semibold text-sm flex items-center gap-2 cursor-pointer transition-all hover:opacity-90 shadow-md;
}

.edit-link {
  @apply inline-flex items-center gap-0.5 text-xs font-normal text-primary hover:underline;
}

.status-select {
  @apply h-9 px-2 rounded-full border-0 text-xs font-semibold cursor-pointer focus:outline-none;
}

.card-lg {
  @apply bg-surface border border-border rounded-xl shadow-default p-5;
}
</style>
