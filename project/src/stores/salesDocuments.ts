import { bookingProductsText } from '@/utils/bookingProducts'
import { defineStore } from 'pinia'
import { insertRowsByDate } from '@/utils/billingRowOrder'
import { trackLoading } from '@/stores/loading'
import { firstSnapshot } from '@/utils/firstSnapshot'
import { ref, watch } from 'vue'
import { useDocumentSettingsStore, type PriceDisplay } from './documentSettings'
import { useBookingStore } from './booking'
import { useBillingRuleStore } from './billingRule'
import { useCustomerStore } from './customers'
import { useContactStore } from './contacts'
import { salesDocumentRepository } from '@/repositories/salesDocumentRepository'
import { salesDocumentItemRepository } from '@/repositories/salesDocumentItemRepository'
import { computeRowAmount, computeRowDiscountBaht, computeRowVat, computeDocumentTotals, bookingBillingRow } from '@/utils/documentTotals'
import { sortBookingsForDocumentMerge } from '@/utils/bookingMergeSort'
import { isBookingConfirmedForBilling, bookingStatusLabel } from '@/utils/bookingStatus'
import { salesDocumentStatusLabel } from '@/utils/salesDocumentStatus'
import { billingDocNo as billingDocNoOf } from '@/utils/customerShipment'
import { salesOrderLineDescription } from '@/utils/salesOrderDescription'
import { useDocumentNumberRegistryStore } from './documentNumberRegistry'
import { useAuditLogStore } from './auditLog'
import { useAuthStore } from './auth'
import type { Booking, BillingStatus } from '@/types'

export type SalesDocumentType = 'QUOTATION' | 'SALES_ORDER' | 'BILLING' | 'TAX_INVOICE' | 'RECEIPT' | 'CASH_SALE' | 'PURCHASE_ORDER'
// Future: 'CREDIT_NOTE' | 'DEBIT_NOTE' (Round 3) — leave the union open via this comment, don't build now.

/** QUOTATION เท่านั้น: เงื่อนไขการชำระที่เลือกในฟอร์ม — กำหนดว่าจะให้กรอกจำนวนวันเครดิต/แสดงวันครบกำหนดหรือไม่ */
export type PaymentTermMode = 'CREDIT_DAYS' | 'CASH' | 'CREDIT_NO_DATE'

/** ประเภทเอกสารต้นทางที่ใบเสร็จอ้างอิงตรงได้ — TAX_INVOICE (เดิม) หรือ BILLING ตรงๆ (ข้าม Tax Invoice ไปเลย, ดู createReceiptFromSourceDocs) */
export type ReceiptSourceType = 'TAX_INVOICE' | 'BILLING'

/** ค่าที่ผู้ใช้กรอกในหน้าสร้าง/แก้ไขใบเสร็จจากเอกสารต้นทาง (ReceiptCreateView.vue) */
export interface ReceiptFormOverrides {
  customer?: string
  reference?: string
  contactId?: string
  date?: Date
  customerAddress?: string
  customerZipCode?: string
  customerTaxId?: string
  salesperson?: string
  useESignature?: boolean
  note?: string
  internalNote?: string
}

/**
 * หนึ่ง union รวมทุกประเภทเอกสาร แทนที่จะแยก union ต่อประเภท เพราะสถานะของ BILLING ต้องคงค่าเดิมเป๊ะ
 * (มี UI ที่ผูกกับค่าพวกนี้อยู่แล้วจาก BillingView.vue) และ 'PAID' ต้องมีความหมายเดียวกันไม่ว่าจะเป็น
 * BILLING/TAX_INVOICE/CASH_SALE เพื่อให้ยอดรายรับสรุปรวมข้ามประเภทได้ ความถูกต้องของสถานะต่อประเภท
 * ควบคุมโดยฟังก์ชันของ store นี้ ไม่ใช่โดย TypeScript
 */
export type SalesDocumentStatus =
  | 'DRAFT' // QUOTATION + TAX_INVOICE สถานะเริ่มต้น, RECEIPT ใช้เป็น "รอดำเนินการ" ก่อนเก็บเงิน
  | 'WAITING_APPROVAL' // QUOTATION + SALES_ORDER
  | 'APPROVED' // QUOTATION + SALES_ORDER
  | 'REJECTED' // QUOTATION + SALES_ORDER — ไม่อนุมัติ กลับไปแก้ไข/รีเซ็ตได้
  | 'CONVERTED' // QUOTATION + SALES_ORDER (จบ flow อัตโนมัติ — ระบบสร้างเอกสาร/Booking ลูกให้แล้ว)
  | 'PROCESSED' // QUOTATION เท่านั้น — ผู้ใช้กดจบขั้นตอนเองด้วยมือ (ดำเนินการแล้ว) เหลือแค่รีเซ็ตได้
  | 'SENT' // TAX_INVOICE เท่านั้น
  | 'BILLING_PENDING' // BILLING เท่านั้น — คงค่าเดิมจาก BillingBatch.status
  | 'BILLED' // BILLING เท่านั้น — คงค่าเดิม
  | 'WAITING_PAYMENT' // BILLING เท่านั้น — คงค่าเดิม
  | 'PAID' // BILLING (คงค่าเดิม) + TAX_INVOICE + CASH_SALE + RECEIPT (ตั้งค่าตอนเก็บเงิน)
  | 'CLOSED' // BILLING เท่านั้น — คงค่าเดิม
  | 'ISSUED' // PURCHASE_ORDER — แทบไม่มีสถานะย่อย มีแล้วคือออกแล้ว

export interface SalesDocument {
  id: string
  type: SalesDocumentType
  /** เลขที่เอกสาร เช่น QT2569-0001 / VB2569-0001 / INV2569-0001 / RE2569-0001 / CS2569-0001 */
  number: string
  customer: string
  status: SalesDocumentStatus
  date: Date
  amount: number
  /** BILLING/TAX_INVOICE/RECEIPT: งานขนส่งที่เอกสารนี้ครอบคลุม */
  bookingIds: string[]
  /** TAX_INVOICE/RECEIPT: เอกสาร BILLING ต้นทางที่ออกเอกสารนี้มา */
  batchId?: string
  /** RECEIPT ชี้ไปใบแจ้งหนี้ต้นทาง / TAX_INVOICE หรือ BILLING ชี้ไปใบเสนอราคาที่แปลงมา */
  parentDocumentId?: string
  /** QUOTATION/SALES_ORDER/DELIVERY: id ของเอกสารที่ถูกแปลงไปสร้าง (ใบแจ้งหนี้/ใบวางบิล) */
  convertedToDocumentIds?: string[]
  /** BILLING/RECEIPT ที่รวมหลายเอกสารต้นทาง (ใบวางบิลรวม/ใบเสร็จรวม): รายการ id เอกสารต้นทางทั้งหมดที่ถูกนำมารวม */
  sourceDocumentIds?: string[]
  creditDays?: number
  dueDate?: Date
  paidDate?: Date
  /** RECEIPT + TAX_INVOICE: วิธีการรับชำระที่บันทึกตอนกด "เก็บเงิน"/"บันทึกการชำระเงิน" เช่น เงินสด/โอนเงิน/เช็ค */
  paymentMethod?: string
  /** TAX_INVOICE เท่านั้น: ชื่อธนาคารที่บันทึกตอน "บันทึกการชำระเงิน" — มีความหมายเฉพาะตอน paymentMethod เป็นโอนเงิน/เช็ค */
  paymentBankName?: string
  /** TAX_INVOICE เท่านั้น: เลขที่รายการโอน/เลขที่เช็ค ที่บันทึกตอน "บันทึกการชำระเงิน" */
  paymentReference?: string
  /** BILLING เท่านั้น คงค่าเดิมจาก BillingBatch */
  label?: string
  dateFrom?: Date
  dateTo?: Date
  paymentProofImage?: string
  reference?: string
  vatRate?: number
  vatAmount?: number
  whtRate?: number
  whtAmount?: number
  createdAt: Date
  /** QUOTATION: snapshot ข้อมูลลูกค้า ณ ตอนสร้างเอกสาร (แก้ไขได้อิสระจากสมุดรายชื่อ ไม่ผูก live กับ CustomerRecord) */
  customerAddress?: string
  customerZipCode?: string
  customerTaxId?: string
  customerBranchName?: string
  /** QUOTATION: ชื่อโปรเจ็ค (free text — ระบบยังไม่มี Project entity) */
  project?: string
  /** QUOTATION: ชื่อพนักงานขาย */
  salesperson?: string
  /** QUOTATION: รหัสสกุลเงิน เช่น THB (ระบบรองรับสกุลเดียวในตอนนี้) */
  currencyCode?: string
  /** QUOTATION: คลังสินค้าที่อ้างอิงบนเอกสาร (ระบบยังไม่มีหลายคลัง เก็บเป็น free text) */
  warehouse?: string
  /** QUOTATION: โหมดแสดงราคาของเอกสารนี้โดยเฉพาะ (แยกจาก documentSettingsStore.settings.priceDisplay ที่เป็นค่า default ทั้งระบบ) */
  priceMode?: PriceDisplay
  /** QUOTATION: คำอธิบายสรุปเอกสาร (แยกจากรายละเอียดรายบรรทัด) */
  description?: string
  /** QUOTATION: หมายเหตุที่พิมพ์บนเอกสาร */
  note?: string
  /** QUOTATION: โน้ตภายในบริษัท ไม่พิมพ์บนเอกสาร */
  internalNote?: string
  /** QUOTATION: ไฟล์แนบ (data URL) */
  attachmentImage?: string
  /** BILLING: รูปแนบหลายรูป (download URL ใน Storage โฟลเดอร์ sales-doc-uploads/) — ใบเก่าที่มีแค่ attachmentImage ยังแสดงได้ */
  attachmentImages?: string[]
  /** RECEIPT: ยอดเงินที่ได้รับจริงตอนกด "เก็บเงิน" (ยอดรับสุทธิ) */
  receivedAmount?: number
  /** RECEIPT: รายการปรับลด(+)/เพิ่ม(-) ตอนเก็บเงิน เช่น ส่วนลดพิเศษ/ค่าธรรมเนียมโอน — ยอดเงินขาด/เกิน = รับ + หัก ณ ที่จ่าย + ปรับลด - ยอดที่ต้องชำระ */
  paymentAdjustment?: number
  /** RECEIPT: คำอธิบายรายการปรับลด/เพิ่ม */
  paymentAdjustmentLabel?: string
  /** TAX_INVOICE: สถานะก่อนถูกปิดเป็น PAID โดยการเก็บเงินที่ใบเสร็จ — ใช้คืนสถานะตอนรีเซ็ตใบเสร็จ (resetReceiptPayment) */
  statusBeforeReceiptPaid?: SalesDocumentStatus
  /** QUOTATION: แสดงลายเซ็นอิเล็กทรอนิกส์/ตรายางบนเอกสารหรือไม่ */
  useESignature?: boolean
  /** QUOTATION: ยอดส่วนลดรวม คำนวณจากส่วนลดต่อรายการ ณ ตอนบันทึก */
  discountTotal?: number
  /** QUOTATION: เงื่อนไขการชำระที่เลือกในฟอร์ม (กำหนดว่าจะแสดงช่องจำนวนวัน/วันครบกำหนดหรือไม่) */
  paymentTermMode?: PaymentTermMode
  /**
   * ผู้ติดต่อของลูกค้า (ContactRecord.id) ที่ใช้บนเอกสารนี้ — เก็บเป็น Snapshot ของชื่อ/ตำแหน่ง/เบอร์/อีเมล ณ ตอน
   * ออกเอกสาร (contactName/contactPosition/contactPhone/contactEmail) ตาม pattern เดียวกับ customerAddress/
   * customerZipCode/customerTaxId ด้านบนที่ snapshot ข้อมูลลูกค้าไว้อยู่แล้ว ไม่ผูก live กับ ContactRecord — ถ้า
   * แก้ไขผู้ติดต่อภายหลัง เอกสารเก่าที่ออกไปแล้วจะยังเห็นข้อมูล ณ ตอนออกเอกสารเดิม ไม่เปลี่ยนตาม
   * ห้ามใช้ Current User (authStore) แทนค่านี้เด็ดขาด — เป็นคนละ Entity กัน (ผู้ใช้ระบบ vs ผู้ติดต่อของลูกค้า)
   */
  contactId?: string
  contactName?: string
  contactPosition?: string
  contactPhone?: string
  contactEmail?: string
}

/**
 * ใช้แทน Firestore subcollection ด้วย flat array + FK (documentId) — ใช้เฉพาะ QUOTATION/CASH_SALE เท่านั้น
 * BILLING/TAX_INVOICE/RECEIPT ยังคงดึงรายการจาก bookingIds สด (1 งาน = 1 บรรทัด) เหมือนเดิมที่
 * BillingNoteView.vue/InvoiceDocumentView.vue ทำอยู่แล้ว — ห้ามสร้างแถว item ให้ 3 ประเภทนี้
 */
export interface SalesDocumentItem {
  id: string
  /** FK → SalesDocument.id */
  documentId: string
  description: string
  /** FK → inventory Product.id ถ้าเลือกจาก Product Master */
  productId?: string
  qty: number
  unit: string
  unitPrice: number
  /** ส่วนลดรายการ (%) */
  discountPercent?: number
  /** โหมดส่วนลดรายการนี้ — ไม่มีค่า/'percent' = ใช้ discountPercent, 'fixed' = ใช้ discountAmount (บาท) */
  discountMode?: 'percent' | 'fixed'
  /** ส่วนลดรายการแบบตายตัว (บาท) ใช้เมื่อ discountMode === 'fixed' */
  discountAmount?: number
  /** ยอดที่คำนวณ ณ ตอนบันทึก = qty * unitPrice หักส่วนลดแล้ว ไม่คำนวณสดใหม่ทุกครั้ง */
  amount: number
  vatRate?: number
  /** อัตราภาษีหัก ณ ที่จ่าย (%) ของรายการนี้ ไม่มีค่า/0 = ไม่หัก */
  whtRate?: number
  sortOrder: number
  /** ฟิลด์ต่อไปนี้มีเฉพาะรายการที่มาจากงานขนส่ง (Billing/Tax Invoice ที่สร้างจาก Booking โดยตรง) ใช้แสดงตารางแบบราย
   *  เที่ยวบนเอกสารพิมพ์ ให้ตรงกับฟอร์แมตเอกสารจริงของบริษัท (คอลัมน์ วันที่ส่ง/ทะเบียนรถ/อ้างถึงเอกสาร/ใบขนส่ง) —
   *  เอกสารที่กรอกเอง/มาจากใบเสนอราคาจะไม่มีค่าเหล่านี้ (undefined) และตกกลับไปใช้ตารางแบบเดิม */
  shipDate?: Date
  plate?: string
  referenceDoc?: string
  deliveryNo?: string
}

/** ค่าที่แก้ไขได้ก่อนสร้างจริง ตอนแปลงใบเสนอราคาเป็นเอกสารอื่น (ดูหน้า QuotationConvertView.vue) */
export interface QuotationConvertOverrides {
  customer?: string
  reference?: string
  /** TAX_INVOICE เท่านั้น */
  creditDays?: number
  items?: Array<Omit<SalesDocumentItem, 'id' | 'documentId' | 'sortOrder'>>
}

/**
 * ฟอร์มกรอกเอกสารแบบเต็ม ใช้ร่วมกันทุกหน้า "สร้างใหม่" (BillingFormView/TaxInvoiceFormView/ReceiptFormView)
 * ที่ทำ UI แบบเดียวกับ QuotationFormView.vue — ฟิลด์ตรงกับ createQuotation ทุกตัว ต่างกันแค่ type/status/numbering
 */
export interface ManualDocumentFormData {
  customer: string
  items: Array<Omit<SalesDocumentItem, 'id' | 'documentId' | 'sortOrder'>>
  number?: string
  date?: Date
  creditDays?: number
  reference?: string
  customerAddress?: string
  customerZipCode?: string
  customerTaxId?: string
  customerBranchName?: string
  project?: string
  salesperson?: string
  currencyCode?: string
  warehouse?: string
  priceMode?: PriceDisplay
  description?: string
  note?: string
  internalNote?: string
  attachmentImage?: string
  attachmentImages?: string[]
  useESignature?: boolean
  discountTotal?: number
  vatRate?: number
  vatAmount?: number
  whtRate?: number
  whtAmount?: number
  paymentTermMode?: PaymentTermMode
  /** RECEIPT เท่านั้น */
  paymentMethod?: string
  /** BILLING/TAX_INVOICE ที่กรอกฟอร์มนี้โดยดึงข้อมูลมาจากใบเสนอราคา — ใช้ผูก parentDocumentId และปิดสถานะใบเสนอราคาต้นทางเป็น CONVERTED */
  sourceQuotationId?: string
  /** TAX_INVOICE ที่กรอกฟอร์มนี้โดยดึงข้อมูลมาจากใบวางบิล — ใช้ผูก parentDocumentId, สำเนา bookingIds และปิดสถานะใบวางบิลต้นทางเป็น BILLED */
  sourceBillingId?: string
  /** งานขนส่งเฉพาะกลุ่มที่ต้องการ claim จากใบวางบิลต้นทาง (sourceBillingId) — ใช้ตอนใบวางบิลมีสินค้าหลาย Feed แล้วต้อง
   *  แยกออกใบแจ้งหนี้ทีละ Feed (ดู BillingListView.vue) ไม่ระบุ = claim ทั้งหมดของใบวางบิลต้นทางเหมือนพฤติกรรมเดิม */
  bookingIds?: string[]
  /** ผู้ติดต่อของลูกค้าที่ผู้ใช้เลือกในฟอร์ม (ContactRecord.id) — ถ้าไม่ส่งมา จะ fallback ไปใช้ Primary Contact ของลูกค้ารายนั้นแทน (ดู resolveContactSnapshot) */
  contactId?: string
}

/** ตัวเลือกก่อนบันทึกจริงของ createBillingFromBookings/createTaxInvoiceFromBookings/createReceiptFromBookings —
 *  ให้ผู้ใช้แก้ลูกค้า/เลขที่เอกสาร/ที่อยู่/เลขผู้เสียภาษี/รายการ (ตรวจสอบ/ติ๊กภาษีรายบรรทัด) ในหน้า Create/Edit ก่อนกด
 *  บันทึกจริง (ดู module scope comment ด้านล่างเรื่อง TS4025 — ต้องอยู่ scope นี้เหมือนกัน) */
export interface FromBookingsOverrides {
  customer?: string
  reference?: string
  contactId?: string
  /** เลขที่เอกสาร กำหนดเองได้ — ถ้าไม่ระบุจะออกเลขอัตโนมัติ (ผู้ใช้แก้ได้ในหน้า Create/Edit ก่อนกดบันทึก) */
  number?: string
  customerAddress?: string
  customerZipCode?: string
  customerTaxId?: string
  customerBranchName?: string
  /** รายการที่ผู้ใช้ตรวจสอบ/แก้ไขแล้วในหน้า Create/Edit (เช่น ติ๊ก/ถอดภาษีรายบรรทัด) — ถ้าไม่ส่งมาจะคำนวณจาก
   *  bookingBillingRow ของแต่ละ booking ตรงๆ เหมือนพฤติกรรมเดิม (ดู pattern เดียวกับ QuotationConvertOverrides.items) */
  items?: Array<Omit<SalesDocumentItem, 'id' | 'documentId' | 'sortOrder'>>
}

/** ย้ายมาไว้ module scope (เดิมอยู่ในฟังก์ชัน setup ของ store) เพราะ backfillBillingVatFromBookings() คืนค่าเป็น
 *  BillingVatBackfillReport แล้ว store ทั้งก้อน export ออกไปเป็น public API — TS ต้องการให้ type ที่ปรากฏใน public
 *  signature ใดๆ อยู่ใน scope ที่มองเห็นได้จากภายนอกไฟล์เพื่อ generate .d.ts ได้ถูกต้อง (TS4025) ย้ายเฉยๆ ไม่มีผลต่อ
 *  runtime เลย (interface ถูกลบทิ้งหมดตอน compile) */
export interface BillingVatBackfillTotals {
  amount: number
  discountTotal?: number
  vatAmount?: number
  vatRate?: number
}
export interface BillingVatBackfillChange {
  billingId: string
  billingNumber: string
  customer: string
  before: BillingVatBackfillTotals
  after: BillingVatBackfillTotals
}
export interface BillingVatBackfillDownstreamMismatch {
  /** เลขที่เอกสารต้นทาง (ใบวางบิลที่เพิ่งซิงก์ยอดใหม่) */
  billingId: string
  billingNumber: string
  /** เลขที่เอกสารปลายทางที่ยอดไม่ตรงกับใบวางบิลต้นทางหลังซิงก์ — ไม่ถูกแก้ไขให้อัตโนมัติ */
  downstreamType: 'TAX_INVOICE' | 'RECEIPT'
  downstreamId: string
  downstreamNumber: string
  /** ยอดที่ควรจะเป็นตามใบวางบิลต้นทางหลังซิงก์ (grandTotal = amount + vatAmount) */
  expected: BillingVatBackfillTotals & { grandTotal: number }
  /** ยอดที่เก็บอยู่จริงในเอกสารปลายทาง ณ ตอนนี้ (ไม่ถูกแตะต้อง) */
  stored: BillingVatBackfillTotals & { grandTotal: number }
  /** รายชื่อ field ที่ค่าไม่ตรงกันระหว่าง expected/stored เช่น ['vatRate', 'vatAmount', 'grandTotal'] */
  mismatchedFields: string[]
}
export interface BillingVatBackfillReport {
  /** true ถ้าเรียกใช้ตอนที่ store ของ Booking ยังโหลดจาก Firestore ไม่เสร็จ (เพิ่งเข้าเว็บมาสดๆ) — ตอนนี้ยังไม่ได้ตรวจ/แก้อะไรเลย
   *  ต้องลองกดใหม่อีกครั้งหลังหน้าโหลดข้อมูลเสร็จ ไม่งั้นจะเข้าใจผิดว่า Booking ต้นทางหาไม่เจอ (untraceable) ทั้งที่จริงๆ แค่ยังโหลดไม่เสร็จ */
  notReady: boolean
  totalCandidates: number
  updated: number
  unchanged: number
  untraceable: Array<{ billingId: string; billingNumber: string; reason: string }>
  changes: BillingVatBackfillChange[]
  downstreamMismatches: BillingVatBackfillDownstreamMismatch[]
}

/** รายงานความสอดคล้องของ numberRegistry ต่อ 1 ประเภทเอกสาร (ดู checkDocumentNumberRegistryConsistency) */
export interface DocumentNumberRegistryTypeReport {
  type: SalesDocumentType
  prefix: string
  /** จำนวนเอกสารประเภทนี้ที่ยังมีชีวิตอยู่จริงตอนนี้ */
  liveCount: number
  /** เลขที่เอกสารที่ยังมีชีวิตอยู่จริง แต่ยังไม่เคยถูก register เข้า numberRegistry.usedNumbers — เสี่ยงมากกว่าการชนเลขปกติ
   *  เพราะเอกสารใหม่ในอนาคตอาจถูกสร้างด้วยเลขซ้ำเป๊ะกับเอกสารที่ยังมีชีวิตอยู่นี้ได้เลย (ไม่ใช่แค่ชนกับเอกสารที่ถูกลบไปแล้ว) */
  missingFromUsedNumbers: string[]
  currentSequenceValue: number
  /** ค่าต่ำสุดที่ sequences[type] ควรเป็น เพื่อกัน peekNextSequence/nextSequence ในอนาคตออกเลขชนกับเลขที่เคยออกไปแล้ว
   *  (นับจาก usedNumbers ที่ prefix ตรงกับประเภทนี้ — ครอบคลุมทั้งเอกสารที่ยังอยู่และที่เคยถูกลบไปแล้ว "เท่าที่เคย register
   *  ไว้จริง" เอกสารเก่าก่อนมี numberRegistry ที่ถูกลบไปแล้วก่อนวันนี้ ไม่มีทาง recover เลขนั้นกลับมานับได้ — ดู
   *  หมายเหตุใน documentNumberRegistry.ts) */
  recommendedMinSequence: number
}

export interface DocumentNumberRegistryConsistencyReport {
  /** true ถ้าเรียกตอน salesDocuments ยังโหลดจาก Firestore ไม่เสร็จ — ยังไม่ได้ตรวจอะไรเลย ลองใหม่หลังโหลดเสร็จ */
  notReady: boolean
  perType: DocumentNumberRegistryTypeReport[]
}

/**
 * ผลตรวจสอบว่าเลขที่เอกสารนี้ "reuse" ได้ปลอดภัยไหม (Phase 4) — ดู checkDocumentNumberReuseEligibility
 * - เลขที่ยังไม่เคยถูกใช้เลย: eligible=true, previousDocumentId=undefined (ไม่ใช่กรณี reuse ตั้งแต่แรก)
 * - เลขที่มี Active Document ถือครองอยู่ตอนนี้: eligible=false เสมอ (ห้ามมี Active ซ้ำกันในเวลาเดียวกัน)
 * - เลขที่เคยถูกใช้แต่ไม่มี Active Document ถือครองแล้ว: eligible=true ถ้าไม่พบ reference ที่ยังค้างชี้ Document ID
 *   เดิมอยู่ (ตรวจจาก booking.billingNoteDocId/taxInvoiceDocId/receiptDocId และ parentDocumentId/sourceDocumentIds/
 *   convertedToDocumentIds ของเอกสารอื่น) — previousDocumentId มาจาก Audit Log ล่าสุดของเลขนี้ (อาจไม่มีค่าถ้าเอกสาร
 *   เดิมถูกลบไปก่อนที่ระบบจะมี Audit Log เลย — เป็นข้อจำกัดที่ยอมรับได้ตามที่ระบุไว้ ไม่ใช่บัค)
 */
export interface DocumentNumberReuseCheck {
  eligible: boolean
  reason?: string
  previousDocumentId?: string
}

/** รายละเอียดหัวใบวางบิลที่ createBillingFromBookings สรุปให้เอง — ตรงรูปแบบนี้ถึงจะอัปเดตตามงานที่เพิ่ม/เอาออก */
const AUTO_BILLING_DESCRIPTION = /^รายการขนส่งสินค้าห้วงระหว่างวันที่ .+ จำนวน \d+ เที่ยว$/

export const useSalesDocumentsStore = defineStore('salesDocuments', () => {
  const documents = ref<SalesDocument[]>([])
  const items = ref<SalesDocumentItem[]>([])
  const loading = ref(true)
  const error = ref<string | null>(null)

  /**
   * Snapshot ผู้ติดต่อของลูกค้า (Customer Contact) มาใส่บนเอกสาร ณ ตอนสร้าง — ถ้าผู้ใช้เลือกผู้ติดต่อเองในฟอร์ม
   * (explicitContactId) ใช้ตัวที่เลือกจริงเสมอ ค้นหาแบบไม่กรอง active เพราะผู้ใช้อาจเลือกไว้ตอนที่ contact ยัง active
   * อยู่ แล้วภายหลังถูกปิดใช้งาน — เอกสารที่ snapshot ไปแล้วต้องไม่เปลี่ยนตาม ถ้าไม่ได้เลือกมาจึง fallback ไปใช้ Primary
   * Contact ของลูกค้ารายนั้นเป็นค่าเริ่มต้นเหมือนเดิม (ดู stores/contacts.ts) — ตั้งใจไม่ใช้ authStore/ผู้ใช้ที่ login
   * อยู่มาแทนค่านี้เด็ดขาด เพราะเป็นคนละ Entity กัน (ผู้ใช้ระบบ vs ผู้ติดต่อของลูกค้า) ถ้าลูกค้ายังไม่มีผู้ติดต่อเลย
   * คืนค่าว่างทั้งหมด (แสดงเป็น "-" ตอน render เท่านั้น ไม่เขียน "-" ลง Firestore)
   */
  function resolveContactSnapshot(
    customerName: string,
    explicitContactId?: string
  ): {
    contactId?: string
    contactName?: string
    contactPosition?: string
    contactPhone?: string
    contactEmail?: string
  } {
    const contactStore = useContactStore()
    let selected = explicitContactId ? contactStore.contacts.find((c) => c.id === explicitContactId) : undefined
    if (!selected) {
      const customerStore = useCustomerStore()
      const customer = customerStore.customers.find((c) => c.name === customerName)
      if (!customer?.id) return {}
      selected = contactStore.primaryContactFor(customer.id) || undefined
    }
    if (!selected) return {}
    return {
      contactId: selected.id,
      contactName: selected.name || undefined,
      contactPosition: selected.position || undefined,
      contactPhone: selected.phone || undefined,
      contactEmail: selected.email || undefined,
    }
  }

  /**
   * Snapshot ที่อยู่/เลขผู้เสียภาษี/ชื่อสาขาของลูกค้า ณ ตอนสร้างเอกสาร — ดึงจาก CustomerRecord จริง (stores/customers.ts,
   * มี taxId/branchName/address/zipCode ครบ) ไม่ใช่ types/index.ts Customer เดิมที่ไม่มี field พวกนี้เลย เอกสารที่สร้าง
   * จากงานขนส่งตรง (createBillingFromBookings/createTaxInvoiceFromBookings/createReceiptFromBookings/
   * createInvoiceFromBilling) เดิมไม่เคยเรียกอะไรแบบนี้เลย ทำให้ไม่มีที่อยู่/เลขผู้เสียภาษีติดไปกับเอกสารเลย (ต่างจาก
   * เอกสารที่กรอกเองที่ฟอร์มเก็บ field พวกนี้ตรงๆ จากผู้ใช้) — ใช้ฟังก์ชันนี้ปิดช่องว่างให้เส้นทางจาก Booking เหมือนกันด้วย
   * ผู้ใช้ยังแก้ไขค่าที่ snapshot มาได้ทีหลังผ่านหน้า Create/Edit ตามปกติ (เอกสารไม่ผูก live กับ CustomerRecord)
   */
  function resolveCustomerTaxSnapshot(customerName: string): {
    customerAddress?: string
    customerZipCode?: string
    customerTaxId?: string
    customerBranchName?: string
  } {
    const customerStore = useCustomerStore()
    const customer = customerStore.customers.find((c) => c.name === customerName)
    if (!customer) return {}
    return {
      customerAddress: customer.address || undefined,
      customerZipCode: customer.zipCode || undefined,
      customerTaxId: customer.taxId || undefined,
      customerBranchName: customer.branchName || undefined,
    }
  }

  /**
   * Sales document data source: Firestore (แทน localStorage เดิม) เหมือน booking.ts แต่ฟังก์ชันสร้าง/แก้ไข/ลบ
   * เอกสารกระจายอยู่เกือบ 20 จุดในไฟล์นี้ (mutate documents.value/items.value ตรงๆ ทั้ง unshift/find+assign/filter)
   * จึงไม่คุ้มและเสี่ยงเกินไปที่จะรื้อทุกจุดให้เรียก repository เอง — ใช้ deep watcher เปรียบเทียบเนื้อหาต่อ
   * document/item (เหมือน lastKnownBookingJson ใน booking.ts) แล้ว upsert เฉพาะรายการที่เปลี่ยนจริงไป Firestore
   * และลบรายการที่หายไปจาก array (ครอบคลุมทั้งกรณีสร้างใหม่ แก้ไข และลบ โดยไม่ต้องแก้ฟังก์ชันเดิมแม้แต่บรรทัดเดียว)
   */
  const lastKnownDocJson = new Map<string, string>()
  const lastKnownItemJson = new Map<string, string>()

  /** id เอกสารที่มีอยู่บนเซิร์ฟเวอร์แล้ว (จาก snapshot ล่าสุด) — ใช้แยกว่าเขียนไม่สำเร็จตอน "สร้างใหม่" หรือตอน "แก้ไข" */
  const remoteDocIds = new Set<string>()
  /** ข้อความ error ล่าสุดที่เซิร์ฟเวอร์ปฏิเสธการบันทึกเอกสาร (แสดงให้ผู้ใช้เห็น ไม่เงียบ) */
  const lastWriteFailure = ref<{ number: string; message: string; at: Date } | null>(null)

  /**
   * เซิร์ฟเวอร์ปฏิเสธการบันทึกเอกสาร — เดิมแค่เก็บ error ไว้เงียบๆ เอกสารใหม่หายไปเอง (snapshot ถัดไปไม่มีมัน) แต่งานขนส่งที่ถูก
   * claim ไปแล้ว (billingNoteDocId/taxInvoiceDocId/receiptDocId) บันทึกสำเร็จ ค้างผูกกับเอกสารที่ไม่มีจริง ออกเอกสารใหม่ไม่ได้
   * ตอนนี้: เอกสารใหม่ที่บันทึกไม่สำเร็จ → ปลด claim ของงานที่ผูกกับมันคืนทันที + แจ้งผู้ใช้พร้อมข้อความจากเซิร์ฟเวอร์
   */
  function handleDocumentWriteFailure(id: string, number: string, err: any) {
    const message = [err?.code, err?.message].filter(Boolean).join(': ') || String(err)
    lastWriteFailure.value = { number, message, at: new Date() }
    if (!remoteDocIds.has(id)) {
      const bookingStore = useBookingStore()
      bookingStore.bookings.forEach((b) => {
        if (b.billingNoteDocId === id) b.billingNoteDocId = undefined
        if (b.taxInvoiceDocId === id) b.taxInvoiceDocId = undefined
        if (b.receiptDocId === id) b.receiptDocId = undefined
      })
      documents.value.forEach((d) => {
        if (d.convertedToDocumentIds?.includes(id)) d.convertedToDocumentIds = d.convertedToDocumentIds.filter((c) => c !== id)
      })
      bookingStore.addLog(`บันทึกเอกสาร ${number} ขึ้นเซิร์ฟเวอร์ไม่สำเร็จ — คืนสถานะงานที่ผูกไว้แล้ว (${message})`)
    }
    if (typeof window !== 'undefined')
      window.alert(`บันทึกเอกสาร ${number} ขึ้นเซิร์ฟเวอร์ไม่สำเร็จ — เอกสารนี้ไม่ถูกบันทึก กรุณาสร้างใหม่อีกครั้ง

ข้อความจากระบบ: ${message}
(ส่งข้อความนี้ให้ผู้ดูแลระบบได้)`)
  }

  function applyRemoteDocuments(remote: SalesDocument[], confirmedIds?: Set<string>) {
    // เอกสารที่ยืนยันบนเซิร์ฟเวอร์แล้วครั้งหนึ่งถือว่ามีอยู่จริง (snapshot ระหว่างรอเขียนรอบถัดไปไม่ทำให้หลุดจากชุดนี้)
    ;(confirmedIds ?? new Set(remote.map((d) => d.id))).forEach((id) => remoteDocIds.add(id))
    documents.value = remote
    lastKnownDocJson.clear()
    remote.forEach((d) => lastKnownDocJson.set(d.id, JSON.stringify(d)))
  }

  /**
   * รายการที่เครื่องนี้สั่งเขียน/ลบไปแล้วแต่ยังไม่เห็นผลใน snapshot — เอกสารหนึ่งใบบันทึกรายการทีละแถว (หลายสิบ write แยกกัน)
   * snapshot ที่มาระหว่างทางจึงอาจเห็นรายการรอบใหม่แค่บางส่วน หรือยังเห็นแถวที่สั่งลบไปแล้ว ถ้าเอา snapshot นั้นมาแทนทั้งชุด
   * store จะลืมแถวที่ยังเขียนไม่เสร็จ (บันทึกรอบถัดไปลบไม่ถึง ค้างบนเซิร์ฟเวอร์ = แถวซ้ำ ยอดเพี้ยน — บั๊ก INV202611160001)
   * หรือแถวที่ลบแล้วโผล่กลับมาให้หน้าแก้ไขหยิบไปบันทึกซ้ำ จึงรวม snapshot กับงานที่ยังค้างอยู่เสมอ
   */
  const pendingItemWrites = new Map<string, SalesDocumentItem>()
  const pendingItemDeletes = new Set<string>()

  function applyRemoteItems(remote: SalesDocumentItem[]) {
    const remoteIds = new Set(remote.map((i) => i.id))
    remoteIds.forEach((id) => pendingItemWrites.delete(id)) // เซิร์ฟเวอร์/แคชเห็นแถวที่เขียนแล้ว
    ;[...pendingItemDeletes].forEach((id) => {
      if (!remoteIds.has(id)) pendingItemDeletes.delete(id) // ลบสำเร็จแล้ว
    })
    const merged = [...remote.filter((i) => !pendingItemDeletes.has(i.id)), ...pendingItemWrites.values()]
    items.value = merged
    lastKnownItemJson.clear()
    merged.forEach((i) => lastKnownItemJson.set(i.id, JSON.stringify(i)))
  }

  watch(
    documents,
    (val) => {
      const currentIds = new Set(val.map((d) => d.id))
      val.forEach((d) => {
        const json = JSON.stringify(d)
        if (lastKnownDocJson.get(d.id) === json) return
        lastKnownDocJson.set(d.id, json)
        const { id, ...rest } = d
        salesDocumentRepository.set(id, rest).catch((err: any) => {
          error.value = err?.message || 'บันทึกเอกสารไป Firestore ไม่สำเร็จ'
          handleDocumentWriteFailure(id, d.number, err)
        })
      })
      lastKnownDocJson.forEach((_json, id) => {
        if (currentIds.has(id)) return
        lastKnownDocJson.delete(id)
        salesDocumentRepository.delete(id).catch((err: any) => {
          error.value = err?.message || 'ลบเอกสารจาก Firestore ไม่สำเร็จ'
        })
      })
    },
    { deep: true }
  )

  watch(
    items,
    (val) => {
      const currentIds = new Set(val.map((i) => i.id))
      val.forEach((i) => {
        const json = JSON.stringify(i)
        if (lastKnownItemJson.get(i.id) === json) return
        lastKnownItemJson.set(i.id, json)
        const { id, ...rest } = i
        pendingItemDeletes.delete(id)
        pendingItemWrites.set(id, i)
        salesDocumentItemRepository.set(id, rest).catch((err: any) => {
          pendingItemWrites.delete(id)
          error.value = err?.message || 'บันทึกรายการเอกสารไป Firestore ไม่สำเร็จ'
        })
      })
      lastKnownItemJson.forEach((_json, id) => {
        if (currentIds.has(id)) return
        lastKnownItemJson.delete(id)
        pendingItemWrites.delete(id)
        pendingItemDeletes.add(id)
        salesDocumentItemRepository.delete(id).catch((err: any) => {
          pendingItemDeletes.delete(id)
          error.value = err?.message || 'ลบรายการเอกสารจาก Firestore ไม่สำเร็จ'
        })
      })
    },
    { deep: true }
  )

  /** ไม่ auto-reseed ข้อมูลตัวอย่าง — collection ว่าง แปลว่ายังไม่มีเอกสารจริง ไม่ใช่ "ยังไม่ได้ migrate" */
  async function fetchAll() {
    loading.value = true
    error.value = null
    // listener ตัวเดียวต่อ collection ทำทั้งโหลดครั้งแรกและ realtime (เดิมอ่านทั้ง collection 2 รอบ) — snapshot แรก = โหลดเสร็จ
    try {
      await Promise.all([
        firstSnapshot((next, fail) =>
          salesDocumentRepository.subscribe(
            (docs, confirmedIds) => {
              if (docs) applyRemoteDocuments(docs, confirmedIds)
              else confirmedIds.forEach((cid) => remoteDocIds.add(cid))
              next()
            },
            (err) => {
              error.value = err?.message || 'เชื่อมต่อ realtime กับ Firestore ไม่สำเร็จ (เอกสาร)'
              fail(err)
            }
          )
        ),
        firstSnapshot((next, fail) =>
          salesDocumentItemRepository.subscribe(
            (docItems) => {
              applyRemoteItems(docItems)
              next()
            },
            (err) => {
              error.value = err?.message || 'เชื่อมต่อ realtime กับ Firestore ไม่สำเร็จ (รายการเอกสาร)'
              fail(err)
            }
          )
        ),
      ])
    } catch (err: any) {
      error.value = err?.message || 'โหลดเอกสารจาก Firestore ไม่สำเร็จ'
    } finally {
      loading.value = false
    }
  }

  const loadedPromise = trackLoading(fetchAll())
  /** รอเอกสาร+รายการโหลดรอบแรกเสร็จ — หน้าแก้ไขเอกสารต้องรอก่อนสร้างฟอร์ม (ดู router meta.waitForSalesDocuments) */
  const whenLoaded = () => loadedPromise

  const itemsForDocument = (documentId: string) => items.value.filter((i) => i.documentId === documentId).sort((a, b) => a.sortOrder - b.sortOrder)

  const genId = (prefix: string) => `${prefix}${Date.now()}${Math.random().toString(36).slice(2, 6)}`

  /** เลขที่เอกสาร = คำนำหน้า + วันที่ออกเอกสารแบบเต็ม (ค.ศ. YYYYMMDD) + เลขรัน เช่น BL202608040001 */
  const generateDocNumber = (prefix: string, seq: number, padding: number, date: Date) => {
    const yyyy = date.getFullYear()
    const mm = String(date.getMonth() + 1).padStart(2, '0')
    const dd = String(date.getDate()).padStart(2, '0')
    return `${prefix}${yyyy}${mm}${dd}${String(seq).padStart(padding, '0')}`
  }

  /**
   * กติกา (แทนที่ documentNumberRegistry.nextSequence/peekNextSequence เดิมทั้งหมด — ดูคอมเมนต์ deprecation ที่
   * documentNumberRegistry.ts): auto-generate เลขที่เอกสารต้องหา "เลขรันน้อยที่สุดที่ไม่มี Active Document ถือครองอยู่"
   * ไม่ใช่ตัวนับที่เดินหน้าอย่างเดียว — สแกนเฉพาะเอกสาร Active ที่ออกใน "ปีเดียวกับ date" เท่านั้น (เดิมเคย scope แบบ
   * global ไม่ผูกปีตามที่เคยยืนยันไว้ แต่เปลี่ยนใหม่ตามที่ตกลง: เลขรัน 4 หลักท้ายต้องรีเซ็ตกลับเป็น 0001 ทุกครั้งที่ขึ้นปีใหม่
   * เพื่อให้ตรงกับ pattern nextPoNo ที่มีอยู่แล้ว) แล้วคืนจำนวนเต็มบวกตัวแรก (เริ่มที่ 1) ที่ยังไม่มีเอกสาร Active ใด
   * ถือครองในปีนั้น เอกสารที่ถูกยกเลิก/ลบไปแล้ว (hard delete ตามเดิม) จะไม่ถูกนับว่า "ถือครอง" อีกต่อไป จึงทำให้เลขที่
   * ว่างแล้วถูกเสนอกลับมาใช้ได้ทันทีโดยไม่ต้องพิมพ์เอง — เลขที่เอกสารที่แก้ไขเองด้วยมือ (ผ่าน changeDocumentNumber หรือ
   * กรอกเลขที่กำหนดเองตอนสร้าง) ยังคงถูกนับเป็น "ถือครองแล้ว" ตามปกติ เพราะฟังก์ชันนี้สแกนจากเลขที่จริงที่เก็บอยู่ใน
   * เอกสาร ไม่ได้แยกจำว่าเลขไหนมาจากการแก้ไขเอง — เลขที่เอกสารที่ไม่ตรง pattern "prefix + ปี(4) + เดือนวัน(4) + เลขรัน"
   * (เช่น ผู้ใช้เคยพิมพ์เลขเองแบบอิสระ) จะถูกข้ามไปเฉยๆ ไม่นับเป็นเลขรันที่ถูกถือครอง เพราะไม่ใช่ส่วนหนึ่งของชุดเลข
   * auto-generate นี้
   */
  function nextFreeSequence(salesDocType: SalesDocument['type'], prefix: string, extraNumbers: string[] = [], date: Date = new Date()): number {
    const yyyy = date.getFullYear()
    const pattern = new RegExp(`^${prefix}${yyyy}\\d{4}(\\d+)$`)
    const occupied = new Set<number>()
    for (const d of documents.value) {
      if (d.type !== salesDocType) continue
      const m = d.number.match(pattern)
      if (!m) continue
      occupied.add(parseInt(m[1], 10))
    }
    /** ใบแจ้งหนี้ (TAX_INVOICE) ใช้ prefix 'INV' ร่วมกับระบบเก่า bookingStore.documents (LegacySalesDocument) ที่ยังมี
     *  เอกสารค้างอยู่ — ต้องนับเลขที่ถูกใช้ในระบบเก่านี้ด้วยกันเป็น "ถือครองแล้ว" กันชนข้ามระบบ (สืบทอดมาจากสูตรนับเดิม) */
    for (const num of extraNumbers) {
      const m = num.match(pattern)
      if (!m) continue
      occupied.add(parseInt(m[1], 10))
    }
    let n = 1
    while (occupied.has(n)) n++
    return n
  }

  /** เลขที่เอกสาร auto-generate ตัวถัดไปแบบเต็ม (prefix+วันที่+เลขรัน) ใช้ได้ทั้งตอนแสดงตัวอย่างในฟอร์มก่อนบันทึก
   *  และตอนสร้างเอกสารจริง เพราะ nextFreeSequence ไม่ mutate ค่าอะไรเลย (คำนวณจากเอกสาร Active ปัจจุบันสดๆ ทุกครั้ง) */
  function peekNextDocumentNumber(salesDocType: SalesDocument['type'], prefix: string, padding: number, extraNumbers: string[] = []): string {
    const now = new Date()
    return generateDocNumber(prefix, nextFreeSequence(salesDocType, prefix, extraNumbers, now), padding, now)
  }

  /** รวมค่า override (จากหน้า QuotationConvertView.vue) เข้ากับข้อมูลต้นทางของใบเสนอราคา ก่อนสร้างเอกสารใหม่ */
  function resolveConvertInputs(doc: SalesDocument, overrides?: QuotationConvertOverrides) {
    const customer = overrides?.customer?.trim() || doc.customer
    /** ค่าเริ่มต้นของเลขที่อ้างอิงเอกสารใหม่ = เลขที่เอกสารต้นทาง (doc.number) ไม่ใช่ reference เดิมของเอกสารต้นทาง
     *  (ซึ่งอาจเป็นค่าที่สืบทอดมาจากเอกสารรุ่นก่อนหน้าอีกที) เพื่อให้ตามสายเอกสารย้อนกลับได้ถูกต้องเสมอ */
    const reference = overrides?.reference !== undefined ? overrides.reference : doc.number
    const itemRows = overrides?.items ?? itemsForDocument(doc.id).map(({ id, documentId, sortOrder, ...rest }) => rest)
    /** คิด VAT/ส่วนลดจากผลรวมรายแถวของ itemRows เสมอ (computeDocumentTotals) ไม่ใช้อัตราภาษีเดียวคูณยอดรวมเอกสารแบบเดิม
     *  อีกต่อไป — ทั้งกรณีไม่ override (itemRows = รายการเดิมของ doc ซึ่งแต่ละแถวมี vatRate ของตัวเองอยู่แล้ว) และกรณี
     *  override (ผู้ใช้แก้ไขรายการในหน้า DocumentConvertView.vue ซึ่งมีช่องภาษี(%) รายแถวเหมือนฟอร์มอื่นๆ) ให้ผลลัพธ์ที่
     *  ถูกต้องตรงกันเสมอโดยไม่ต้องมี Special Case แยกสอง Path เหมือนเดิม */
    const totals = computeDocumentTotals(itemRows)
    return { customer, reference, itemRows, amount: totals.amount, discountTotal: totals.discountTotal, vatRate: totals.vatRate, vatAmount: totals.vatAmount }
  }

  function addItemsToDocument(documentId: string, rows: Array<Omit<SalesDocumentItem, 'id' | 'documentId' | 'sortOrder'>>) {
    rows.forEach((row, idx) => {
      items.value.push({ ...row, id: genId('sitem'), documentId, sortOrder: idx })
    })
  }

  /**
   * ผูกเอกสารที่สร้างจากฟอร์มกรอกเอง (createBillingManual/createTaxInvoiceManual) กลับไปยังเอกสารต้นทาง เมื่อฟอร์มถูก
   * เปิดมาจากดรอปดาวน์สถานะของใบเสนอราคา/ใบวางบิล (ผ่าน documentPrefillStore) — ปิดสถานะเอกสารต้นทางเหมือนกับที่
   * convertQuotationToBilling/createInvoiceFromQuotation/createInvoiceFromBilling ทำ เพื่อไม่ให้เอกสารต้นทางค้างสถานะเดิม
   */
  function linkManualDocToSource(doc: SalesDocument, data: ManualDocumentFormData) {
    if (data.sourceQuotationId) {
      const quotation = documents.value.find((d) => d.id === data.sourceQuotationId && d.type === 'QUOTATION')
      if (quotation) {
        doc.parentDocumentId = quotation.id
        quotation.status = 'CONVERTED'
        quotation.convertedToDocumentIds = [...(quotation.convertedToDocumentIds || []), doc.id]
      }
    }
    if (data.sourceBillingId) {
      const billing = documents.value.find((d) => d.id === data.sourceBillingId && d.type === 'BILLING')
      if (billing) {
        /** เฉพาะงานขนส่งที่ระบุมาจริง (data.bookingIds) ไม่ใช่ทั้งหมดของใบวางบิลเสมอไป — ใบวางบิลที่มีสินค้าหลาย Feed
         *  ต้องแยกออกใบแจ้งหนี้ทีละ Feed ทีละครั้ง (ดู BillingListView.vue) ไม่ระบุมา = claim ทั้งหมดเหมือนพฤติกรรมเดิม */
        const claimedBookingIds = data.bookingIds && data.bookingIds.length ? data.bookingIds : billing.bookingIds
        doc.parentDocumentId = billing.id
        doc.bookingIds = claimedBookingIds
        billing.convertedToDocumentIds = [...(billing.convertedToDocumentIds || []), doc.id]
        /** claim งานขนส่งที่ผูกกับใบวางบิลนี้ด้วย taxInvoiceDocId (เหมือน createInvoiceFromBilling) — ห้ามเขียน
         *  b.billingStatus แบบเดิม เพราะเป็นฟิลด์เก่าที่ไม่มีความหมายแล้วหลัง redesign เป็นระบบ claim field
         *  (ดู createBillingFromBookings/createInvoiceFromBilling) การเช็คว่างานเหล่านี้ยังไม่ถูก claim ไปแล้ว
         *  ต้องทำก่อนสร้างเอกสารจริง ดู eligibility guard ใน createTaxInvoiceManual */
        const bookingStore = useBookingStore()
        claimedBookingIds.forEach((bid) => {
          const b = bookingStore.bookings.find((bk) => bk.id === bid)
          if (b) b.taxInvoiceDocId = doc.id
        })
        /** ใบวางบิลปิดเป็น BILLED ก็ต่อเมื่องานขนส่งทุกรายการของใบวางบิลนี้ถูก claim ครบแล้วเท่านั้น (อาจถูก claim ไปคนละ
         *  ใบแจ้งหนี้ต่อ Feed) ถ้ายังไม่ครบ คงสถานะ BILLING_PENDING ไว้ เพื่อให้ยังกด "สร้างใบกำกับภาษี" ต่อ Feed ที่เหลือได้ */
        const allClaimed = billing.bookingIds.every((bid) => bookingStore.bookings.find((bk) => bk.id === bid)?.taxInvoiceDocId)
        if (allClaimed) billing.status = 'BILLED'
      }
    }
  }

  function createQuotation(data: {
    customer: string
    items: Array<Omit<SalesDocumentItem, 'id' | 'documentId' | 'sortOrder'>>
    /** เลขที่เอกสาร กำหนดเองได้ — ถ้าไม่ระบุจะออกเลขอัตโนมัติตามปกติ */
    number?: string
    date?: Date
    creditDays?: number
    reference?: string
    customerAddress?: string
    customerZipCode?: string
    customerTaxId?: string
    customerBranchName?: string
    project?: string
    salesperson?: string
    currencyCode?: string
    warehouse?: string
    priceMode?: PriceDisplay
    description?: string
    note?: string
    internalNote?: string
    attachmentImage?: string
    useESignature?: boolean
    discountTotal?: number
    vatAmount?: number
    whtAmount?: number
    paymentTermMode?: PaymentTermMode
  }): SalesDocument {
    const documentSettingsStore = useDocumentSettingsStore()
    const numbering = documentSettingsStore.settings.numbering.quotation
    const amount = data.items.reduce((sum, i) => sum + i.amount, 0)
    const now = new Date()
    const issueDate = data.date || now
    const seq = nextFreeSequence('QUOTATION', numbering.prefix, [], issueDate)
    const dueDate = data.creditDays !== undefined ? new Date(issueDate) : undefined
    if (dueDate) dueDate.setDate(dueDate.getDate() + (data.creditDays || 0))
    const doc: SalesDocument = {
      id: genId('sdoc'),
      type: 'QUOTATION',
      number: data.number?.trim() || generateDocNumber(numbering.prefix, seq, numbering.padding, issueDate),
      customer: data.customer,
      status: 'DRAFT',
      date: issueDate,
      amount,
      bookingIds: [],
      creditDays: data.creditDays,
      dueDate,
      reference: data.reference,
      convertedToDocumentIds: [],
      createdAt: now,
      customerAddress: data.customerAddress,
      customerZipCode: data.customerZipCode,
      customerTaxId: data.customerTaxId,
      customerBranchName: data.customerBranchName,
      project: data.project,
      salesperson: data.salesperson,
      currencyCode: data.currencyCode,
      warehouse: data.warehouse,
      priceMode: data.priceMode,
      description: data.description,
      note: data.note,
      internalNote: data.internalNote,
      attachmentImage: data.attachmentImage,
      useESignature: data.useESignature,
      discountTotal: data.discountTotal,
      vatAmount: data.vatAmount,
      whtAmount: data.whtAmount,
      paymentTermMode: data.paymentTermMode,
    }
    documents.value.unshift(doc)
    addItemsToDocument(doc.id, data.items)
    useBookingStore().addLog('สร้างเอกสาร ' + doc.number, { docId: doc.id })
    return doc
  }

  function sendQuotationForApproval(id: string) {
    const doc = documents.value.find((d) => d.id === id && d.type === 'QUOTATION')
    if (!doc || doc.status !== 'DRAFT') return
    doc.status = 'WAITING_APPROVAL'
  }

  function approveQuotation(id: string) {
    const doc = documents.value.find((d) => d.id === id && d.type === 'QUOTATION')
    if (!doc || doc.status !== 'WAITING_APPROVAL') return
    doc.status = 'APPROVED'
  }

  /** ไม่อนุมัติใบเสนอราคา — เรียกได้จากทุกสถานะก่อนแปลงเป็นเอกสารแล้ว กลับไปแก้ไขหรือรีเซ็ตต่อได้ */
  function rejectQuotation(id: string) {
    const doc = documents.value.find((d) => d.id === id && d.type === 'QUOTATION')
    if (!doc || doc.status === 'CONVERTED') return
    doc.status = 'REJECTED'
  }

  /** รีเซ็ตกลับไปเป็นร่าง — ใช้ไม่ได้กับเอกสารที่แปลงเป็นใบแจ้งหนี้/ขายเงินสดไปแล้ว เพราะมีเอกสารลูกผูกอยู่ */
  function resetQuotation(id: string) {
    const doc = documents.value.find((d) => d.id === id && d.type === 'QUOTATION')
    if (!doc || doc.status === 'CONVERTED') return
    doc.status = 'DRAFT'
  }

  /** ปิดจบขั้นตอนการออกเอกสารด้วยมือ (ปุ่ม "ดำเนินการแล้ว") — กดได้เฉพาะจากสถานะอนุมัติแล้ว จากนี้ทำได้แค่รีเซ็ต */
  function markQuotationProcessed(id: string) {
    const doc = documents.value.find((d) => d.id === id && d.type === 'QUOTATION')
    if (!doc || doc.status !== 'APPROVED') return
    doc.status = 'PROCESSED'
  }

  /** แก้ไขใบเสนอราคา (ก่อนแปลงเป็นเอกสารแล้ว) — แทนที่ field เอกสาร + รายการทั้งหมด ไม่เปลี่ยนเลขที่/สถานะ */
  function updateQuotation(
    id: string,
    data: Omit<Parameters<typeof createQuotation>[0], 'date'> & { date?: Date }
  ): SalesDocument | null {
    const doc = documents.value.find((d) => d.id === id && d.type === 'QUOTATION')
    if (!doc || doc.status === 'CONVERTED') return null
    const amount = data.items.reduce((sum, i) => sum + i.amount, 0)
    doc.customer = data.customer
    doc.amount = amount
    if (data.number?.trim()) doc.number = data.number.trim()
    if (data.date) doc.date = data.date
    doc.creditDays = data.creditDays
    if (data.creditDays !== undefined) {
      const dueDate = new Date(doc.date)
      dueDate.setDate(dueDate.getDate() + data.creditDays)
      doc.dueDate = dueDate
    } else {
      doc.dueDate = undefined
    }
    doc.paymentTermMode = data.paymentTermMode
    doc.reference = data.reference
    doc.customerAddress = data.customerAddress
    doc.customerZipCode = data.customerZipCode
    doc.customerTaxId = data.customerTaxId
    doc.customerBranchName = data.customerBranchName
    doc.project = data.project
    doc.salesperson = data.salesperson
    doc.currencyCode = data.currencyCode
    doc.warehouse = data.warehouse
    doc.priceMode = data.priceMode
    doc.description = data.description
    doc.note = data.note
    doc.internalNote = data.internalNote
    doc.attachmentImage = data.attachmentImage
    doc.useESignature = data.useESignature
    doc.discountTotal = data.discountTotal
    doc.vatAmount = data.vatAmount
    doc.whtAmount = data.whtAmount
    items.value = items.value.filter((i) => i.documentId !== id)
    addItemsToDocument(id, data.items)
    useBookingStore().addLog('แก้ไขเอกสาร ' + doc.number, { docId: doc.id })
    return doc
  }

  /** สร้างใบเสนอราคาใหม่จากใบเดิม (เลขที่ใหม่ สถานะร่าง ไม่ผูกกับเอกสารที่แปลงไปแล้ว) */
  function duplicateQuotation(id: string): SalesDocument | null {
    const doc = documents.value.find((d) => d.id === id && d.type === 'QUOTATION')
    if (!doc) return null
    const sourceItems = itemsForDocument(id).map(({ id: _id, documentId: _documentId, sortOrder: _sortOrder, ...rest }) => rest)
    return createQuotation({
      customer: doc.customer,
      items: sourceItems,
      creditDays: doc.creditDays,
      reference: doc.reference,
      customerAddress: doc.customerAddress,
      customerZipCode: doc.customerZipCode,
      customerTaxId: doc.customerTaxId,
      customerBranchName: doc.customerBranchName,
      project: doc.project,
      salesperson: doc.salesperson,
      currencyCode: doc.currencyCode,
      warehouse: doc.warehouse,
      priceMode: doc.priceMode,
      description: doc.description,
      note: doc.note,
      internalNote: doc.internalNote,
      useESignature: doc.useESignature,
      discountTotal: doc.discountTotal,
      vatAmount: doc.vatAmount,
      whtAmount: doc.whtAmount,
      paymentTermMode: doc.paymentTermMode,
    })
  }

  /** ลบใบเสนอราคา (ไม่กระทบเอกสารลูกที่แปลงไปแล้ว ถ้ามี) */
  function deleteQuotation(id: string) {
    const doc = documents.value.find((d) => d.id === id && d.type === 'QUOTATION')
    if (!doc) return false
    documents.value = documents.value.filter((d) => d.id !== id)
    items.value = items.value.filter((i) => i.documentId !== id)
    return true
  }

  /**
   * ออกใบส่งสินค้า/ใบแจ้งหนี้/ใบกำกับภาษี (TAX_INVOICE) จากใบเสนอราคาที่อนุมัติแล้ว — เป็นฟังก์ชันเฉพาะของ
   * Dropdown การดำเนินการในหน้าใบเสนอราคา แยกจากฟังก์ชันแปลงเอกสารอื่นๆ โดยเจตนา
   * ก่อน Step 5 (ย้าย Billing/Invoice เดิมมาที่ store นี้) เลขที่ใบแจ้งหนี้ยังต้องนับรวมกับ
   * bookingStore.documents ของระบบเดิมด้วย เพราะทั้งสองฝั่งใช้ prefix 'INV' เดียวกัน ไม่งั้นเลขที่จะซ้ำกัน
   */
  function createInvoiceFromQuotation(id: string, overrides?: QuotationConvertOverrides): SalesDocument | null {
    const doc = documents.value.find((d) => d.id === id && d.type === 'QUOTATION')
    if (!doc || (doc.status !== 'APPROVED' && doc.status !== 'WAITING_APPROVAL')) return null
    const documentSettingsStore = useDocumentSettingsStore()
    const bookingStore = useBookingStore()
    const numbering = documentSettingsStore.settings.numbering.invoice
    const seq = nextFreeSequence(
      'TAX_INVOICE',
      numbering.prefix,
      bookingStore.documents.map((d) => d.number)
    )
    const { customer, reference, itemRows, amount, discountTotal, vatRate, vatAmount } = resolveConvertInputs(doc, overrides)
    const issueDate = new Date()
    const creditDays = overrides?.creditDays ?? doc.creditDays ?? 30
    const dueDate = new Date(issueDate)
    dueDate.setDate(dueDate.getDate() + creditDays)
    const salesCalcMode = documentSettingsStore.settings.calcMode.sales
    const whtRate = salesCalcMode.wht === 'included' ? 0 : documentSettingsStore.settings.whtRate
    const whtAmount = Math.round(amount * whtRate) / 100
    const invoice: SalesDocument = {
      id: genId('sdoc'),
      type: 'TAX_INVOICE',
      number: generateDocNumber(numbering.prefix, seq, numbering.padding, issueDate),
      customer,
      status: 'DRAFT',
      date: issueDate,
      amount,
      discountTotal,
      bookingIds: [],
      parentDocumentId: doc.id,
      creditDays,
      dueDate,
      reference,
      vatRate,
      vatAmount,
      whtRate,
      whtAmount,
      createdAt: issueDate,
    }
    Object.assign(invoice, resolveContactSnapshot(customer, doc.contactId))
    documents.value.unshift(invoice)
    addItemsToDocument(invoice.id, itemRows)
    doc.status = 'CONVERTED'
    doc.convertedToDocumentIds = [...(doc.convertedToDocumentIds || []), invoice.id]
    bookingStore.addLog('สร้างเอกสาร ' + invoice.number, { docId: invoice.id })
    return invoice
  }

  /** แปลงใบเสนอราคาเป็นขายเงินสด (ใบกำกับภาษี/ใบเสร็จรับเงิน) — ชำระแล้วทันทีตอนสร้าง เหมือน createCashSale ทั่วไป */
  function convertQuotationToCashSale(id: string, overrides?: QuotationConvertOverrides): SalesDocument | null {
    const doc = documents.value.find((d) => d.id === id && d.type === 'QUOTATION')
    if (!doc || (doc.status !== 'APPROVED' && doc.status !== 'WAITING_APPROVAL')) return null
    const documentSettingsStore = useDocumentSettingsStore()
    const numbering = documentSettingsStore.settings.numbering.cashSale
    const seq = nextFreeSequence('CASH_SALE', numbering.prefix)
    const { customer, reference, itemRows, amount, discountTotal, vatRate, vatAmount } = resolveConvertInputs(doc, overrides)
    const now = new Date()
    const cashSale: SalesDocument = {
      id: genId('sdoc'),
      type: 'CASH_SALE',
      number: generateDocNumber(numbering.prefix, seq, numbering.padding, now),
      customer,
      status: 'PAID',
      date: now,
      amount,
      discountTotal,
      vatRate,
      vatAmount,
      bookingIds: [],
      parentDocumentId: doc.id,
      reference,
      paidDate: now,
      createdAt: now,
    }
    documents.value.unshift(cashSale)
    addItemsToDocument(cashSale.id, itemRows)
    doc.status = 'CONVERTED'
    doc.convertedToDocumentIds = [...(doc.convertedToDocumentIds || []), cashSale.id]
    useBookingStore().addLog('สร้างเอกสาร ' + cashSale.number, { docId: cashSale.id })
    return cashSale
  }

  /**
   * แปลงใบเสนอราคาเป็นใบวางบิล (BILLING) — ต่างจาก Billing เดิมใน BillingView.vue ที่ผูกกับ booking eligibility
   * ของงานขนส่งจริง เพราะใบเสนอราคาไม่มีงานขนส่งอ้างอิง จึงสร้างเป็นเอกสาร items แบนเหมือน TAX_INVOICE/CASH_SALE
   * ใช้เลขที่ prefix เดียวกับรายการวางบิลเดิม (VB) แต่กันเลขชนด้วยการนับรวม bookingStore.batches เหมือนที่ทำกับ INV
   */
  function convertQuotationToBilling(id: string, overrides?: QuotationConvertOverrides): SalesDocument | null {
    const doc = documents.value.find((d) => d.id === id && d.type === 'QUOTATION')
    if (!doc || (doc.status !== 'APPROVED' && doc.status !== 'WAITING_APPROVAL')) return null
    const documentSettingsStore = useDocumentSettingsStore()
    const bookingStore = useBookingStore()
    const numbering = documentSettingsStore.settings.numbering.billingList
    const seq = nextFreeSequence('BILLING', numbering.prefix)
    const { customer, reference, itemRows, amount, discountTotal, vatRate, vatAmount } = resolveConvertInputs(doc, overrides)
    const now = new Date()
    const billing: SalesDocument = {
      id: genId('sdoc'),
      type: 'BILLING',
      number: generateDocNumber(numbering.prefix, seq, numbering.padding, now),
      customer,
      status: 'BILLING_PENDING',
      date: now,
      amount,
      discountTotal,
      vatRate,
      vatAmount,
      bookingIds: [],
      parentDocumentId: doc.id,
      label: `รายการวางบิล ${customer}`,
      dateFrom: now,
      dateTo: now,
      reference,
      createdAt: now,
    }
    Object.assign(billing, resolveContactSnapshot(customer, doc.contactId))
    documents.value.unshift(billing)
    addItemsToDocument(billing.id, itemRows)
    doc.status = 'CONVERTED'
    doc.convertedToDocumentIds = [...(doc.convertedToDocumentIds || []), billing.id]
    bookingStore.addLog('สร้างเอกสาร ' + billing.number, { docId: billing.id })
    return billing
  }

  /** แปลงใบเสนอราคาเป็นใบสั่งซื้อ — ไม่มี workflow ย่อย ออกแล้วถือว่าเสร็จสิ้นทันที (เหมือน RECEIPT) */
  function convertQuotationToPurchaseOrder(id: string, overrides?: QuotationConvertOverrides): SalesDocument | null {
    const doc = documents.value.find((d) => d.id === id && d.type === 'QUOTATION')
    if (!doc || (doc.status !== 'APPROVED' && doc.status !== 'WAITING_APPROVAL')) return null
    const documentSettingsStore = useDocumentSettingsStore()
    const numbering = documentSettingsStore.settings.numbering.purchaseOrder
    const seq = nextFreeSequence('PURCHASE_ORDER', numbering.prefix)
    const { customer, reference, itemRows, amount, discountTotal, vatRate, vatAmount } = resolveConvertInputs(doc, overrides)
    const now = new Date()
    const po: SalesDocument = {
      id: genId('sdoc'),
      type: 'PURCHASE_ORDER',
      number: generateDocNumber(numbering.prefix, seq, numbering.padding, now),
      customer,
      status: 'ISSUED',
      date: now,
      amount,
      discountTotal,
      vatRate,
      vatAmount,
      bookingIds: [],
      parentDocumentId: doc.id,
      reference,
      createdAt: now,
    }
    documents.value.unshift(po)
    addItemsToDocument(po.id, itemRows)
    doc.status = 'CONVERTED'
    doc.convertedToDocumentIds = [...(doc.convertedToDocumentIds || []), po.id]
    useBookingStore().addLog('สร้างเอกสาร ' + po.number, { docId: po.id })
    return po
  }

  /**
   * สร้างระเบียนใบสั่งสินค้า (SALES_ORDER) พร้อมกับ Booking ที่เพิ่งบันทึกในหน้า BookingCreateView.vue — ไม่มี
   * ขั้นอนุมัติแยกต่างหากอีกต่อไป เพราะ "สร้างใบสั่งสินค้า" กับ "สร้างงานขนส่งใหม่" ถูกรวมเป็นการกระทำเดียวกัน
   * (การบันทึกงานคือการยืนยันแล้ว) สถานะจริงของงาน (ยังไม่จัดรถ/กำลังวิ่ง/ส่งเสร็จ) ให้ดูจาก Booking ที่ผูกอยู่ใน
   * bookingIds แทน — status ของ SalesDocument นี้คงที่เป็น CONVERTED เสมอ ใช้แค่เพื่อให้มีรายการโชว์/พิมพ์ได้
   */
  function createSalesOrderForBooking(data: {
    bookingId: string
    customer: string
    amount: number
    reference?: string
    quotationId?: string
    items: Array<Omit<SalesDocumentItem, 'id' | 'documentId' | 'sortOrder'>>
    /** ผู้ติดต่อของลูกค้าที่ผู้ใช้เลือกในฟอร์มสร้างงาน (BookingCreateView.vue) — ไม่ส่งมาจะ fallback ไปใช้ Primary Contact */
    contactId?: string
  }): SalesDocument {
    const documentSettingsStore = useDocumentSettingsStore()
    const numbering = documentSettingsStore.settings.numbering.salesOrder
    const seq = nextFreeSequence('SALES_ORDER', numbering.prefix)
    const now = new Date()
    /** คำนวณ VAT ระดับเอกสารจาก item.amount/item.vatRate ของแต่ละรายการ (item.amount คำนวณหักส่วนลดไว้แล้ว) —
     *  เดิม createSalesOrderForBooking ไม่เคยเซ็ต vatAmount/vatRate ระดับเอกสารเลย ทำให้พิมพ์ใบสั่งสินค้าแล้ว
     *  ยอดรวมทั้งสิ้นไม่รวม VAT (ต่างจากใบวางบิลที่คำนวณให้ถูกต้องอยู่แล้ว ดู createBillingFromBookings) */
    const vatAmount = Math.round(data.items.reduce((sum, item) => sum + (item.amount * (item.vatRate || 0)) / 100, 0) * 100) / 100
    const vatRates = new Set(data.items.map((item) => item.vatRate || 0))
    const vatRate = vatRates.size === 1 ? data.items[0]?.vatRate : undefined
    const salesOrder: SalesDocument = {
      id: genId('sdoc'),
      type: 'SALES_ORDER',
      number: generateDocNumber(numbering.prefix, seq, numbering.padding, now),
      customer: data.customer,
      status: 'CONVERTED',
      date: now,
      amount: data.amount,
      vatRate,
      vatAmount,
      bookingIds: [data.bookingId],
      parentDocumentId: data.quotationId,
      reference: data.reference,
      createdAt: now,
    }
    Object.assign(salesOrder, resolveContactSnapshot(data.customer, data.contactId))
    documents.value.unshift(salesOrder)
    addItemsToDocument(salesOrder.id, data.items)
    useBookingStore().addLog('สร้างเอกสาร ' + salesOrder.number, { docId: salesOrder.id, bookingId: data.bookingId })
    if (data.quotationId) {
      const quotation = documents.value.find((d) => d.id === data.quotationId && d.type === 'QUOTATION')
      if (quotation) {
        quotation.status = 'CONVERTED'
        quotation.convertedToDocumentIds = [...(quotation.convertedToDocumentIds || []), salesOrder.id]
      }
    }
    return salesOrder
  }

  /**
   * ซ่อมย้อนหลัง: สร้างใบสั่งสินค้าให้กับงานขนส่งที่ยังไม่มีใบสั่งสินค้าผูกอยู่เลย (เช่น งานที่ถูกสร้างไว้ก่อนหน้านี้
   * ผ่านช่องทางที่ยังไม่ได้สร้างใบสั่งสินค้าคู่กันอัตโนมัติ) ใช้ createSalesOrderForBooking ตัวเดียวกับตอนสร้างงานใหม่
   * เพื่อให้เอกสารที่ได้มีโครงสร้าง/พฤติกรรมเหมือนกันทุกอย่าง ทำงานซ้ำได้อย่างปลอดภัย (idempotent) เพราะเช็คก่อนว่า
   * งานนั้นมีใบสั่งสินค้าอยู่แล้วหรือยัง คืนค่าจำนวนใบสั่งสินค้าที่สร้างเพิ่ม
   */
  function backfillMissingSalesOrders(): number {
    const bookingStore = useBookingStore()
    let created = 0
    bookingStore.bookings.forEach((booking) => {
      // เช็ค booking.sourceDocumentId ก่อนเสมอ (เชื่อถือได้แม้ documents.value ยังโหลดจาก Firestore ไม่ครบ เพราะมันมากับ
      // ตัว booking เอง) ก่อนจะ fallback ไปสแกน documents.value — เดิมเช็คแค่สแกน documents.value อย่างเดียว ถ้า watcher
      // ด้านล่างทำงานตอน documents ยังโหลดไม่เสร็จ (bookings โหลดเสร็จก่อน) จะเข้าใจผิดว่างานยังไม่มีใบสั่งสินค้า แล้ว
      // สร้างซ้ำให้ทุกครั้งที่หน้าเว็บโหลดใหม่ ทั้งที่จริงมีอยู่แล้วใน Firestore แค่ยังไม่ถูก sync เข้า documents.value
      if (booking.sourceDocumentId) return
      const hasSalesOrder = documents.value.some((d) => d.type === 'SALES_ORDER' && d.bookingIds.includes(booking.id))
      if (hasSalesOrder) return
      const amount = booking.agreedPrice || booking.tripFee || 0
      const salesOrder = createSalesOrderForBooking({
        bookingId: booking.id,
        customer: booking.customer,
        amount,
        reference: booking.po,
        items: [
          {
            description: salesOrderLineDescription(booking.items),
            qty: 1,
            unit: 'เที่ยว',
            unitPrice: amount,
            amount,
            discountMode: booking.discountMode,
            discountPercent: booking.discountPercent,
            discountAmount: booking.discountAmount,
            vatRate: booking.vatRate,
          },
        ],
      })
      booking.sourceDocumentId = salesOrder.id
      created++
    })
    return created
  }

  /**
   * ซ่อมข้อความรายการ (description) + ฟิลด์รายเที่ยว (shipDate/plate/referenceDoc/deliveryNo) ของใบสั่งสินค้า/ใบวางบิล/
   * ใบแจ้งหนี้ที่สร้างจากงานขนส่งไว้ก่อนรอบปรับฟอร์แมตล่าสุด (มีทั้งฟอร์แมตเก่าสุด "docNo · ปลายทาง - วันที่" และ
   * ฟอร์แมตกลาง "ค่าขนส่ง ปลายทาง ( สินค้า )" ที่มีวันที่/คำนำหน้าปนอยู่ในข้อความ ไม่ตรงกับ Requirement ปัจจุบันที่ต้องการ
   * แค่ "ปลายทาง — สินค้า" ไม่มีวันที่) — คำนวณข้อความใหม่จาก Booking ต้นทางจริงเสมอ (ผ่าน bookingIds ที่เอกสารเก็บไว้
   * อยู่แล้ว) ไม่เดา ไม่สร้างข้อมูลใหม่ ใช้ tripDescription/salesOrderLineDescription ตัวเดียวกับที่สร้างเอกสารใหม่ทุกวันนี้
   *
   * ข้าม (ไม่แตะ) เอกสารที่จำนวนรายการไม่ตรงกับจำนวน Booking ที่ผูกไว้ — กรณีนี้คือใบวางบิล/ใบแจ้งหนี้รวมฟอร์แมตเก่าที่สุด
   * ที่กระชับเหลือ 1 บรรทัดสรุปสำหรับหลาย Booking (เช่น "รายการขนส่งสินค้าห้วงระหว่างวันที่...") การแยกกลับเป็นหลายบรรทัด
   * ต้องเปลี่ยนโครงสร้างเอกสาร (จำนวนแถว) ซึ่งเป็นคนละเรื่องกับการซ่อมข้อความ จึงข้ามไปอย่างปลอดภัยแทนการเดาโครงสร้างใหม่
   *
   * Idempotent: รันซ้ำได้เสมอ ไม่มีผลข้างเคียง — ข้อความ/ฟิลด์ที่ตรงกับของใหม่อยู่แล้วจะไม่ถูกนับว่า "แก้"
   */
  function backfillBookingItemDescriptions(): {
    notReady?: boolean
    checked: number
    updated: number
    skipped: { documentNumber: string; reason: string }[]
  } {
    const bookingStore = useBookingStore()
    const candidates = documents.value.filter(
      (d) => (d.type === 'SALES_ORDER' || d.type === 'BILLING' || d.type === 'TAX_INVOICE') && d.bookingIds.length > 0
    )
    const report = { checked: 0, updated: 0, skipped: [] as { documentNumber: string; reason: string }[] }
    /** bookingStore โหลดจาก Firestore แบบ async แยกอิสระจาก salesDocumentsStore — ถ้าเพิ่งเข้าหน้ามาสดๆ (hard reload)
     *  แล้วเรียกฟังก์ชันนี้ทันที bookings อาจยังว่างเปล่าอยู่ ทำให้ทุกใบดูเหมือน "หา Booking ต้นทางไม่ครบ" ทั้งที่จริงๆ
     *  มี booking อยู่ครบ (เหมือน backfillBillingVatFromBookings ด้านล่าง) — กันเข้าใจผิด ไม่ตรวจ/ไม่แก้อะไรเลยถ้ายังไม่พร้อม */
    if (candidates.length > 0 && bookingStore.bookings.length === 0) {
      return { ...report, notReady: true }
    }

    candidates.forEach((doc) => {
      const docItems = itemsForDocument(doc.id)
      if (docItems.length !== doc.bookingIds.length) {
        report.skipped.push({ documentNumber: doc.number, reason: 'จำนวนรายการไม่ตรงกับจำนวนงานขนส่ง (ฟอร์แมตสรุปเดียวเก่า) ข้ามเพื่อความปลอดภัย' })
        return
      }
      const targetBookings = doc.bookingIds.map((id) => bookingStore.bookings.find((b) => b.id === id))
      if (targetBookings.some((b) => !b)) {
        report.skipped.push({ documentNumber: doc.number, reason: 'หา Booking ต้นทางไม่ครบ (บางงานถูกลบไปแล้ว)' })
        return
      }
      report.checked++
      let changed = false
      docItems.forEach((item, idx) => {
        const booking = targetBookings[idx] as Booking
        if (doc.type === 'SALES_ORDER') {
          const newDesc = salesOrderLineDescription(booking.items)
          if (item.description !== newDesc) {
            item.description = newDesc
            changed = true
          }
        } else {
          const newDesc = tripDescription(booking)
          if (item.description !== newDesc) {
            item.description = newDesc
            changed = true
          }
          if (item.shipDate === undefined && booking.shipDate) {
            item.shipDate = booking.shipDate
            changed = true
          }
          if (item.plate === undefined && booking.plate) {
            item.plate = booking.plate
            changed = true
          }
          if (item.referenceDoc === undefined) {
            item.referenceDoc = bookingReferenceDoc(booking)
            changed = true
          }
          if (item.deliveryNo === undefined) {
            item.deliveryNo = booking.docNo
            changed = true
          }
        }
      })
      if (changed) report.updated++
    })

    if (report.updated) bookingStore.addLog(`ซ่อมข้อความรายการเอกสารเก่า ${report.updated} ใบ (ตามฟอร์แมตล่าสุด)`)
    return report
  }

  /**
   * ซ่อมยอด VAT ของใบสั่งสินค้าเดิมที่สร้างไว้ก่อนหน้า createSalesOrderForBooking จะเริ่มคำนวณ vatAmount/vatRate
   * ระดับเอกสาร (ดูคอมเมนต์ที่ createSalesOrderForBooking) — ยืนยันจากข้อมูลจริงใน Firestore: ใบสั่งสินค้าที่สร้าง
   * ก่อนแก้จุดนั้นจะไม่มี field vatAmount เลย ทำให้พิมพ์เอกสารแล้วยอดรวมไม่รวม VAT
   *
   * ใช้ engine เดิม (computeRowVat จาก documentTotals.ts ตัวเดียวกับที่ createBillingFromBookings ใช้) คำนวณจาก
   * "รายการที่บันทึกไว้แล้วจริง" ของเอกสารนั้น (itemsForDocument) — ไม่เดา ไม่สร้างสูตรคำนวณ VAT ใหม่แยกเฉพาะ
   * Migration แตะแค่ vatAmount/vatRate เท่านั้น ไม่แตะ amount/discountTotal ที่ถูกต้องอยู่แล้ว ไม่แตะ Booking เลย
   *
   * เงื่อนไข "ต้องซ่อม": vatAmount ยังไม่มีค่า (undefined) เท่านั้น — ถ้ามีค่าอยู่แล้ว (แม้เป็น 0 จริงๆ เพราะงานนั้น
   * ไม่มี VAT) ถือว่าเคยคำนวณแล้ว ไม่แตะซ้ำ — Idempotent เต็มรูปแบบ: รันซ้ำแล้วไม่มีใบไหนเข้าเงื่อนไขอีกเพราะ
   * vatAmount ถูกเติมไปแล้วตั้งแต่รอบแรก
   */
  function repairSalesOrderVat(): { checked: number; repaired: { id: string; number: string; vatAmount: number }[] } {
    const salesOrders = documents.value.filter((d) => d.type === 'SALES_ORDER')
    const repaired: { id: string; number: string; vatAmount: number }[] = []
    salesOrders.forEach((doc) => {
      if (doc.vatAmount !== undefined) return
      const docItems = itemsForDocument(doc.id)
      if (docItems.length === 0) return
      const vatAmount = Math.round(docItems.reduce((sum, item) => sum + computeRowVat(item), 0) * 100) / 100
      const vatRates = new Set(docItems.map((item) => item.vatRate || 0))
      const vatRate = vatRates.size === 1 ? docItems[0].vatRate : undefined
      doc.vatAmount = vatAmount
      doc.vatRate = vatRate
      repaired.push({ id: doc.id, number: doc.number, vatAmount })
    })
    if (repaired.length) useBookingStore().addLog(`ซ่อมยอด VAT ของใบสั่งสินค้าเดิม ${repaired.length} ใบ`)
    return { checked: salesOrders.length, repaired }
  }

  /**
   * ซ่อม TAX_INVOICE.parentDocumentId ที่ขาด/ชี้ไปเอกสารที่ไม่มีอยู่จริง — เกิดได้ถ้าข้อมูลถูกย้าย/แก้ไขนอกระบบ
   * จนความสัมพันธ์ตรงขาดไป ทั้งที่ตัวเอกสารยังมี field `reference` เก็บเลขที่ใบวางบิลต้นทางไว้เป็นข้อความอยู่แล้ว
   * (ดู createInvoiceFromBilling ด้านบนที่ set reference มาจาก billing.number ตรงๆ) — ใช้ reference นั้นจับคู่กลับ
   * ไปยัง BILLING.number แบบตรงตัวเป๊ะเท่านั้น ถ้าจับคู่ได้แบบเดียวไม่กำกวมเท่านั้นถึงจะเติม parentDocumentId ให้ พร้อม
   * เติม BILLING.convertedToDocumentIds ย้อนกลับให้ครบทั้งสองทาง — ถ้าจับคู่ไม่ได้/กำกวม (reference ตรงกับหลายใบ)
   * ปล่อยเป็น undefined ไว้เหมือนเดิม ห้ามเดา รายงานเป็น unmatched ให้ผู้ใช้ตรวจเอง
   */
  function repairTaxInvoiceReferences(): {
    checked: number
    repaired: { id: string; number: string; matchedBilling: string }[]
    unmatched: { id: string; number: string; reference?: string }[]
  } {
    const invoices = documents.value.filter((d) => d.type === 'TAX_INVOICE')
    const repaired: { id: string; number: string; matchedBilling: string }[] = []
    const unmatched: { id: string; number: string; reference?: string }[] = []
    invoices.forEach((inv) => {
      const parentExists = inv.parentDocumentId && documents.value.some((d) => d.id === inv.parentDocumentId && d.type === 'BILLING')
      if (parentExists) return
      if (!inv.reference) {
        unmatched.push({ id: inv.id, number: inv.number, reference: inv.reference })
        return
      }
      const candidates = documents.value.filter((d) => d.type === 'BILLING' && d.number === inv.reference)
      if (candidates.length !== 1) {
        unmatched.push({ id: inv.id, number: inv.number, reference: inv.reference })
        return
      }
      const billing = candidates[0]
      inv.parentDocumentId = billing.id
      billing.convertedToDocumentIds = [...new Set([...(billing.convertedToDocumentIds || []), inv.id])]
      repaired.push({ id: inv.id, number: inv.number, matchedBilling: billing.number })
    })
    if (repaired.length) useBookingStore().addLog(`ซ่อม reference ของใบแจ้งหนี้/ใบกำกับภาษีเดิม ${repaired.length} ใบ`)
    return { checked: invoices.length, repaired, unmatched }
  }

  /**
   * ซ่อม RECEIPT.sourceDocumentIds ที่ขาด/ชี้ไปเอกสารที่ไม่มีอยู่จริง — pattern เดียวกับ repairTaxInvoiceReferences
   * ทุกประการ แต่ต้นทางของ Receipt เป็นได้ทั้ง TAX_INVOICE หรือ BILLING (ข้ามขั้นใบแจ้งหนี้ไปเลยก็ได้ ดู
   * createReceiptFromSourceDocs) จึงต้องลองจับคู่ reference กับทั้งสองประเภท — จับคู่ได้แบบเดียวไม่กำกวมเท่านั้นถึง
   * จะเติมให้ ห้ามเดา ไม่แตะ bookingIds/amount/vatAmount ที่มีอยู่แล้วของ Receipt เอง
   */
  function repairReceiptReferences(): {
    checked: number
    repaired: { id: string; number: string; matchedSource: string }[]
    unmatched: { id: string; number: string; reference?: string }[]
  } {
    const receipts = documents.value.filter((d) => d.type === 'RECEIPT')
    const repaired: { id: string; number: string; matchedSource: string }[] = []
    const unmatched: { id: string; number: string; reference?: string }[] = []
    receipts.forEach((rec) => {
      const hasValidSource = (rec.sourceDocumentIds || []).some((id) => documents.value.some((d) => d.id === id))
      if (hasValidSource) return
      if (!rec.reference) {
        unmatched.push({ id: rec.id, number: rec.number, reference: rec.reference })
        return
      }
      const candidates = documents.value.filter((d) => (d.type === 'TAX_INVOICE' || d.type === 'BILLING') && d.number === rec.reference)
      if (candidates.length !== 1) {
        unmatched.push({ id: rec.id, number: rec.number, reference: rec.reference })
        return
      }
      const source = candidates[0]
      rec.sourceDocumentIds = [source.id]
      if (rec.bookingIds.length === 0 && source.bookingIds.length) rec.bookingIds = source.bookingIds
      repaired.push({ id: rec.id, number: rec.number, matchedSource: source.number })
    })
    if (repaired.length) useBookingStore().addLog(`ซ่อม reference ของใบเสร็จรับเงินเดิม ${repaired.length} ใบ`)
    return { checked: receipts.length, repaired, unmatched }
  }

  /**
   * ซ่อม Booking.billingStatus ที่ค้างมาจากระบบวางบิลเดิม (batches/documents เดิมที่เคยเก็บใน localStorage
   * ก่อนย้ายมาใช้ SalesDocument ผ่าน Firestore) — งานที่เคยถูกดึงเข้ารอบบิลเดิมจะมี billingStatus ค้างเป็น
   * IN_BATCH/HOLD/INVOICED/PAID ตลอดไปเพราะไม่มีจุดไหนในระบบปัจจุบันเคลียร์ค่านี้ให้ (removeFromBatch ใน
   * booking.ts เป็นจุดเดียวที่เคลียร์ได้ แต่เข้าถึงได้ทางอ้อมผ่านการ Reset สถานะงานย้อนไปถึง ASSIGNED เท่านั้น
   * ซึ่งไม่ควรเป็นทางเดียวที่ใช้แก้ปัญหานี้ — ดู createBillingFromBookings ด้านล่างที่เช็ค billingStatus ===
   * UNBILLED เป็นเงื่อนไขจำเป็นก่อนสร้างใบวางบิลได้)
   *
   * เงื่อนไข "ถือว่าค้าง ต้องซ่อม": status === DELIVERED, billingStatus มีค่าและไม่ใช่ UNBILLED, และไม่มี
   * SalesDocument ประเภท BILLING/TAX_INVOICE/RECEIPT ของระบบปัจจุบันที่ bookingIds อ้างถึงงานนี้อยู่จริงเลย
   * (ถ้ามีอยู่จริงแปลว่ากำลังอยู่ระหว่างดำเนินการในระบบปัจจุบันจริงๆ ไม่ใช่ค่าที่ค้างมาจากระบบเดิม ห้ามไปแตะ —
   * ป้องกัน Case C ที่มี Billing Note อยู่แล้วไม่ให้ syncBillingReadiness ไปยุ่งด้วย)
   *
   * ทำแค่ 2 อย่างต่องานที่เข้าเงื่อนไข: billingStatus = 'UNBILLED', batchId = undefined — เหมือนที่
   * removeFromBatch ทำเป๊ะ ไม่สร้าง/ลบเอกสารใดๆ ไม่แตะ status ของงานเลย Idempotent เต็มรูปแบบ: รันซ้ำแล้วไม่มี
   * งานไหนเข้าเงื่อนไข "ค้าง" อีก เพราะ billingStatus ถูกซ่อมเป็น UNBILLED ไปแล้วตั้งแต่รอบแรก
   */
  function syncBillingReadiness(): { checked: number; repaired: { bookingId: string; docNo: string; previousBillingStatus: BillingStatus }[] } {
    const bookingStore = useBookingStore()
    const deliveredBookings = bookingStore.bookings.filter((b) => b.status === 'DELIVERED')
    const repaired: { bookingId: string; docNo: string; previousBillingStatus: BillingStatus }[] = []
    deliveredBookings.forEach((b) => {
      if (!b.billingStatus || b.billingStatus === 'UNBILLED') return
      const hasCurrentDocument = documents.value.some(
        (d) => (d.type === 'BILLING' || d.type === 'TAX_INVOICE' || d.type === 'RECEIPT') && d.bookingIds.includes(b.id)
      )
      if (hasCurrentDocument) return
      repaired.push({ bookingId: b.id, docNo: b.docNo, previousBillingStatus: b.billingStatus })
      b.billingStatus = 'UNBILLED'
      b.batchId = undefined
    })
    if (repaired.length) bookingStore.addLog(`ซิงก์สถานะวางบิลที่ค้างจากระบบเดิม ${repaired.length} งาน`)
    return { checked: deliveredBookings.length, repaired }
  }

  /**
   * Migration ครั้งเดียว: ย้อนกลับไปตั้ง Booking.billingNoteDocId/taxInvoiceDocId/receiptDocId จากเอกสาร BILLING/TAX_INVOICE/
   * RECEIPT ที่มีอยู่แล้วในระบบ (bookingIds ของแต่ละเอกสารเป็น source of truth) — จำเป็นเพราะก่อนหน้านี้ระบบใช้ Booking.billingStatus
   * (enum เดียว) เป็นตัวกันสร้างเอกสารซ้ำร่วมกันทั้ง 3 ประเภท พอแยกเป็น field อิสระ 3 ตัว เอกสารเก่าที่สร้างไว้ก่อนหน้านี้จะไม่มีค่า
   * ในฟิลด์ใหม่เลย ทำให้งานที่ถูกวางบิล/ออกใบแจ้งหนี้/รับเงินไปแล้วดูเหมือน "ยังไม่เคยทำ" และถูกดึงไปสร้างเอกสารประเภทเดิมซ้ำได้
   * Idempotent: เอกสารที่ยกเลิกแล้วไม่นับ (ถูกลบออกจาก documents.value ไปแล้วโดยธรรมชาติ) ไม่เขียนทับ field ที่มีค่าอยู่แล้ว
   */
  function backfillDocumentClaimFields(): { checked: number; repaired: { bookingId: string; docNo: string; field: 'billingNoteDocId' | 'taxInvoiceDocId' | 'receiptDocId'; docNumber: string }[] } {
    const bookingStore = useBookingStore()
    const repaired: { bookingId: string; docNo: string; field: 'billingNoteDocId' | 'taxInvoiceDocId' | 'receiptDocId'; docNumber: string }[] = []
    const fieldByType: Record<'BILLING' | 'TAX_INVOICE' | 'RECEIPT', 'billingNoteDocId' | 'taxInvoiceDocId' | 'receiptDocId'> = {
      BILLING: 'billingNoteDocId',
      TAX_INVOICE: 'taxInvoiceDocId',
      RECEIPT: 'receiptDocId',
    }
    documents.value
      .filter((d): d is SalesDocument & { type: 'BILLING' | 'TAX_INVOICE' | 'RECEIPT' } => d.type === 'BILLING' || d.type === 'TAX_INVOICE' || d.type === 'RECEIPT')
      .forEach((d) => {
        const field = fieldByType[d.type]
        d.bookingIds.forEach((bid) => {
          const b = bookingStore.bookings.find((bk) => bk.id === bid)
          if (!b || b[field]) return
          b[field] = d.id
          repaired.push({ bookingId: b.id, docNo: b.docNo, field, docNumber: d.number })
        })
      })
    if (repaired.length) bookingStore.addLog(`ซิงก์ความสัมพันธ์เอกสาร-งานขนส่ง (billingNoteDocId/taxInvoiceDocId/receiptDocId) ${repaired.length} รายการ`)
    return { checked: documents.value.filter((d) => d.type === 'BILLING' || d.type === 'TAX_INVOICE' || d.type === 'RECEIPT').length, repaired }
  }

  /**
   * ซ่อมย้อนหลัง: งานที่นำเข้าจาก Excel Import เคยถูก set booking.tripFee/agreedPrice เป็น 0 ตายตัวเสมอ
   * (บั๊กที่แก้แล้วใน BookingView.vue confirmImport — ราคาปูนจาก Excel เดิมถูกส่งไปคำนวณแค่ยอดใบสั่งสินค้าเท่านั้น
   * ไม่เคยย้อนกลับมาที่ tripFee) ทำให้ยอดวางบิล/รายได้คนขับ-รถร่วมของงานเหล่านั้นเป็น 0 ทั้งที่ใบสั่งสินค้ามียอดถูกต้อง
   * ฟังก์ชันนี้ซ่อมงานที่ import ไปแล้วก่อนหน้านี้ โดยเทียบเฉพาะงานที่ tripFee ยังเป็น 0 แต่ใบสั่งสินค้า (SALES_ORDER)
   * ที่ผูกอยู่มียอด (amount) มากกว่า 0 — ไม่แตะงานที่ tripFee เป็น 0 เพราะยังไม่เคยกรอกราคาจริง (งานพวกนั้นใบสั่งสินค้า
   * จะมียอด 0 เท่ากันเสมอ ไม่เข้าเงื่อนไขนี้) ทำงานซ้ำได้อย่างปลอดภัย (idempotent)
   */
  function backfillImportedTripFee(): { checked: number; repaired: { bookingId: string; docNo: string; from: number; to: number }[] } {
    const bookingStore = useBookingStore()
    const repaired: { bookingId: string; docNo: string; from: number; to: number }[] = []
    let checked = 0
    bookingStore.bookings.forEach((b) => {
      if (!b.sourceDocumentId) return
      const salesOrder = documents.value.find((d) => d.id === b.sourceDocumentId && d.type === 'SALES_ORDER')
      if (!salesOrder) return
      checked++
      if ((b.tripFee || 0) === 0 && salesOrder.amount > 0) {
        const from = b.tripFee || 0
        b.tripFee = salesOrder.amount
        repaired.push({ bookingId: b.id, docNo: b.docNo, from, to: salesOrder.amount })
      }
    })
    if (repaired.length) bookingStore.addLog(`ซ่อมค่าเที่ยวงานที่ import จาก Excel (tripFee ว่างแต่ใบสั่งงานขนส่งมียอด) ${repaired.length} รายการ`)
    return { checked, repaired }
  }

  /** ลบระเบียนใบสั่งสินค้าออกจากรายการ (ไม่กระทบ Booking ที่ผูกอยู่ — งานขนส่งยังอยู่ตามปกติ) */
  function deleteSalesOrder(id: string) {
    const doc = documents.value.find((d) => d.id === id && d.type === 'SALES_ORDER')
    if (!doc) return false
    documents.value = documents.value.filter((d) => d.id !== id)
    items.value = items.value.filter((i) => i.documentId !== id)
    return true
  }

  /** สร้างใบวางบิลแบบกรอกเอง (ไม่ผูกกับ Booking) — ใช้หน้าฟอร์มแบบเดียวกับ QuotationFormView.vue (ดู BillingFormView.vue) */
  /** งานขนส่งที่ดึงเข้ามาแสดงในหน้า Manual โดยตรง (ไม่ผ่านใบเสนอราคา/ใบวางบิลต้นทาง) — เกิดจากปุ่ม "ดึงข้อมูลจากงานขนส่ง"
   *  ในหน้า Manual เอง (BillingFormView.vue) ไม่ใช่ sourceQuotationId/sourceBillingId เดิม เช็คเงื่อนไขเดียวกับ
   *  createBillingFromBookings ทุกประการ (ลูกค้าเดียวกัน, Feed เดียวกัน, ยังไม่ถูก claim, สถานะงานตาม billingRuleStore,
   *  ต้อง "ยืนยันการจบงาน" แล้ว — ดู isBookingConfirmedForBilling) ก่อน claim จริง — คืน true ถ้าผ่านเงื่อนไข (หรือไม่มี
   *  งานขนส่งให้ claim เลย) คืน false ถ้าเงื่อนไขไม่ผ่าน (ผู้เรียกต้องคืน null ทันที) */
  function isDirectBookingClaimEligibleForBilling(data: ManualDocumentFormData): boolean {
    if (!data.bookingIds?.length || data.sourceBillingId || data.sourceQuotationId) return true
    const bookingStore = useBookingStore()
    const billingRuleStore = useBillingRuleStore()
    const targetBookings = data.bookingIds.map((bid) => bookingStore.bookings.find((b) => b.id === bid))
    if (targetBookings.some((b) => !b)) return false
    const bookings = targetBookings as Booking[]
    const sameCustomer = bookings.every((b) => b.customer === data.customer)
    const sameCategory = bookings.every((b) => b.category === bookings[0].category)
    const allEligible = bookings.every((b) => billingRuleStore.isStatusBillable(b.status) && !b.billingNoteDocId)
    const allPodApproved = bookings.every((b) => isBookingConfirmedForBilling(b))
    return sameCustomer && sameCategory && allEligible && allPodApproved
  }

  function claimDirectBookingsForBilling(billing: SalesDocument, data: ManualDocumentFormData) {
    if (!data.bookingIds?.length || data.sourceBillingId || data.sourceQuotationId) return
    const bookingStore = useBookingStore()
    billing.bookingIds = data.bookingIds
    data.bookingIds.forEach((bid) => {
      const b = bookingStore.bookings.find((bk) => bk.id === bid)
      if (b) b.billingNoteDocId = billing.id
    })
  }

  function createBillingManual(data: ManualDocumentFormData): SalesDocument | null {
    if (!isDirectBookingClaimEligibleForBilling(data)) return null
    const documentSettingsStore = useDocumentSettingsStore()
    const bookingStore = useBookingStore()
    const numbering = documentSettingsStore.settings.numbering.billingList
    const manualNumber = data.number?.trim()
    /** กติกาปัจจุบัน: Document Number ไม่ซ้ำกันเฉพาะ Active Documents เท่านั้น ไม่เกี่ยวกับประวัติการเคยใช้ */
    let reuseCheck: DocumentNumberReuseCheck | undefined
    if (manualNumber) {
      reuseCheck = checkDocumentNumberReuseEligibility(manualNumber)
      if (!reuseCheck.eligible) return null
    }
    const amount = data.items.reduce((sum, i) => sum + i.amount, 0)
    const now = new Date()
    const issueDate = data.date || now
    const seq = nextFreeSequence('BILLING', numbering.prefix, [], issueDate)
    const billing: SalesDocument = {
      id: genId('sdoc'),
      type: 'BILLING',
      number: manualNumber || generateDocNumber(numbering.prefix, seq, numbering.padding, issueDate),
      customer: data.customer,
      status: 'BILLING_PENDING',
      date: issueDate,
      amount,
      bookingIds: [],
      label: `รายการวางบิล ${data.customer}`,
      dateFrom: issueDate,
      dateTo: issueDate,
      reference: data.reference,
      createdAt: now,
      customerAddress: data.customerAddress,
      customerZipCode: data.customerZipCode,
      customerTaxId: data.customerTaxId,
      customerBranchName: data.customerBranchName,
      project: data.project,
      salesperson: data.salesperson,
      currencyCode: data.currencyCode,
      warehouse: data.warehouse,
      priceMode: data.priceMode,
      description: data.description,
      note: data.note,
      internalNote: data.internalNote,
      attachmentImage: data.attachmentImage,
      attachmentImages: data.attachmentImages?.length ? data.attachmentImages : undefined,
      useESignature: data.useESignature,
      discountTotal: data.discountTotal,
      vatAmount: data.vatAmount,
      whtAmount: data.whtAmount,
      paymentTermMode: data.paymentTermMode,
      creditDays: data.creditDays,
    }
    Object.assign(billing, resolveContactSnapshot(data.customer, data.contactId))
    documents.value.unshift(billing)
    addItemsToDocument(billing.id, data.items)
    linkManualDocToSource(billing, data)
    claimDirectBookingsForBilling(billing, data)
    bookingStore.addLog('สร้างเอกสาร ' + billing.number, { docId: billing.id })
    const auditLogStore = useAuditLogStore()
    auditLogStore
      .record({
        documentId: billing.id,
        documentNo: billing.number,
        documentType: 'BILLING',
        action: reuseCheck?.previousDocumentId ? 'REUSE_DOCUMENT_NUMBER' : 'CREATE',
        ...currentActor(),
        reason: reuseCheck?.previousDocumentId
          ? `นำเลขที่เอกสารเดิมกลับมาใช้ซ้ำ — เอกสารเดิม (Document ID: ${reuseCheck.previousDocumentId}) ไม่มี Active Document ถือเลขนี้อยู่แล้ว`
          : undefined,
        previousDocumentId: reuseCheck?.previousDocumentId,
      })
      .catch((err: any) => {
        error.value = err?.message || 'บันทึกประวัติเอกสาร (Audit Log) ไป Firestore ไม่สำเร็จ'
      })
    return billing
  }

  /**
   * งานที่เปลี่ยนไปตอนแก้ไขใบวางบิล — added = งานใหม่ที่ติ๊กเพิ่ม (data.bookingIds ที่ยังไม่อยู่ในใบ) เงื่อนไขเดียวกับตอนสร้าง
   * (ลูกค้าเดียวกัน, Feed เดียวกับงานเดิมในใบ, ยังไม่ถูก claim, สถานะวางบิลได้, ยืนยันจบงานแล้ว) ไม่ผ่านคืน null
   * removed = งานเดิมที่แถวของมันถูกลบออกจากตาราง จับจากเลขใบขนส่ง (deliveryNo) ของแถวเดิม — คืนงานให้วางบิลใบอื่นได้
   * งานเดิมที่ไม่มีแถวผูกเลขไว้ (เอกสารเก่า) ไม่ถูกปล่อย และงานที่ออกใบกำกับภาษีแล้วไม่ถูกปล่อย
   */
  function billingBookingChanges(doc: SalesDocument, data: ManualDocumentFormData): { added: Booking[]; removed: Booking[]; linked: Booking[] } | null {
    const bookingStore = useBookingStore()
    const billingRuleStore = useBillingRuleStore()
    const findBooking = (bid: string) => bookingStore.bookings.find((b) => b.id === bid)
    const linked = doc.bookingIds.map(findBooking).filter((b): b is Booking => !!b)
    const previousNos = new Set(itemsForDocument(doc.id).map((i) => i.deliveryNo).filter(Boolean))
    const remainingNos = new Set(data.items.map((i) => i.deliveryNo).filter(Boolean))
    const removed = linked.filter((b) => previousNos.has(b.docNo) && !remainingNos.has(b.docNo) && !b.taxInvoiceDocId && b.billingNoteDocId === doc.id)
    const addedIds = (data.bookingIds || []).filter((bid) => !doc.bookingIds.includes(bid))
    const added = addedIds.map(findBooking)
    if (added.some((b) => !b)) return null
    const addedBookings = added as Booking[]
    const category = linked.filter((b) => !removed.includes(b))[0]?.category ?? addedBookings[0]?.category
    const eligible = addedBookings.every(
      (b) => b.customer === data.customer && b.category === category && billingRuleStore.isStatusBillable(b.status) && !b.billingNoteDocId && isBookingConfirmedForBilling(b)
    )
    return eligible ? { added: addedBookings, removed, linked } : null
  }

  /** เพิ่มงานเข้าใบวางบิลเดิมแล้วบันทึกทับทันที (ปุ่ม "เพิ่มรายการวางบิล" ในหน้าเลือกงาน) — ไม่ผ่านหน้าฟอร์ม
   *  ใบต้อง BILLING_PENDING และยังไม่มีงานไหนออกใบกำกับภาษี งานใหม่ต้องลูกค้า/ประเภทงานเดียวกัน วางบิลได้ (billingBookingChanges)
   *  แถวใหม่ต่อท้ายแถวเดิม ภาษี/หัก ณ ที่จ่ายตามแถวเดิมถ้าทุกแถวเท่ากัน ยอดหักที่ไม่ได้แก้เองคำนวณใหม่ คืน null ถ้าเพิ่มไม่ได้ */
  function appendBookingsToBilling(id: string, bookingIds: string[]): SalesDocument | null {
    const doc = documents.value.find((d) => d.id === id && d.type === 'BILLING')
    if (!doc || doc.status !== 'BILLING_PENDING' || bookingIds.length === 0) return null
    const bookingStore = useBookingStore()
    const linkedNow = doc.bookingIds.map((bid) => bookingStore.bookings.find((b) => b.id === bid)).filter((b): b is Booking => !!b)
    if (linkedNow.some((b) => b.taxInvoiceDocId)) return null
    const newIds = bookingIds.filter((bid) => !doc.bookingIds.includes(bid))
    if (newIds.length === 0) return null
    const oldRows = itemsForDocument(doc.id).map(({ id: _id, documentId: _d, sortOrder: _s, ...rest }) => rest)
    // ส่งแถวเดิมไปด้วย = ไม่มีงานเดิมถูกนับว่า "เอาออก" ประเภทงานจึงเทียบกับงานเดิมในใบ
    const changes = billingBookingChanges(doc, { customer: doc.customer, items: oldRows, bookingIds: [...doc.bookingIds, ...newIds] } as ManualDocumentFormData)
    if (!changes || changes.added.length === 0 || changes.removed.length > 0) return null
    const { added, linked } = changes
    const vatRates = [...new Set(oldRows.map((r) => r.vatRate))]
    const whtRates = [...new Set(oldRows.map((r) => r.whtRate || 0))]
    const newRows = billingRowsFromBookings(sortBookingsForDocumentMerge(added)).map((r) => ({
      ...r,
      vatRate: r.vatRate ?? (vatRates.length === 1 ? vatRates[0] : undefined),
      whtRate: whtRates.length === 1 ? whtRates[0] : 0,
    }))
    const followComputedWht = Math.round((doc.whtAmount || 0) * 100) === Math.round(computeDocumentTotals(oldRows).whtAmount * 100)
    // แทรกงานใหม่ตามวันที่ในใบ (เดิมต่อท้ายสุดเสมอ)
    const allRows = insertRowsByDate(oldRows, newRows)
    const totals = computeDocumentTotals(allRows)
    items.value = items.value.filter((i) => i.documentId !== doc.id)
    addItemsToDocument(doc.id, allRows)
    doc.amount = totals.amount
    doc.discountTotal = totals.discountTotal
    doc.vatAmount = totals.vatAmount
    doc.vatRate = totals.vatRate
    if (followComputedWht) doc.whtAmount = totals.whtAmount
    const next = [...linked, ...added]
    const unresolvedIds = doc.bookingIds.filter((bid) => !linked.some((b) => b.id === bid))
    doc.bookingIds = [...unresolvedIds, ...next.map((b) => b.id)]
    added.forEach((b) => {
      b.billingNoteDocId = doc.id
    })
    refreshBillingSummary(doc, linked, next)
    bookingStore.addLog(`แก้ไขเอกสาร ${doc.number} เพิ่มงาน ${added.length} งาน`, { docId: doc.id })
    return doc
  }

  /** ปรับหัวเอกสารที่ระบบสรุปจากงาน (ห้วงวันที่/จำนวนเที่ยว/เอกสารอ้างอิง) ให้ตรงกับงานชุดใหม่ — ข้อความที่ผู้ใช้พิมพ์เองไม่ถูกแตะ */
  function refreshBillingSummary(doc: SalesDocument, previous: Booking[], next: Booking[]) {
    if (doc.reference === previous.map(bookingReferenceDoc).join(', ')) doc.reference = next.map(bookingReferenceDoc).join(', ')
    const times = next.map((b) => new Date(b.shipDate || b.loadingDate || b.createdAt).getTime())
    if (!times.length) return
    const dateFrom = new Date(Math.min(...times))
    const dateTo = new Date(Math.max(...times))
    if (doc.dateFrom) doc.dateFrom = dateFrom
    if (doc.dateTo) doc.dateTo = dateTo
    if (doc.description && AUTO_BILLING_DESCRIPTION.test(doc.description)) {
      doc.description = `รายการขนส่งสินค้าห้วงระหว่างวันที่ ${shortDateLabel(dateFrom)} - ${shortDateLabel(dateTo)} จำนวน ${next.length} เที่ยว`
    }
  }

  /** แก้ไขใบวางบิล (เฉพาะตอนยังไม่ออกใบแจ้งหนี้ — สถานะ BILLING_PENDING) แทนที่ field เอกสาร + รายการทั้งหมด ไม่เปลี่ยนสถานะ
   *  ติ๊กเพิ่มงานใหม่/ลบแถวงานเดิมได้ (ดู billingBookingChanges) เลขที่แก้ได้ (ตรวจเลขซ้ำก่อนเสมอ ไม่นับเลขเดิมของเอกสารตัวเองเป็นเลขซ้ำ) */
  function updateBillingManual(id: string, data: ManualDocumentFormData): SalesDocument | null {
    const doc = documents.value.find((d) => d.id === id && d.type === 'BILLING')
    if (!doc || doc.status !== 'BILLING_PENDING') return null
    const bookingChanges = billingBookingChanges(doc, data)
    if (!bookingChanges) return null
    const manualNumber = data.number?.trim()
    /** กติกาปัจจุบัน: ไม่ block ตามประวัติการเคยใช้ ตรวจแค่ว่ามี Active Document อื่นถือเลขนี้อยู่หรือไม่ (ยกเว้นเลขเดิม
     *  ของเอกสารตัวเอง) ไม่สร้าง Document ID ใหม่ใดๆ ในนี้ (แก้ไข doc เดิม in-place ตามเดิมทุกประการ) */
    if (manualNumber && manualNumber !== doc.number) {
      const reuseCheck = checkDocumentNumberReuseEligibility(manualNumber)
      if (!reuseCheck.eligible) return null
    }
    const amount = data.items.reduce((sum, i) => sum + i.amount, 0)
    doc.customer = data.customer
    doc.amount = amount
    if (manualNumber && manualNumber !== doc.number) {
      doc.number = manualNumber
    }
    if (data.date) doc.date = data.date
    doc.creditDays = data.creditDays
    doc.reference = data.reference
    doc.customerAddress = data.customerAddress
    doc.customerZipCode = data.customerZipCode
    doc.customerTaxId = data.customerTaxId
    doc.customerBranchName = data.customerBranchName
    doc.project = data.project
    doc.salesperson = data.salesperson
    doc.currencyCode = data.currencyCode
    doc.warehouse = data.warehouse
    doc.priceMode = data.priceMode
    doc.description = data.description
    doc.note = data.note
    doc.internalNote = data.internalNote
    doc.attachmentImage = data.attachmentImage
    doc.attachmentImages = data.attachmentImages?.length ? data.attachmentImages : undefined
    doc.useESignature = data.useESignature
    doc.discountTotal = data.discountTotal
    doc.vatAmount = data.vatAmount
    doc.whtAmount = data.whtAmount
    doc.paymentTermMode = data.paymentTermMode
    Object.assign(doc, resolveContactSnapshot(data.customer, data.contactId))
    items.value = items.value.filter((i) => i.documentId !== id)
    addItemsToDocument(id, data.items)
    const { added, removed, linked } = bookingChanges
    if (added.length || removed.length) {
      const next = [...linked.filter((b) => !removed.includes(b)), ...added]
      const unresolvedIds = doc.bookingIds.filter((bid) => !linked.some((b) => b.id === bid))
      doc.bookingIds = [...unresolvedIds, ...next.map((b) => b.id)]
      added.forEach((b) => {
        b.billingNoteDocId = doc.id
      })
      removed.forEach((b) => {
        b.billingNoteDocId = undefined
      })
      refreshBillingSummary(doc, linked, next)
    }
    useBookingStore().addLog(
      'แก้ไขเอกสาร ' + doc.number + (added.length ? ` เพิ่มงาน ${added.length} งาน` : '') + (removed.length ? ` เอางานออก ${removed.length} งาน` : ''),
      { docId: doc.id }
    )
    return doc
  }

  /** สร้างใบแจ้งหนี้/ใบกำกับภาษีแบบกรอกเอง (ไม่ผูกกับใบวางบิล) — ใช้หน้าฟอร์มแบบเดียวกับ QuotationFormView.vue (ดู TaxInvoiceFormView.vue)
   *  ถ้าเปิดฟอร์มมาจากดรอปดาวน์ "สร้างใบกำกับภาษี" ของใบวางบิล (data.sourceBillingId ผ่าน documentPrefillStore) ต้องเช็ค
   *  eligibility ก่อนสร้างเอกสารจริง (เหมือน createInvoiceFromBilling) — คืนค่า null ถ้าใบวางบิลต้นทางไม่ใช่ BILLING_PENDING
   *  แล้ว หรืองานขนส่งที่ผูกอยู่บางรายการถูกดึงไปออกใบแจ้งหนี้อื่นไปแล้ว (เช่น เปิดสองแท็บพร้อมกัน) กันไม่ให้ claim ซ้ำ */
  /** งานขนส่งที่ดึงเข้ามาแสดงในหน้า Manual โดยตรง (ไม่ผ่านใบวางบิลต้นทาง) — เกิดจากปุ่ม "ดึงข้อมูลจากงานขนส่ง" ในหน้า
   *  Manual เอง (TaxInvoiceFormView.vue) เช็คเงื่อนไขเดียวกับ createTaxInvoiceFromBookings ทุกประการ */
  function isDirectBookingClaimEligibleForTaxInvoice(data: ManualDocumentFormData): boolean {
    if (!data.bookingIds?.length || data.sourceBillingId) return true
    const bookingStore = useBookingStore()
    const targetBookings = data.bookingIds.map((bid) => bookingStore.bookings.find((b) => b.id === bid))
    if (targetBookings.some((b) => !b)) return false
    const bookings = targetBookings as Booking[]
    const sameCustomer = bookings.every((b) => b.customer === data.customer)
    const sameCategory = bookings.every((b) => b.category === bookings[0].category)
    const allPodApproved = bookings.every((b) => isBookingConfirmedForBilling(b))
    const allEligible = bookings.every((b) => b.status === 'DELIVERED' && !b.taxInvoiceDocId)
    return sameCustomer && sameCategory && allEligible && allPodApproved
  }

  function claimDirectBookingsForTaxInvoice(invoice: SalesDocument, data: ManualDocumentFormData) {
    if (!data.bookingIds?.length || data.sourceBillingId) return
    const bookingStore = useBookingStore()
    invoice.bookingIds = data.bookingIds
    data.bookingIds.forEach((bid) => {
      const b = bookingStore.bookings.find((bk) => bk.id === bid)
      if (b) b.taxInvoiceDocId = invoice.id
    })
  }

  /**
   * เหตุผลที่สร้างใบแจ้งหนี้/ใบกำกับภาษีไม่ได้ (ว่าง = สร้างได้) — เงื่อนไขเดียวกับที่ createTaxInvoiceManual บังคับจริงทุกข้อ
   * ใช้แสดงหมายเหตุให้ผู้ใช้รู้ว่าติดตรงไหน (TaxInvoiceFormView.vue) แทนข้อความกว้างๆ ว่า "สร้างไม่สำเร็จ"
   */
  function taxInvoiceCreateBlockReasons(data: ManualDocumentFormData): string[] {
    const bookingStore = useBookingStore()
    const reasons: string[] = []
    const label = (b: Booking) => billingDocNoOf(b)
    const taxInvoiceNumber = (id?: string) => documents.value.find((d) => d.id === id)?.number || 'อื่น'
    if (data.sourceBillingId) {
      const billing = documents.value.find((d) => d.id === data.sourceBillingId && d.type === 'BILLING')
      if (!billing) return ['ไม่พบใบวางบิลต้นทาง (อาจถูกลบไปแล้ว)']
      if (billing.status !== 'BILLING_PENDING')
        return [`ใบวางบิล ${billing.number} สถานะ "${salesDocumentStatusLabel('BILLING', billing.status)}" — ออกใบแจ้งหนี้จากใบวางบิลได้เฉพาะสถานะ "รอวางบิล" (อาจออกใบแจ้งหนี้จากใบนี้ไปแล้ว)`]
      /** เช็คเฉพาะกลุ่มงานขนส่งที่ระบุมาจริง (data.bookingIds) ไม่ใช่ทั้งหมดของใบวางบิลเสมอไป — รองรับกรณีใบวางบิลมีสินค้า
       *  หลาย Feed ที่ต้องแยกออกใบแจ้งหนี้ทีละ Feed (Feed อื่นที่ถูก claim ไปแล้วจากรอบก่อนหน้าไม่ควรมาบล็อครอบนี้) */
      const targetBookingIds = data.bookingIds && data.bookingIds.length ? data.bookingIds : billing.bookingIds
      const missing = targetBookingIds.filter((bid) => !bookingStore.bookings.some((bk) => bk.id === bid)).length
      if (missing) reasons.push(`ไม่พบงานขนส่ง ${missing} งานในระบบ (อาจถูกลบ หรือข้อมูลยังโหลดไม่ครบ — ลองรีเฟรชหน้าแล้วทำใหม่)`)
      const bookings = targetBookingIds.map((bid) => bookingStore.bookings.find((bk) => bk.id === bid)).filter((b): b is Booking => !!b)
      bookings
        .filter((b) => b.taxInvoiceDocId)
        .forEach((b) =>
          reasons.push(
            documents.value.some((d) => d.id === b.taxInvoiceDocId)
              ? `งาน ${label(b)} ออกใบแจ้งหนี้ไปแล้ว (เลขที่ ${taxInvoiceNumber(b.taxInvoiceDocId)}) — เอางานนี้ออก หรือยกเลิกใบแจ้งหนี้เดิมก่อน`
              : `งาน ${label(b)} ค้างสถานะ "ออกใบแจ้งหนี้แล้ว" แต่ไม่พบใบแจ้งหนี้นั้นในระบบ — กลับไปหน้าเลือกงานแล้วกด "ปลดงานที่ค้าง"`
          )
        )
      /** งานที่เลือกเพิ่มนอกใบวางบิล (หน้าเลือกงาน TaxInvoiceBookingSelectView.vue) ต้องผ่านเงื่อนไขเดียวกับการออกใบแจ้งหนี้จากงานตรง
       *  ลูกค้าเดียวกับใบวางบิล ประเภทงานเดียวกันทั้งใบ ยืนยันการจบงานแล้ว และไม่อยู่ในใบวางบิลอื่น */
      if (bookings.some((b) => b.category !== bookings[0].category)) reasons.push('มีงานต่างประเภท (Feed) ปนกัน — ต้องออกใบแจ้งหนี้แยกทีละประเภท')
      bookings
        .filter((b) => !billing.bookingIds.includes(b.id))
        .forEach((b) => {
          if (b.customer !== billing.customer) reasons.push(`งาน ${label(b)} เป็นของลูกค้า "${b.customer}" ไม่ใช่ลูกค้าของใบวางบิล`)
          if (b.status !== 'DELIVERED') reasons.push(`งาน ${label(b)} ยังไม่จบงาน (สถานะ "${bookingStatusLabel[b.status] || b.status}")`)
          if (b.billingNoteDocId) reasons.push(`งาน ${label(b)} อยู่ในใบวางบิลอื่นแล้ว`)
          if (!isBookingConfirmedForBilling(b)) reasons.push(`งาน ${label(b)} ยังไม่ได้ยืนยันการจบงาน (รอตรวจหลักฐานการส่ง)`)
        })
    } else if (data.bookingIds?.length) {
      const missing = data.bookingIds.filter((bid) => !bookingStore.bookings.some((bk) => bk.id === bid)).length
      if (missing) reasons.push(`ไม่พบงานขนส่ง ${missing} งานในระบบ (อาจถูกลบ หรือข้อมูลยังโหลดไม่ครบ — ลองรีเฟรชหน้าแล้วทำใหม่)`)
      const bookings = data.bookingIds.map((bid) => bookingStore.bookings.find((b) => b.id === bid)).filter((b): b is Booking => !!b)
      if (bookings.some((b) => b.category !== bookings[0].category)) reasons.push('มีงานต่างประเภท (Feed) ปนกัน — ต้องออกใบแจ้งหนี้แยกทีละประเภท')
      bookings.forEach((b) => {
        if (b.customer !== data.customer) reasons.push(`งาน ${label(b)} เป็นของลูกค้า "${b.customer}" ไม่ตรงกับลูกค้าในเอกสาร "${data.customer}"`)
        if (b.status !== 'DELIVERED') reasons.push(`งาน ${label(b)} ยังไม่จบงาน (สถานะ "${bookingStatusLabel[b.status] || b.status}")`)
        if (b.taxInvoiceDocId) reasons.push(`งาน ${label(b)} ออกใบแจ้งหนี้ไปแล้ว (เลขที่ ${taxInvoiceNumber(b.taxInvoiceDocId)})`)
        if (!isBookingConfirmedForBilling(b)) reasons.push(`งาน ${label(b)} ยังไม่ได้ยืนยันการจบงาน (รอตรวจหลักฐานการส่ง)`)
      })
    }
    const manualNumber = data.number?.trim()
    if (manualNumber) {
      const reuse = checkDocumentNumberReuseEligibility(manualNumber)
      if (!reuse.eligible) reasons.push(reuse.reason || `เลขที่เอกสาร ${manualNumber} ถูกใช้ไปแล้ว`)
    }
    return reasons
  }

  /**
   * งานที่ยังติด taxInvoiceDocId ของใบแจ้งหนี้ที่ "ไม่มีอยู่แล้ว" (ค้างจากการสร้างที่บันทึกขึ้นเซิร์ฟเวอร์ไม่สำเร็จ หรือการลบรุ่นเก่า
   * ที่ปลดงานไม่ครบ) — งานพวกนี้ถูกมองว่าออกใบแจ้งหนี้ไปแล้ว ดึงมาออกใบใหม่ไม่ได้ ยอดจึงขาด
   * ยืนยันกับเซิร์ฟเวอร์ทีละใบก่อนปลด (ไม่เชื่อแคชในเครื่องที่อาจยังโหลดเอกสารไม่ครบ) ใบที่ยังมีอยู่จริงไม่แตะ
   */
  async function releaseOrphanTaxInvoiceClaims(bookingIds: string[]): Promise<{ released: number; stillExists: number }> {
    return releaseOrphanClaims(bookingIds, 'taxInvoiceDocId')
  }

  /** เหมือน releaseOrphanTaxInvoiceClaims แต่เลือก field ได้ (ใบเสร็จ = receiptDocId, ใบวางบิล = billingNoteDocId) */
  async function releaseOrphanClaims(
    bookingIds: string[],
    field: 'taxInvoiceDocId' | 'receiptDocId' | 'billingNoteDocId'
  ): Promise<{ released: number; stillExists: number }> {
    const bookingStore = useBookingStore()
    const targets = bookingIds
      .map((bid) => bookingStore.bookings.find((b) => b.id === bid))
      .filter((b): b is Booking => !!b && !!b[field] && !documents.value.some((d) => d.id === b[field]))
    const docIds = [...new Set(targets.map((b) => b[field] as string))]
    const missing = new Set<string>()
    for (const id of docIds) {
      if (!(await salesDocumentRepository.existsOnServer(id))) missing.add(id)
    }
    let released = 0
    targets.forEach((b) => {
      if (!missing.has(b[field] as string)) return
      b[field] = undefined
      released++
    })
    const kind = field === 'receiptDocId' ? 'ใบเสร็จ' : field === 'billingNoteDocId' ? 'ใบวางบิล' : 'ใบแจ้งหนี้'
    if (released) bookingStore.addLog(`ปลดงาน ${released} งานที่ค้างผูกกับ${kind}ที่ไม่มีในระบบแล้ว (${[...missing].join(', ')})`)
    return { released, stillExists: targets.length - released }
  }

  function createTaxInvoiceManual(data: ManualDocumentFormData): SalesDocument | null {
    const documentSettingsStore = useDocumentSettingsStore()
    const bookingStore = useBookingStore()
    if (taxInvoiceCreateBlockReasons(data).length) return null
    if (!isDirectBookingClaimEligibleForTaxInvoice(data)) return null
    const manualNumber = data.number?.trim()
    /** กติกาปัจจุบัน: ตรวจแค่ว่ามี Active Document ถือเลขนี้อยู่หรือไม่ — ดูคอมเมนต์เดียวกันใน createBillingManual */
    let reuseCheck: DocumentNumberReuseCheck | undefined
    if (manualNumber) {
      reuseCheck = checkDocumentNumberReuseEligibility(manualNumber)
      if (!reuseCheck.eligible) return null
    }
    const numbering = documentSettingsStore.settings.numbering.invoice
    const amount = data.items.reduce((sum, i) => sum + i.amount, 0)
    const issueDate = data.date || new Date()
    const seq = nextFreeSequence(
      'TAX_INVOICE',
      numbering.prefix,
      bookingStore.documents.map((d) => d.number),
      issueDate
    )
    const { creditDays, dueDate } = taxInvoiceDueDate(data, issueDate)
    const invoice: SalesDocument = {
      id: genId('sdoc'),
      type: 'TAX_INVOICE',
      number: manualNumber || generateDocNumber(numbering.prefix, seq, numbering.padding, issueDate),
      customer: data.customer,
      status: 'DRAFT',
      date: issueDate,
      amount,
      bookingIds: [],
      creditDays,
      dueDate,
      reference: data.reference,
      vatRate: data.vatRate,
      vatAmount: data.vatAmount,
      whtRate: data.whtRate,
      whtAmount: data.whtAmount,
      createdAt: new Date(),
      customerAddress: data.customerAddress,
      customerZipCode: data.customerZipCode,
      customerTaxId: data.customerTaxId,
      customerBranchName: data.customerBranchName,
      project: data.project,
      salesperson: data.salesperson,
      currencyCode: data.currencyCode,
      warehouse: data.warehouse,
      priceMode: data.priceMode,
      description: data.description,
      note: data.note,
      internalNote: data.internalNote,
      attachmentImage: data.attachmentImage,
      useESignature: data.useESignature,
      discountTotal: data.discountTotal,
      paymentTermMode: data.paymentTermMode,
    }
    Object.assign(invoice, resolveContactSnapshot(data.customer, data.contactId))
    documents.value.unshift(invoice)
    addItemsToDocument(invoice.id, data.items)
    linkManualDocToSource(invoice, data)
    claimDirectBookingsForTaxInvoice(invoice, data)
    bookingStore.addLog('สร้างเอกสาร ' + invoice.number, { docId: invoice.id })
    const auditLogStore = useAuditLogStore()
    auditLogStore
      .record({
        documentId: invoice.id,
        documentNo: invoice.number,
        documentType: 'TAX_INVOICE',
        action: reuseCheck?.previousDocumentId ? 'REUSE_DOCUMENT_NUMBER' : 'CREATE',
        ...currentActor(),
        reason: reuseCheck?.previousDocumentId
          ? `นำเลขที่เอกสารเดิมกลับมาใช้ซ้ำ — เอกสารเดิม (Document ID: ${reuseCheck.previousDocumentId}) ไม่มี Active Document ถือเลขนี้อยู่แล้ว`
          : undefined,
        previousDocumentId: reuseCheck?.previousDocumentId,
      })
      .catch((err: any) => {
        error.value = err?.message || 'บันทึกประวัติเอกสาร (Audit Log) ไป Firestore ไม่สำเร็จ'
      })
    return invoice
  }

  /** วันครบกำหนดของใบกำกับภาษีที่กรอกเอง — "เครดิต (ไม่แสดงวันที่)" = ไม่มีวันครบกำหนด (เดิม ?? 30 ทำให้เอกสารยังขึ้น
   *  "ครบกำหนด" อีก 30 วันทั้งที่เลือกไม่มีกำหนด), ไม่ระบุจำนวนวันในโหมดอื่น = 30 วันเหมือนเดิม */
  function taxInvoiceDueDate(data: { creditDays?: number; paymentTermMode?: PaymentTermMode }, issueDate: Date) {
    if (data.paymentTermMode === 'CREDIT_NO_DATE') return { creditDays: undefined, dueDate: undefined }
    const creditDays = data.creditDays ?? 30
    const dueDate = new Date(issueDate)
    dueDate.setDate(dueDate.getDate() + creditDays)
    return { creditDays, dueDate }
  }

  /** แก้ไขใบแจ้งหนี้/ใบกำกับภาษี (เฉพาะตอนยังไม่ส่ง — สถานะ DRAFT) แทนที่ field เอกสาร + รายการทั้งหมด ไม่เปลี่ยนสถานะ/bookingIds
   *  เลขที่แก้ได้ (ตรวจเลขซ้ำก่อนเสมอ ไม่นับเลขเดิมของเอกสารตัวเองเป็นเลขซ้ำ) */
  function updateTaxInvoiceManual(id: string, data: ManualDocumentFormData): SalesDocument | null {
    const doc = documents.value.find((d) => d.id === id && d.type === 'TAX_INVOICE')
    if (!doc || doc.status !== 'DRAFT') return null
    const manualNumber = data.number?.trim()
    /** เหมือน updateBillingManual เป๊ะ ดูคอมเมนต์ที่นั่น */
    if (manualNumber && manualNumber !== doc.number) {
      const reuseCheck = checkDocumentNumberReuseEligibility(manualNumber)
      if (!reuseCheck.eligible) return null
    }
    const amount = data.items.reduce((sum, i) => sum + i.amount, 0)
    const issueDate = data.date || doc.date
    const { creditDays, dueDate } = taxInvoiceDueDate(data, issueDate)
    doc.customer = data.customer
    doc.amount = amount
    if (manualNumber && manualNumber !== doc.number) {
      doc.number = manualNumber
    }
    doc.date = issueDate
    doc.creditDays = creditDays
    doc.dueDate = dueDate
    doc.reference = data.reference
    doc.vatRate = data.vatRate
    doc.vatAmount = data.vatAmount
    doc.whtRate = data.whtRate
    doc.whtAmount = data.whtAmount
    doc.customerAddress = data.customerAddress
    doc.customerZipCode = data.customerZipCode
    doc.customerTaxId = data.customerTaxId
    doc.customerBranchName = data.customerBranchName
    doc.project = data.project
    doc.salesperson = data.salesperson
    doc.currencyCode = data.currencyCode
    doc.warehouse = data.warehouse
    doc.priceMode = data.priceMode
    doc.description = data.description
    doc.note = data.note
    doc.internalNote = data.internalNote
    doc.attachmentImage = data.attachmentImage
    doc.useESignature = data.useESignature
    doc.discountTotal = data.discountTotal
    doc.paymentTermMode = data.paymentTermMode
    Object.assign(doc, resolveContactSnapshot(data.customer, data.contactId))
    items.value = items.value.filter((i) => i.documentId !== id)
    addItemsToDocument(id, data.items)
    useBookingStore().addLog('แก้ไขเอกสาร ' + doc.number, { docId: doc.id })
    return doc
  }

  /**
   * เปลี่ยนเลขที่เอกสาร ไม่ว่าสถานะใดก็ตาม (BILLING/TAX_INVOICE/RECEIPT) — ต่างจาก updateBillingManual/
   * updateTaxInvoiceManual/updateReceiptManual/updateReceiptFromSourceDocs ที่ล็อกไว้เฉพาะสถานะก่อนออกเอกสารจริง
   * (แก้ field อื่นได้ทั้งฟอร์มด้วย) — ฟังก์ชันนี้แก้ "เฉพาะเลขที่" เท่านั้น ใช้ได้ทุกสถานะ ตามข้อกำหนด "ห้ามผูก Document
   * Number เป็นค่าที่แก้ไม่ได้หลังจากสร้างเอกสาร" สิทธิ์ใช้งาน (Permission) ควบคุมจากฝั่ง UI/Router ไม่ใช่ในนี้
   */
  function changeDocumentNumber(id: string, newNumber: string): { ok: boolean; message?: string } {
    const doc = documents.value.find((d) => d.id === id && (d.type === 'BILLING' || d.type === 'TAX_INVOICE' || d.type === 'RECEIPT'))
    if (!doc) return { ok: false, message: 'ไม่พบเอกสาร' }
    const trimmed = newNumber.trim()
    if (!trimmed) return { ok: false, message: 'กรุณากรอกเลขที่เอกสาร' }
    if (trimmed === doc.number) return { ok: true }
    const reuseCheck = checkDocumentNumberReuseEligibility(trimmed)
    if (!reuseCheck.eligible) return { ok: false, message: reuseCheck.reason }
    doc.number = trimmed
    useBookingStore().addLog(`เปลี่ยนเลขที่เอกสารเป็น ${trimmed}`, { docId: doc.id })
    return { ok: true }
  }

  /** สร้างใบเสร็จรับเงินแบบกรอกเอง — ใช้หน้าฟอร์มแบบเดียวกับ QuotationFormView.vue (ดู ReceiptFormView.vue) ถือว่าเก็บเงินแล้วทันทีตอนบันทึก
   *  เลขที่เอกสารแก้ไขเองได้ (data.number) — ถ้าเลขนี้เคยถูกใช้มาแล้ว (ไม่ว่าเอกสารเดิมจะยังอยู่หรือถูกลบไปแล้วก็ตาม)
   *  ปฏิเสธการสร้างทันที คืนค่า null ให้ผู้เรียกแสดง error (ดู documentNumberRegistry store) */
  /** งานขนส่งที่ดึงเข้ามาแสดงในหน้า Manual โดยตรง (ปุ่ม "ดึงข้อมูลจากงานขนส่ง" ใน ReceiptFormView.vue) — เช็คเงื่อนไข
   *  เดียวกับ createReceiptFromBookings ทุกประการ (ไม่มีเงื่อนไข Feed เดียวกันเหมือน Billing/TaxInvoice) */
  function isDirectBookingClaimEligibleForReceipt(data: ManualDocumentFormData): boolean {
    if (!data.bookingIds?.length) return true
    const bookingStore = useBookingStore()
    const targetBookings = data.bookingIds.map((bid) => bookingStore.bookings.find((b) => b.id === bid))
    if (targetBookings.some((b) => !b)) return false
    const bookings = targetBookings as Booking[]
    const sameCustomer = bookings.every((b) => b.customer === data.customer)
    const allPodApproved = bookings.every((b) => isBookingConfirmedForBilling(b))
    const allEligible = bookings.every((b) => b.status === 'DELIVERED' && !b.receiptDocId)
    return sameCustomer && allEligible && allPodApproved
  }

  function claimDirectBookingsForReceipt(receipt: SalesDocument, data: ManualDocumentFormData) {
    if (!data.bookingIds?.length) return
    const bookingStore = useBookingStore()
    receipt.bookingIds = data.bookingIds
    data.bookingIds.forEach((bid) => {
      const b = bookingStore.bookings.find((bk) => bk.id === bid)
      if (b) b.receiptDocId = receipt.id
    })
  }

  function createReceiptManual(data: ManualDocumentFormData): SalesDocument | null {
    if (!isDirectBookingClaimEligibleForReceipt(data)) return null
    const documentSettingsStore = useDocumentSettingsStore()
    const numbering = documentSettingsStore.settings.numbering.receipt
    const manualNumber = data.number?.trim()
    if (manualNumber && !checkDocumentNumberReuseEligibility(manualNumber).eligible) return null
    const amount = data.items.reduce((sum, i) => sum + i.amount, 0)
    const now = new Date()
    const issueDate = data.date || now
    const seq = nextFreeSequence('RECEIPT', numbering.prefix, [], issueDate)
    const receipt: SalesDocument = {
      id: genId('sdoc'),
      type: 'RECEIPT',
      number: manualNumber || generateDocNumber(numbering.prefix, seq, numbering.padding, issueDate),
      customer: data.customer,
      /** เริ่มเป็น "รอเก็บเงิน" (DRAFT) เสมอ — การเก็บเงินจริงบันทึกแยกทีหลังผ่าน recordReceiptPayment ("เก็บเงิน")
       *  เท่านั้น (ดู createReceiptFromBookings สำหรับเหตุผลเดียวกัน) ไม่ตั้ง paidDate/paymentMethod ตอนสร้างอีกต่อไป */
      status: 'DRAFT',
      date: issueDate,
      amount,
      bookingIds: [],
      reference: data.reference,
      vatRate: data.vatRate,
      vatAmount: data.vatAmount,
      whtRate: data.whtRate,
      whtAmount: data.whtAmount,
      createdAt: now,
      customerAddress: data.customerAddress,
      customerZipCode: data.customerZipCode,
      customerTaxId: data.customerTaxId,
      customerBranchName: data.customerBranchName,
      project: data.project,
      salesperson: data.salesperson,
      currencyCode: data.currencyCode,
      warehouse: data.warehouse,
      priceMode: data.priceMode,
      description: data.description,
      note: data.note,
      internalNote: data.internalNote,
      attachmentImage: data.attachmentImage,
      useESignature: data.useESignature,
      discountTotal: data.discountTotal,
    }
    Object.assign(receipt, resolveContactSnapshot(data.customer, data.contactId))
    documents.value.unshift(receipt)
    addItemsToDocument(receipt.id, data.items)
    claimDirectBookingsForReceipt(receipt, data)
    useBookingStore().addLog('สร้างเอกสาร ' + receipt.number, { docId: receipt.id })
    return receipt
  }

  /** แก้ไขใบเสร็จรับเงินที่กรอกเอง แทนที่ field เอกสาร + รายการทั้งหมด (ไม่เปลี่ยน bookingIds)
   *  ใบเสร็จที่กรอกเอง (ไม่มี sourceDocumentIds) createReceiptManual ตั้งสถานะ PAID ทันทีตอนสร้างเสมอ ไม่เคยผ่านสถานะ
   *  DRAFT จริงๆ เลย (ถือว่าเก็บเงินแล้วทันทีตอนบันทึก) — ถ้าจำกัดแก้ไขได้เฉพาะ DRAFT เหมือนเดิม requirement "Admin
   *  แก้เลขที่เอกสารได้ที่หน้า Edit" จะใช้งานไม่ได้จริงเลยสักครั้งเดียว จึงต้องอนุญาตแก้ไขได้ทั้ง DRAFT และ PAID สำหรับ
   *  ใบเสร็จประเภทนี้โดยเฉพาะ — ใบเสร็จที่สร้างจากเอกสารต้นทาง (มี sourceDocumentIds, แก้ผ่าน updateReceiptFromSourceDocs
   *  คนละฟังก์ชัน) ยังคงล็อกหลังจ่ายเงินเหมือนเดิมทุกประการ ไม่แตะ */
  function updateReceiptManual(id: string, data: ManualDocumentFormData): SalesDocument | null {
    const doc = documents.value.find((d) => d.id === id && d.type === 'RECEIPT')
    if (!doc || doc.sourceDocumentIds?.length || (doc.status !== 'DRAFT' && doc.status !== 'PAID')) return null
    const manualNumber = data.number?.trim()
    if (manualNumber && manualNumber !== doc.number && !checkDocumentNumberReuseEligibility(manualNumber).eligible) return null
    const amount = data.items.reduce((sum, i) => sum + i.amount, 0)
    doc.customer = data.customer
    doc.amount = amount
    if (manualNumber && manualNumber !== doc.number) {
      doc.number = manualNumber
    }
    if (data.date) doc.date = data.date
    doc.reference = data.reference
    doc.vatRate = data.vatRate
    doc.vatAmount = data.vatAmount
    doc.whtRate = data.whtRate
    doc.whtAmount = data.whtAmount
    // paymentMethod ไม่แก้ผ่านฟอร์มนี้อีกต่อไป — แก้ได้เฉพาะผ่าน recordReceiptPayment ("เก็บเงิน") เท่านั้น กันแก้ไข
    // ฟอร์มทั่วไปทับข้อมูลการชำระเงินที่บันทึกไว้จริงโดยไม่ตั้งใจ
    doc.customerAddress = data.customerAddress
    doc.customerZipCode = data.customerZipCode
    doc.customerTaxId = data.customerTaxId
    doc.customerBranchName = data.customerBranchName
    doc.project = data.project
    doc.salesperson = data.salesperson
    doc.currencyCode = data.currencyCode
    doc.warehouse = data.warehouse
    doc.priceMode = data.priceMode
    doc.description = data.description
    doc.note = data.note
    doc.internalNote = data.internalNote
    doc.attachmentImage = data.attachmentImage
    doc.useESignature = data.useESignature
    doc.discountTotal = data.discountTotal
    Object.assign(doc, resolveContactSnapshot(data.customer, data.contactId))
    items.value = items.value.filter((i) => i.documentId !== id)
    addItemsToDocument(id, data.items)
    useBookingStore().addLog('แก้ไขเอกสาร ' + doc.number, { docId: doc.id })
    return doc
  }

  /**
   * สร้างใบวางบิล (เดี่ยวหรือรวม) จากงานขนส่งที่ "ส่งเสร็จแล้ว" (DELIVERED) โดยตรง — ไม่ผ่านใบเสนอราคาเลย
   * ต้องเป็นลูกค้าเดียวกันทุกงาน และยังไม่เคยถูกวางบิลมาก่อน (billingStatus ยังเป็น UNBILLED) มิฉะนั้นคืนค่า null
   * แสดงผลเป็นตารางราย 1 บรรทัดต่อ 1 เที่ยว ให้ตรงกับฟอร์แมตเอกสารวางบิลจริงของบริษัท (ดู tripDescription/bookingReferenceDoc)
   * (เหมือน createTaxInvoiceFromBookings) — Booking ยังเป็น Source of Truth เหมือนเดิม (bookingIds เก็บครบ trace ได้)
   */
  /** ใช้เลขที่เอกสารใบสั่งสินค้าต้นทาง (booking.sourceDocumentId) เป็นเลขที่อ้างอิง ไม่ใช่ docNo ของ Booking ตรงๆ —
   *  เพื่อให้ "เลขที่อ้างอิงเอกสาร" ที่พิมพ์บนใบวางบิล/ใบแจ้งหนี้ ชี้กลับไปเอกสารขั้นก่อนหน้าจริงๆ ตาม Document Flow
   *  ถ้างานไหนไม่มีใบสั่งสินค้าผูกอยู่ (เช่นยังไม่ได้ซิงก์) ใช้ docNo เป็น fallback เหมือนเดิม */
  function bookingReferenceDoc(b: Booking): string {
    const salesOrder = b.sourceDocumentId ? documents.value.find((d) => d.type === 'SALES_ORDER' && d.id === b.sourceDocumentId) : undefined
    return salesOrder?.number || b.docNo
  }

  /** คำอธิบายราย 1 เที่ยว รูปแบบ "{ปลายทาง} — {สินค้า}" ตาม Requirement ล่าสุด (เช่น "หน้างาน A — M1") ไม่มีคำนำหน้า/
   *  วงเล็บ/วันที่ในข้อความ — หลายปลายทางในงานเดียวย่อเป็น "+N ที่อื่น" เหมือนที่อื่นในระบบ */
  function tripDescription(b: Booking): string {
    if (!b.items.length) return '-'
    const dest = b.items.length > 1 ? `${b.items[0].siteName} +${b.items.length - 1} ที่อื่น` : b.items[0].siteName
    const products = bookingProductsText(b)
    return products ? `${dest} — ${products}` : dest
  }

  /** วันที่แบบย่อ วว/ดด/ปป (พ.ศ. 2 หลัก) ใช้ประกอบ "รายละเอียดเอกสาร" ของใบวางบิล/ใบแจ้งหนี้รวม เช่น "14/08/69" —
   *  รูปแบบเดียวกับ formatDateShort ใน InvoiceDocumentView.vue (คอลัมน์วันที่ส่งในตารางรายเที่ยว) */
  function shortDateLabel(date: Date): string {
    const d = new Date(date)
    const dd = String(d.getDate()).padStart(2, '0')
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const yy = String((d.getFullYear() + 543) % 100).padStart(2, '0')
    return `${dd}/${mm}/${yy}`
  }

  /** แถวเอกสารราย 1 บรรทัดต่อ 1 เที่ยว จาก Booking ที่เลือก — ใช้ทั้งแสดง Preview ในหน้า Create/Edit (ก่อนกดบันทึกจริง)
   *  และตอนบันทึกจริง (addItemsToDocument) ให้ตรงกันเป๊ะ ไม่คำนวณซ้ำสองที่สองสูตร */
  function billingRowsFromBookings(targetBookings: Booking[]) {
    return targetBookings.map((b) => ({
      description: tripDescription(b),
      qty: 1,
      unit: 'เที่ยว',
      unitPrice: bookingBillingRow(b).unitPrice,
      amount: computeRowAmount(bookingBillingRow(b)),
      discountMode: b.discountMode,
      discountPercent: b.discountPercent,
      discountAmount: b.discountAmount,
      vatRate: b.vatRate,
      // งาน import เก่าที่สร้างก่อนแก้บั๊กนี้ไม่เคยมี shipDate เลย (เซ็ตแค่ loadingDate) — fallback ไปใช้ loadingDate
      // กันช่วงวันที่ในคำอธิบายรายการ/คอลัมน์ "วันที่ส่งงาน" ของเอกสารว่างเปล่าสำหรับงานเหล่านั้น
      shipDate: b.shipDate || b.loadingDate,
      plate: b.plate,
      referenceDoc: bookingReferenceDoc(b),
      deliveryNo: b.docNo,
    }))
  }

  function createBillingFromBookings(bookingIds: string[], overrides?: FromBookingsOverrides): SalesDocument | null {
    if (bookingIds.length === 0) return null
    const bookingStore = useBookingStore()
    const billingRuleStore = useBillingRuleStore()
    const targetBookings = sortBookingsForDocumentMerge(bookingStore.bookings.filter((b) => bookingIds.includes(b.id)))
    if (targetBookings.length !== bookingIds.length) return null
    const sameCustomer = targetBookings.every((b) => b.customer === targetBookings[0].customer)
    /** ใบวางบิลหนึ่งใบต้องมีสินค้า Feed (booking.category) เดียวเท่านั้น — ห้ามปนกัน เพราะรายได้แต่ละ Feed คำนวณคนละ
     *  กติกากัน ต้องแยกตั้งแต่ขั้นตอนสร้างใบวางบิล ไม่ใช่ปล่อยให้ปนแล้วค่อยแยกทีหลังตอนออกใบกำกับภาษี (ดู UI guard เดียวกันใน
     *  BillingCreateFromBookingsView.vue — ด่านนี้เป็นด่านสุดท้ายที่บังคับจริง กันเส้นทางอื่นที่อาจข้าม UI นั้นมา) */
    const sameCategory = targetBookings.every((b) => b.category === targetBookings[0].category)
    /** เช็คเฉพาะว่า "ยังไม่เคยอยู่ในใบวางบิลรวมอื่น" (billingNoteDocId) เท่านั้น — เป็นอิสระจาก taxInvoiceDocId/receiptDocId โดยเจตนา
     *  งานเดียวกันอยู่ในใบแจ้งหนี้รวม/ใบเสร็จรวมอื่นพร้อมกันได้ (Booking → Billing / Booking → Tax Invoice / Booking → Receipt แยกเส้นทางกัน)
     *  สถานะที่วางบิลได้: เฉพาะงานที่กดจบงานแล้ว DELIVERED (MANDATORY_BILLING_STATUSES ดู billingRuleStore.isStatusBillable)
     *  — เดิมงาน IN_TRANSIT ที่ยังไม่จบงานก็วางบิลได้ ยกเลิกตามที่ลูกค้าขอ */
    const allEligible = targetBookings.every((b) => billingRuleStore.isStatusBillable(b.status) && !b.billingNoteDocId)
    /** งานที่ยังไม่ "ยืนยันการจบงาน" (ขั้นตอนสุดท้ายจริงที่เสมียนกดแยกต่างหากจากการตรวจสอบ POD) ห้ามออกใบวางบิลได้ —
     *  ดู isBookingConfirmedForBilling ใน utils/bookingStatus.ts: งานที่ไม่เคยผ่านขั้นตรวจสอบ POD เลย (ออฟฟิศปิดงานเอง)
     *  ถือว่าผ่านโดยปริยายเหมือนเดิม ส่วนงานที่ผ่านแอปคนขับมาต้องรอ completionConfirmedAt ซึ่งกดได้เฉพาะหลัง POD
     *  อนุมัติแล้วเท่านั้น (ดู confirmJobCompletion ใน stores/booking.ts) */
    const allPodApproved = targetBookings.every((b) => isBookingConfirmedForBilling(b))
    if (!sameCustomer || !sameCategory || !allEligible || !allPodApproved) return null

    const documentSettingsStore = useDocumentSettingsStore()
    const numbering = documentSettingsStore.settings.numbering.billingList
    const manualNumber = overrides?.number?.trim()
    if (manualNumber && !checkDocumentNumberReuseEligibility(manualNumber).eligible) return null
    const customer = overrides?.customer?.trim() || targetBookings[0].customer
    const reference = overrides?.reference ?? targetBookings.map(bookingReferenceDoc).join(', ')
    const dateFrom = targetBookings[0].shipDate || targetBookings[0].loadingDate || targetBookings[0].createdAt
    const dateTo = targetBookings[targetBookings.length - 1].shipDate || targetBookings[targetBookings.length - 1].loadingDate || targetBookings[targetBookings.length - 1].createdAt
    const rows = overrides?.items ?? billingRowsFromBookings(targetBookings)
    const { amount, discountTotal, vatRate, vatAmount, whtAmount } = computeDocumentTotals(rows)
    const now = new Date()
    const seq = nextFreeSequence('BILLING', numbering.prefix)
    const billing: SalesDocument = {
      id: genId('sdoc'),
      type: 'BILLING',
      number: manualNumber || generateDocNumber(numbering.prefix, seq, numbering.padding, now),
      customer,
      status: 'BILLING_PENDING',
      date: now,
      amount,
      discountTotal,
      vatRate,
      vatAmount,
      whtAmount,
      bookingIds: targetBookings.map((b) => b.id),
      label: `รายการวางบิล ${customer}`,
      dateFrom,
      dateTo,
      reference,
      /** รายละเอียดเอกสารระดับหัว (แยกจากตารางรายเที่ยวด้านล่าง) — สรุปห้วงวันที่ + จำนวนเที่ยวของ Booking ที่เลือกจริง */
      description: `รายการขนส่งสินค้าห้วงระหว่างวันที่ ${shortDateLabel(dateFrom)} - ${shortDateLabel(dateTo)} จำนวน ${targetBookings.length} เที่ยว`,
      createdAt: now,
    }
    Object.assign(billing, resolveCustomerTaxSnapshot(customer))
    if (overrides?.customerAddress !== undefined) billing.customerAddress = overrides.customerAddress
    if (overrides?.customerZipCode !== undefined) billing.customerZipCode = overrides.customerZipCode
    if (overrides?.customerTaxId !== undefined) billing.customerTaxId = overrides.customerTaxId
    if (overrides?.customerBranchName !== undefined) billing.customerBranchName = overrides.customerBranchName
    Object.assign(billing, resolveContactSnapshot(customer, overrides?.contactId))
    documents.value.unshift(billing)
    /** ตารางรายการแบบราย 1 บรรทัดต่อ 1 เที่ยว (ไม่ใช่บรรทัดสรุปเดียวแบบเดิม) ให้ตรงกับฟอร์แมตเอกสารวางบิลจริงของบริษัท
     *  (อ้างอิงเอกสารตัวอย่างที่แนบมา — คอลัมน์ #/วันที่ส่ง/ทะเบียนรถ/อ้างถึงเอกสาร/ใบขนส่ง/รายการ/จำนวน/หน่วยละ/จำนวนเงิน)
     *  Booking ยังเป็น Source of Truth เหมือนเดิม (bookingIds เก็บ id งานจริงทุกรายการไว้ครบ trace ย้อนกลับได้) */
    addItemsToDocument(billing.id, rows)
    targetBookings.forEach((b) => {
      b.billingNoteDocId = billing.id
    })
    bookingStore.addLog('สร้างเอกสาร ' + billing.number, { docId: billing.id })
    return billing
  }

  /**
   * สร้างใบแจ้งหนี้/ใบกำกับภาษีแบบรวมตรงจากงานขนส่งที่เลือก (Phase 3) — คู่กับ createBillingFromBookings แต่ต่างกันที่
   * เป็นใบแจ้งหนี้ (มี dueDate/creditDays) — แสดงผลเป็นตารางราย 1 บรรทัดต่อ 1 เที่ยวเหมือนใบวางบิล ให้ตรงกับเอกสาร
   * ตัวอย่างจริงที่แนบมา — Booking ยังเป็น Source of Truth เหมือนเดิม (bookingIds เก็บ id งานจริงทุกรายการไว้ครบ trace ย้อนกลับได้)
   * เรียงงานก่อนคำนวณด้วย sortBookingsForDocumentMerge ตัวเดียวกับใบวางบิล (Phase 2 ข้อ 4)
   */
  function createTaxInvoiceFromBookings(bookingIds: string[], overrides?: FromBookingsOverrides & { creditDays?: number }): SalesDocument | null {
    if (bookingIds.length === 0) return null
    const bookingStore = useBookingStore()
    const targetBookings = sortBookingsForDocumentMerge(bookingStore.bookings.filter((b) => bookingIds.includes(b.id)))
    if (targetBookings.length !== bookingIds.length) return null
    const sameCustomer = targetBookings.every((b) => b.customer === targetBookings[0].customer)
    /** ใบกำกับภาษีหนึ่งใบต้องมีสินค้า Feed เดียวเท่านั้น เหมือนใบวางบิล (เดิมฟังก์ชันนี้ไม่เช็ค — ไม่สอดคล้องกับ
     *  createBillingFromBookings ที่บังคับไว้แล้ว แก้ให้ตรงกัน) */
    const sameCategory = targetBookings.every((b) => b.category === targetBookings[0].category)
    /** ต้องผ่านการตรวจสอบ POD ของออฟฟิศก่อนเหมือนใบวางบิล (เดิมฟังก์ชันนี้ไม่เช็คเช่นกัน — ช่องโหว่ให้ออกใบกำกับภาษีได้
     *  ก่อน POD ผ่านการอนุมัติ ทั้งที่ใบวางบิลบังคับไว้แล้ว) */
    const allPodApproved = targetBookings.every((b) => isBookingConfirmedForBilling(b))
    /** เช็คเฉพาะ taxInvoiceDocId ของตัวเอง เป็นอิสระจาก billingNoteDocId — งานที่อยู่ในใบวางบิลรวมแล้วยังออกใบแจ้งหนี้รวมตรงจาก
     *  งานขนส่งได้อีก (ไม่ต้องผ่าน/แปลงจากใบวางบิลนั้นก่อน) ดู createBillingFromBookings */
    const allEligible = targetBookings.every((b) => b.status === 'DELIVERED' && !b.taxInvoiceDocId)
    if (!sameCustomer || !sameCategory || !allEligible || !allPodApproved) return null

    const documentSettingsStore = useDocumentSettingsStore()
    const numbering = documentSettingsStore.settings.numbering.invoice
    const manualNumber = overrides?.number?.trim()
    if (manualNumber && !checkDocumentNumberReuseEligibility(manualNumber).eligible) return null
    const seq = nextFreeSequence(
      'TAX_INVOICE',
      numbering.prefix,
      bookingStore.documents.map((d) => d.number)
    )
    const customer = overrides?.customer?.trim() || targetBookings[0].customer
    const rows = overrides?.items ?? billingRowsFromBookings(targetBookings)
    const { amount, discountTotal, vatRate, vatAmount, whtAmount } = computeDocumentTotals(rows)
    const issueDate = new Date()
    const creditDays = overrides?.creditDays ?? 30
    const dueDate = new Date(issueDate)
    dueDate.setDate(dueDate.getDate() + creditDays)
    const reference = overrides?.reference ?? targetBookings.map(bookingReferenceDoc).join(', ')
    const dateFrom = targetBookings[0].shipDate || targetBookings[0].loadingDate || targetBookings[0].createdAt
    const dateTo = targetBookings[targetBookings.length - 1].shipDate || targetBookings[targetBookings.length - 1].loadingDate || targetBookings[targetBookings.length - 1].createdAt

    const invoice: SalesDocument = {
      id: genId('sdoc'),
      type: 'TAX_INVOICE',
      number: manualNumber || generateDocNumber(numbering.prefix, seq, numbering.padding, issueDate),
      customer,
      status: 'DRAFT',
      date: issueDate,
      amount,
      discountTotal,
      vatRate,
      vatAmount,
      whtAmount,
      bookingIds: targetBookings.map((b) => b.id),
      creditDays,
      dueDate,
      reference,
      /** รายละเอียดเอกสารระดับหัว (แยกจากตารางรายเที่ยวด้านล่าง) — สรุปห้วงวันที่ + จำนวนเที่ยวของ Booking ที่เลือกจริง */
      description: `รายการขนส่งสินค้าห้วงระหว่างวันที่ ${shortDateLabel(dateFrom)} - ${shortDateLabel(dateTo)} จำนวน ${targetBookings.length} เที่ยว`,
      createdAt: issueDate,
    }
    Object.assign(invoice, resolveCustomerTaxSnapshot(customer))
    if (overrides?.customerAddress !== undefined) invoice.customerAddress = overrides.customerAddress
    if (overrides?.customerZipCode !== undefined) invoice.customerZipCode = overrides.customerZipCode
    if (overrides?.customerTaxId !== undefined) invoice.customerTaxId = overrides.customerTaxId
    if (overrides?.customerBranchName !== undefined) invoice.customerBranchName = overrides.customerBranchName
    Object.assign(invoice, resolveContactSnapshot(customer, overrides?.contactId))
    documents.value.unshift(invoice)
    /** ตารางรายการแบบราย 1 บรรทัดต่อ 1 เที่ยว (เหมือน createBillingFromBookings) ให้ตรงกับฟอร์แมตเอกสารจริงของบริษัท
     *  แต่ละบรรทัดต้องใส่ vatRate เองด้วย ไม่ใช่แค่ระดับเอกสาร — หน้าพิมพ์เอกสารแยกยอด "มูลค่าที่ไม่มี/ยกเว้นภาษี" กับ
     *  "มูลค่าที่คำนวณภาษี" จาก vatRate ของแต่ละบรรทัดโดยตรง (ดู InvoiceDocumentView.vue exemptAmount/taxableAmount) */
    addItemsToDocument(invoice.id, rows)
    targetBookings.forEach((b) => {
      b.taxInvoiceDocId = invoice.id
    })
    bookingStore.addLog('สร้างเอกสาร ' + invoice.number, { docId: invoice.id })
    return invoice
  }

  /** ออกใบแจ้งหนี้/ใบกำกับภาษีจากใบวางบิลที่รอวางบิลอยู่ — คู่กับ createInvoiceFromQuotation แต่ต้นทางเป็น BILLING ไม่ใช่ QUOTATION */
  function createInvoiceFromBilling(id: string, overrides?: QuotationConvertOverrides): SalesDocument | null {
    const doc = documents.value.find((d) => d.id === id && d.type === 'BILLING')
    if (!doc || doc.status !== 'BILLING_PENDING') return null
    const bookingStore = useBookingStore()
    /** ต้องหางานขนส่งทุกรายการของใบวางบิลนี้เจอครบก่อน ถ้าเจอไม่ครบ (เช่น bookingStore ยังโหลดจาก Firestore ไม่เสร็จ
     *  พอดีตอนกดปุ่ม) ต้องล้มเหลวไปเลย ไม่ใช่สร้างใบแจ้งหนี้สำเร็จแต่ข้าม taxInvoiceDocId เงียบๆ (จะกลายเป็นงานที่ถูกดึง
     *  ไปออกใบแจ้งหนี้แล้วจริง แต่ระบบไม่รู้ ถูกดึงไปออกซ้ำได้อีก) — เช็ค taxInvoiceDocId ของงานที่ผูกกับใบวางบิลนี้
     *  เป็นอิสระจาก billingNoteDocId (ดู createBillingFromBookings) กันไม่ให้งานที่ถูกดึงไปออกใบแจ้งหนี้รวมตรงจากงานขนส่ง
     *  ไปแล้ว (เส้นทางอื่น) ถูกแปลงซ้ำอีกทีจากใบวางบิลนี้ */
    const linkedBookings = doc.bookingIds.map((bid) => bookingStore.bookings.find((bk) => bk.id === bid))
    if (linkedBookings.some((b) => !b)) return null
    if (linkedBookings.some((b) => b!.taxInvoiceDocId)) return null
    const documentSettingsStore = useDocumentSettingsStore()
    const numbering = documentSettingsStore.settings.numbering.invoice
    const seq = nextFreeSequence(
      'TAX_INVOICE',
      numbering.prefix,
      bookingStore.documents.map((d) => d.number)
    )
    const { customer, reference, itemRows, amount, discountTotal, vatRate, vatAmount } = resolveConvertInputs(doc, overrides)
    const issueDate = new Date()
    const creditDays = overrides?.creditDays ?? doc.creditDays ?? 30
    const dueDate = new Date(issueDate)
    dueDate.setDate(dueDate.getDate() + creditDays)
    const salesCalcMode = documentSettingsStore.settings.calcMode.sales
    /** VAT/ส่วนลดคิดจาก itemRows เสมอผ่าน resolveConvertInputs (computeDocumentTotals) — ไม่ว่าจะ override รายการหรือไม่
     *  ก็ตาม: ไม่ override → itemRows คือรายการเดิมของใบวางบิลซึ่งแต่ละแถวมี vatRate ของตัวเองอยู่แล้ว (ไม่ว่าจะมาจาก
     *  booking หรือกรอกเอง) ผลรวมจึงตรงกับต้นทางเสมอโดยไม่ต้องมี Path พิเศษแยกจาก doc.vatAmount อีกต่อไป */
    const whtRate = salesCalcMode.wht === 'included' ? 0 : documentSettingsStore.settings.whtRate
    const whtAmount = Math.round(amount * whtRate) / 100
    const invoice: SalesDocument = {
      id: genId('sdoc'),
      type: 'TAX_INVOICE',
      number: generateDocNumber(numbering.prefix, seq, numbering.padding, issueDate),
      customer,
      status: 'DRAFT',
      date: issueDate,
      amount,
      discountTotal,
      bookingIds: doc.bookingIds,
      parentDocumentId: doc.id,
      creditDays,
      dueDate,
      reference,
      vatRate,
      vatAmount,
      whtRate,
      whtAmount,
      createdAt: issueDate,
    }
    /** doc (ใบวางบิลต้นทาง) อาจมี customerAddress/customerZipCode/customerTaxId/customerBranchName ติดมาอยู่แล้ว (ถ้า
     *  สร้างผ่านเส้นทางที่ snapshot ไว้ตั้งแต่ต้น) — ใช้ค่านั้นก่อนเสมอ ถ้าไม่มีค่อย fallback ไปดึงจาก CustomerRecord สด */
    const freshTaxSnapshot = resolveCustomerTaxSnapshot(customer)
    invoice.customerAddress = doc.customerAddress ?? freshTaxSnapshot.customerAddress
    invoice.customerZipCode = doc.customerZipCode ?? freshTaxSnapshot.customerZipCode
    invoice.customerTaxId = doc.customerTaxId ?? freshTaxSnapshot.customerTaxId
    invoice.customerBranchName = doc.customerBranchName ?? freshTaxSnapshot.customerBranchName
    Object.assign(invoice, resolveContactSnapshot(customer, doc.contactId))
    documents.value.unshift(invoice)
    addItemsToDocument(invoice.id, itemRows)
    doc.status = 'BILLED'
    doc.convertedToDocumentIds = [...(doc.convertedToDocumentIds || []), invoice.id]
    linkedBookings.forEach((b) => {
      b!.taxInvoiceDocId = invoice.id
    })
    bookingStore.addLog('สร้างเอกสาร ' + invoice.number, { docId: invoice.id })
    return invoice
  }

  /**
   * สร้างใบเสร็จรับเงินแบบรวมตรงจากงานขนส่งที่เลือก — คู่กับ createBillingFromBookings/createTaxInvoiceFromBookings แต่ตัดตรงไปที่
   * ใบเสร็จเลย (Booking → Receipt) ไม่ผ่านใบวางบิล/ใบแจ้งหนี้ก่อน — ใช้กับลูกค้าที่ไม่ต้องออกใบกำกับภาษี หรือกรณีรับเงินสดหน้างาน
   * สถานะเริ่มต้นเป็น PAID ทันที (ไม่ผ่าน DRAFT) เพราะถือว่าเก็บเงินแล้วจริงตอนกดสร้าง (เหมือน createReceiptManual) —
   * ใบเสร็จไม่ใช่ตัวกำหนดสถานะการชำระเงินของเอกสารอื่นอีกต่อไป (ดู recordTaxInvoicePayment ที่แยกออกมาต่างหากสำหรับใบแจ้งหนี้)
   * เงื่อนไขเดียวกับใบวางบิล: ต้องผ่าน POD Review แล้ว เช็คเฉพาะ receiptDocId ของตัวเอง เป็นอิสระจาก billingNoteDocId/taxInvoiceDocId
   * (งานที่อยู่ในใบวางบิลรวม/ใบแจ้งหนี้รวมแล้วยังรับเงินตรงจากงานขนส่งได้อีก ไม่ต้องผ่าน/แปลงจากเอกสารนั้นก่อน) ปิด receiptDocId
   * ทันทีกันไม่ให้ถูกดึงไปออกใบเสร็จซ้ำ
   */
  function createReceiptFromBookings(bookingIds: string[], overrides?: FromBookingsOverrides): SalesDocument | null {
    if (bookingIds.length === 0) return null
    const bookingStore = useBookingStore()
    const targetBookings = sortBookingsForDocumentMerge(bookingStore.bookings.filter((b) => bookingIds.includes(b.id)))
    if (targetBookings.length !== bookingIds.length) return null
    const sameCustomer = targetBookings.every((b) => b.customer === targetBookings[0].customer)
    const allPodApproved = targetBookings.every((b) => isBookingConfirmedForBilling(b))
    const allEligible = targetBookings.every((b) => b.status === 'DELIVERED' && !b.receiptDocId)
    if (!sameCustomer || !allEligible || !allPodApproved) return null

    const documentSettingsStore = useDocumentSettingsStore()
    const numbering = documentSettingsStore.settings.numbering.receipt
    const manualNumber = overrides?.number?.trim()
    if (manualNumber && !checkDocumentNumberReuseEligibility(manualNumber).eligible) return null
    const seq = nextFreeSequence('RECEIPT', numbering.prefix)
    const customer = overrides?.customer?.trim() || targetBookings[0].customer
    const reference = overrides?.reference ?? targetBookings.map(bookingReferenceDoc).join(', ')
    const dateFrom = targetBookings[0].shipDate || targetBookings[0].loadingDate || targetBookings[0].createdAt
    const dateTo = targetBookings[targetBookings.length - 1].shipDate || targetBookings[targetBookings.length - 1].loadingDate || targetBookings[targetBookings.length - 1].createdAt
    const rows = overrides?.items ?? billingRowsFromBookings(targetBookings)
    const { amount, discountTotal, vatRate, vatAmount, whtAmount } = computeDocumentTotals(rows)
    const now = new Date()
    const receipt: SalesDocument = {
      id: genId('sdoc'),
      type: 'RECEIPT',
      number: manualNumber || generateDocNumber(numbering.prefix, seq, numbering.padding, now),
      customer,
      /** เริ่มเป็น "รอเก็บเงิน" (DRAFT) เสมอ แม้แต่กรณีรับเงินสดหน้างานที่เดิมตั้ง PAID ทันทีตอนสร้าง — ตามข้อกำหนดใหม่
       *  ให้ทุกเส้นทางสร้างใบเสร็จเริ่มที่ "รอเก็บเงิน" เหมือนกันหมด ผู้ใช้กด "เก็บเงิน" (recordReceiptPayment) เป็นขั้น
       *  ถัดไปเสมอ ไม่ว่าจริงๆ จะได้เงินมาแล้วตอนไหนก็ตาม */
      status: 'DRAFT',
      date: now,
      amount,
      discountTotal,
      vatRate,
      vatAmount,
      whtAmount,
      bookingIds: targetBookings.map((b) => b.id),
      reference,
      description: `รายการขนส่งสินค้าห้วงระหว่างวันที่ ${shortDateLabel(dateFrom)} - ${shortDateLabel(dateTo)} จำนวน ${targetBookings.length} เที่ยว`,
      createdAt: now,
    }
    Object.assign(receipt, resolveCustomerTaxSnapshot(customer))
    if (overrides?.customerAddress !== undefined) receipt.customerAddress = overrides.customerAddress
    if (overrides?.customerZipCode !== undefined) receipt.customerZipCode = overrides.customerZipCode
    if (overrides?.customerTaxId !== undefined) receipt.customerTaxId = overrides.customerTaxId
    if (overrides?.customerBranchName !== undefined) receipt.customerBranchName = overrides.customerBranchName
    Object.assign(receipt, resolveContactSnapshot(customer, overrides?.contactId))
    documents.value.unshift(receipt)
    addItemsToDocument(receipt.id, rows)
    targetBookings.forEach((b) => {
      b.receiptDocId = receipt.id
    })
    bookingStore.addLog('สร้างเอกสาร ' + receipt.number, { docId: receipt.id })
    return receipt
  }

  /**
   * Migration/Backfill: ซ่อมใบวางบิลเดิมที่สร้างจากงานขนส่ง (bookingIds ไม่ว่าง) ก่อนที่ createBillingFromBookings จะเริ่มคำนวณ
   * ส่วนลด/VAT จาก booking ต้นทาง (ของเดิมมี amount แบบไม่หักส่วนลด/ไม่มี vatAmount เลย) — Trace กลับไปยัง Booking ต้นทางด้วย
   * bookingIds ที่มีอยู่แล้ว ใช้ Booking เป็น source of truth คำนวณด้วย logic เดียวกับ createBillingFromBookings เป๊ะ
   * (bookingBillingRow + computeRowDiscountBaht/computeRowAmount/computeRowVat) แล้วอัปเดตเฉพาะ amount/discountTotal/vatAmount/vatRate
   * ของเอกสารเดิม (คง id/number/bookingIds/sourceDocumentIds/parentDocumentId/convertedToDocumentIds ไว้ทั้งหมด ไม่สร้างเอกสารใหม่)
   * ใบวางบิลที่มี Tax Invoice/Receipt อ้างอิงต่อแล้ว จะไม่ถูกแก้ตามไปด้วย (เสี่ยงเกินไปถ้าเอกสารนั้นส่งลูกค้า/เก็บเงินไปแล้ว) —
   * แค่ตรวจสอบแล้วรายงานเป็น downstreamMismatches ให้ผู้ใช้ตัดสินใจเอง
   * (interface BillingVatBackfillTotals/Change/DownstreamMismatch/Report ย้ายไป module scope ด้านบนไฟล์แล้ว)
   */

  /** เทียบยอด "ที่ควรจะเป็น" (expected, จากใบวางบิลต้นทางหลังซิงก์) กับ "ที่เก็บอยู่จริง" (stored, ในเอกสารปลายทาง)
   *  ทีละ field คืน field ที่ไม่ตรงกันทั้งหมด (รวม grandTotal ที่คำนวณจาก amount+vatAmount) — ไม่คืนอะไรถ้ายอดตรงกันหมด */
  function diffBillingVatBackfillTotals(
    expected: BillingVatBackfillTotals,
    stored: BillingVatBackfillTotals
  ): { mismatchedFields: string[]; expected: BillingVatBackfillTotals & { grandTotal: number }; stored: BillingVatBackfillTotals & { grandTotal: number } } {
    const expectedGrandTotal = expected.amount + (expected.vatAmount || 0)
    const storedGrandTotal = stored.amount + (stored.vatAmount || 0)
    const mismatchedFields: string[] = []
    if (stored.amount !== expected.amount) mismatchedFields.push('amount')
    if ((stored.discountTotal || 0) !== (expected.discountTotal || 0)) mismatchedFields.push('discountTotal')
    if ((stored.vatAmount || 0) !== (expected.vatAmount || 0)) mismatchedFields.push('vatAmount')
    if ((stored.vatRate || 0) !== (expected.vatRate || 0)) mismatchedFields.push('vatRate')
    if (storedGrandTotal !== expectedGrandTotal) mismatchedFields.push('grandTotal')
    return {
      mismatchedFields,
      expected: { ...expected, grandTotal: expectedGrandTotal },
      stored: { ...stored, grandTotal: storedGrandTotal },
    }
  }

  function recalcBillingTotalsFromBookings(targetBookings: Booking[]): BillingVatBackfillTotals {
    const discountTotal = Math.round(targetBookings.reduce((sum, b) => sum + computeRowDiscountBaht(bookingBillingRow(b)), 0) * 100) / 100
    const amount = Math.round(targetBookings.reduce((sum, b) => sum + computeRowAmount(bookingBillingRow(b)), 0) * 100) / 100
    const vatAmount = Math.round(targetBookings.reduce((sum, b) => sum + computeRowVat(bookingBillingRow(b)), 0) * 100) / 100
    const vatRates = new Set(targetBookings.map((b) => b.vatRate || 0))
    const vatRate = vatRates.size === 1 ? targetBookings[0].vatRate : undefined
    return { amount, discountTotal, vatAmount, vatRate }
  }

  function backfillBillingVatFromBookings(): BillingVatBackfillReport {
    const bookingStore = useBookingStore()
    const candidates = documents.value.filter((d) => d.type === 'BILLING' && d.bookingIds.length > 0)
    const report: BillingVatBackfillReport = {
      notReady: false,
      totalCandidates: candidates.length,
      updated: 0,
      unchanged: 0,
      untraceable: [],
      changes: [],
      downstreamMismatches: [],
    }
    /** bookingStore โหลดจาก Firestore แบบ async แยกอิสระจาก salesDocumentsStore — ถ้าเพิ่งเข้าหน้านี้มาสดๆ (hard reload)
     *  แล้วกดปุ่มนี้ทันที bookings อาจยังว่างเปล่าอยู่ ทำให้ทุกใบดูเหมือน "trace ไม่ได้" ทั้งที่จริงๆ มี booking อยู่ครบ
     *  กันเข้าใจผิด: ถ้ามีใบวางบิลที่ผูก booking อยู่ (candidates > 0) แต่ bookingStore ว่างเปล่าสนิท ให้ถือว่ายังไม่พร้อม ไม่ตรวจ/ไม่แก้อะไรเลย */
    if (candidates.length > 0 && bookingStore.bookings.length === 0) {
      report.notReady = true
      return report
    }
    const changedBillingIds = new Set<string>()

    candidates.forEach((billing) => {
      const targetBookings = billing.bookingIds
        .map((id) => bookingStore.bookings.find((b) => b.id === id))
        .filter((b): b is Booking => !!b)
      if (targetBookings.length !== billing.bookingIds.length) {
        report.untraceable.push({ billingId: billing.id, billingNumber: billing.number, reason: 'หา Booking ต้นทางไม่ครบ (บางงานถูกลบไปแล้ว)' })
        return
      }
      const billingItems = itemsForDocument(billing.id)
      if (billingItems.length !== targetBookings.length) {
        report.untraceable.push({
          billingId: billing.id,
          billingNumber: billing.number,
          reason: 'จำนวนรายการในเอกสารไม่ตรงกับจำนวนงานขนส่ง ข้ามไปเพื่อความปลอดภัย (ไม่แก้ไข)',
        })
        return
      }

      const before: BillingVatBackfillTotals = {
        amount: billing.amount,
        discountTotal: billing.discountTotal,
        vatAmount: billing.vatAmount,
        vatRate: billing.vatRate,
      }
      const after = recalcBillingTotalsFromBookings(targetBookings)
      const changed =
        before.amount !== after.amount ||
        (before.discountTotal || 0) !== (after.discountTotal || 0) ||
        before.vatAmount !== after.vatAmount ||
        before.vatRate !== after.vatRate

      if (!changed) {
        report.unchanged++
        return
      }

      billing.amount = after.amount
      billing.discountTotal = after.discountTotal
      billing.vatAmount = after.vatAmount
      billing.vatRate = after.vatRate
      targetBookings.forEach((b, idx) => {
        const row = bookingBillingRow(b)
        const item = billingItems[idx]
        item.amount = computeRowAmount(row)
        item.discountMode = row.discountMode
        item.discountPercent = row.discountPercent
        item.discountAmount = row.discountAmount
        item.vatRate = row.vatRate
      })
      changedBillingIds.add(billing.id)
      report.updated++
      report.changes.push({ billingId: billing.id, billingNumber: billing.number, customer: billing.customer, before, after })
    })

    /** ตรวจสอบเอกสารปลายทาง (Tax Invoice/Receipt) ที่อ้างอิงใบวางบิลที่เพิ่งแก้ไป — อ่านอย่างเดียว ไม่มีการ assign ค่าใดๆ
     *  ลงในเอกสารปลายทางเลยในบล็อกนี้ (เทียบเลขแล้วแค่ push เข้า report) แค่รายงานให้ผู้ใช้ตัดสินใจเอง */
    changedBillingIds.forEach((billingId) => {
      const billing = documents.value.find((d) => d.id === billingId)!
      const expected: BillingVatBackfillTotals = { amount: billing.amount, discountTotal: billing.discountTotal, vatAmount: billing.vatAmount, vatRate: billing.vatRate }
      const invoiceChild = documents.value.find((d) => d.type === 'TAX_INVOICE' && d.parentDocumentId === billingId)
      if (invoiceChild) {
        const stored: BillingVatBackfillTotals = {
          amount: invoiceChild.amount,
          discountTotal: invoiceChild.discountTotal,
          vatAmount: invoiceChild.vatAmount,
          vatRate: invoiceChild.vatRate,
        }
        const diff = diffBillingVatBackfillTotals(expected, stored)
        if (diff.mismatchedFields.length > 0) {
          report.downstreamMismatches.push({
            billingId,
            billingNumber: billing.number,
            downstreamType: 'TAX_INVOICE',
            downstreamId: invoiceChild.id,
            downstreamNumber: invoiceChild.number,
            expected: diff.expected,
            stored: diff.stored,
            mismatchedFields: diff.mismatchedFields,
          })
        }
      }
    })
    documents.value
      .filter((d) => d.type === 'RECEIPT' && (d.sourceDocumentIds || []).some((sid) => changedBillingIds.has(sid)))
      .forEach((receipt) => {
        const sourceDocs = documents.value.filter((d) => (receipt.sourceDocumentIds || []).includes(d.id))
        const expectedTotals = buildReceiptTotalsFromSourceDocs(sourceDocs)
        const expected: BillingVatBackfillTotals = { amount: expectedTotals.amount, discountTotal: expectedTotals.discountTotal, vatAmount: expectedTotals.vatAmount, vatRate: expectedTotals.vatRate }
        const stored: BillingVatBackfillTotals = { amount: receipt.amount, discountTotal: receipt.discountTotal, vatAmount: receipt.vatAmount, vatRate: receipt.vatRate }
        const diff = diffBillingVatBackfillTotals(expected, stored)
        if (diff.mismatchedFields.length > 0) {
          const sourceBilling = sourceDocs.find((d) => changedBillingIds.has(d.id))!
          report.downstreamMismatches.push({
            billingId: sourceBilling.id,
            billingNumber: sourceBilling.number,
            downstreamType: 'RECEIPT',
            downstreamId: receipt.id,
            downstreamNumber: receipt.number,
            expected: diff.expected,
            stored: diff.stored,
            mismatchedFields: diff.mismatchedFields,
          })
        }
      })

    return report
  }

  /** ประเภทเอกสารขาย -> key ของ documentSettingsStore.settings.numbering ที่ตรงกัน (ใช้หา prefix ของแต่ละประเภท) —
   *  ตั้งใจไม่รวม wht เพราะ WHTCertificate เป็นคนละ collection ไม่ได้อยู่ใน salesDocuments/numberRegistry เลย */
  const salesDocTypeNumberingKey: Record<SalesDocumentType, 'quotation' | 'salesOrder' | 'billingList' | 'invoice' | 'receipt' | 'cashSale' | 'purchaseOrder'> = {
    QUOTATION: 'quotation',
    SALES_ORDER: 'salesOrder',
    BILLING: 'billingList',
    TAX_INVOICE: 'invoice',
    RECEIPT: 'receipt',
    CASH_SALE: 'cashSale',
    PURCHASE_ORDER: 'purchaseOrder',
  }

  /**
   * ตรวจสอบความสอดคล้องของ numberRegistry เทียบกับ salesDocuments ปัจจุบัน (Phase 1 Step 1 ของแผนแก้บัค "วางบิลรวมไม่ได้")
   * — อ่านอย่างเดียว ไม่แก้ไขอะไรเลย ใช้ดูก่อนตัดสินใจว่าจะสลับ BillingFormView/TaxInvoiceFormView ไปใช้
   * numberRegistry.peekNextSequence ตามแบบ ReceiptFormView.vue ได้อย่างปลอดภัยหรือยัง (ดู DocumentNumberingView.vue)
   *
   * DEPRECATED (กติกาใหม่): เลิกใช้ numberRegistry เป็นแหล่งความจริงของเลขที่เอกสารแล้ว (ดู nextFreeSequence/
   * peekNextDocumentNumber ด้านบน — สแกน documents.value หาเลขว่างสดๆ ทุกครั้งแทน) เครื่องมือนี้กับ
   * backfillDocumentNumberRegistry() ด้านล่างจึงไม่มีผลต่อการออกเลขที่เอกสารอีกต่อไป เหลือไว้เป็นเครื่องมือ diagnostic
   * เดิมเฉยๆ (ไม่ลบเพราะยังมี DocumentNumberingView.vue เรียกใช้อยู่) ไม่ต้องพึ่งพาผลลัพธ์จากฟังก์ชันนี้ในการตัดสินใจใดๆ
   * เกี่ยวกับเลขที่เอกสารอีกแล้ว
   */
  function checkDocumentNumberRegistryConsistency(): DocumentNumberRegistryConsistencyReport {
    const numberRegistry = useDocumentNumberRegistryStore()
    /** numberRegistry โหลดจาก Firestore แบบ async (useFirestoreSettings) — ถ้าหน้านี้เพิ่งเปิดมาสดๆ แล้วกด "ตรวจสอบ"
     *  ทันทีก่อนโหลดเสร็จ จะเห็น usedNumbers/sequences เป็นค่า default ว่างเปล่าทั้งที่จริงมีข้อมูลอยู่แล้ว
     *  (เคยเป็นปัญหาเดียวกับ previewNumber ของ ReceiptFormView.vue — ดู numberManuallyEdited comment ที่นั่น) */
    if (loading.value || numberRegistry.loading) return { notReady: true, perType: [] }
    const documentSettingsStore = useDocumentSettingsStore()
    const usedNumbers = numberRegistry.usedNumbersSnapshot()
    const perType = (Object.keys(salesDocTypeNumberingKey) as SalesDocumentType[]).map((type) => {
      const prefix = documentSettingsStore.settings.numbering[salesDocTypeNumberingKey[type]].prefix
      const liveDocs = documents.value.filter((d) => d.type === type)
      const missingFromUsedNumbers = liveDocs.filter((d) => !numberRegistry.isNumberUsed(d.number)).map((d) => d.number)
      /** จำนวนเลขที่เคย register ไว้แล้วของ prefix นี้ (รวมทั้งที่ยังมีชีวิตอยู่และที่ถูกลบไปแล้ว "เท่าที่เคย register จริง")
       *  ใช้ prefix แทน type เพราะ usedNumbers เป็น map แบนไม่มี field type ของตัวเอง — ในทางปฏิบัติ prefix แต่ละ
       *  ประเภทไม่ซ้ำกันอยู่แล้ว (ดู documentSettings.ts defaultSettings) จึงกรองด้วย prefix ได้ตรงประเภทแน่นอน */
      const registeredCountForPrefix = Object.keys(usedNumbers).filter((n) => n.startsWith(prefix)).length
      return {
        type,
        prefix,
        liveCount: liveDocs.length,
        missingFromUsedNumbers,
        currentSequenceValue: numberRegistry.sequenceValue(type),
        recommendedMinSequence: Math.max(liveDocs.length, registeredCountForPrefix),
      }
    })
    return { notReady: false, perType }
  }

  /**
   * Backfill numberRegistry จากเอกสารที่ยังมีชีวิตอยู่จริงตอนนี้ — (1) register เลขที่เอกสารที่ยังไม่เคยถูกจดไว้
   * (2) ดัน sequences[type] ขึ้นให้ไม่ต่ำกว่าจำนวนที่ปลอดภัย ไม่มีการลดค่าใดๆ ลง ไม่มีการลบ/แก้เอกสารใน salesDocuments เลย
   * แตะแค่ numberRegistry เท่านั้น — ตาม Phase 1 Step 1 (ต้องรันจริงบน Production ผ่านหน้านี้เท่านั้น ไม่ใช่ script ภายนอก)
   * ข้อจำกัดที่ทราบ: เอกสารเก่าก่อนมี numberRegistry ที่ถูกลบไปแล้วก่อนหน้านี้ ไม่มีทาง recover เลขนั้นมา register ได้อีก
   * (ไม่มีร่องรอยเหลืออยู่เลยหลังลบ) — Backfill นี้ปิดช่องว่างได้แค่สำหรับเอกสารที่ยังมีชีวิตอยู่ ณ ตอนรันเท่านั้น
   */
  function backfillDocumentNumberRegistry(): DocumentNumberRegistryConsistencyReport {
    const before = checkDocumentNumberRegistryConsistency()
    if (before.notReady) return before
    const numberRegistry = useDocumentNumberRegistryStore()
    before.perType.forEach((t) => {
      t.missingFromUsedNumbers.forEach((n) => numberRegistry.registerNumber(n))
      numberRegistry.ensureMinSequence(t.type, t.recommendedMinSequence)
    })
    return checkDocumentNumberRegistryConsistency()
  }

  /** ข้อมูลผู้ทำรายการปัจจุบัน — snapshot ค่า ณ ตอนเขียน audit (ไม่ผูก live กับ authStore) ตาม pattern เดียวกับ
   *  contactName/customerAddress ที่ snapshot ไว้บน SalesDocument เอง — ถ้า user ถูกเปลี่ยนชื่อ/role/ลบบัญชีภายหลัง
   *  ประวัติเก่าต้องยังอ่านค่า ณ ตอนเกิดรายการได้ถูกต้องเสมอ */
  function currentActor(): { actorUserId: string; actorName: string; actorRole: string } {
    const authStore = useAuthStore()
    return {
      actorUserId: authStore.currentUser?.id || '',
      actorName: authStore.userName,
      actorRole: authStore.role || '',
    }
  }

  /** บันทึก audit DELETE ตอนยกเลิก/ลบเอกสารขาย (Phase 4) — ใช้ร่วมกันทั้ง cancelBillingNote/deleteBillingNote/
   *  cancelTaxInvoice/deleteTaxInvoice ไม่เปลี่ยน cascade/guard เดิมของฟังก์ชันเหล่านั้นแม้แต่บรรทัดเดียว แค่เพิ่ม
   *  observability call ไว้ท้ายสุด (เหมือน bookingStore.addLog ที่มีอยู่แล้ว) — เอกสารนี้จะถูกลบจริงจาก
   *  /salesDocuments ต่อจากนี้ (hard delete เดิมไม่เปลี่ยน) แต่ยัง "ค้นเจอได้" ผ่าน Audit Log entry นี้ตลอดไป */
  function recordDeleteAudit(doc: SalesDocument) {
    const auditLogStore = useAuditLogStore()
    auditLogStore
      .record({
        documentId: doc.id,
        documentNo: doc.number,
        documentType: doc.type,
        action: 'DELETE',
        ...currentActor(),
      })
      .catch((err: any) => {
        error.value = err?.message || 'บันทึกประวัติเอกสาร (Audit Log) ไป Firestore ไม่สำเร็จ'
      })
  }

  /**
   * ตรวจสอบว่าเลขที่เอกสารนี้ใช้ได้ไหม (กติกาใหม่จาก PM — แทนที่ Phase 4 เดิมทั้งหมด)
   * แกนกฎ: "Document Number ต้องไม่ซ้ำกันเฉพาะ Active Documents" / "Document ID ต้องไม่ซ้ำกันตลอดกาล"
   * เรียกก่อนสร้าง/แก้ไขเอกสารทุกครั้งที่ผู้ใช้พิมพ์เลขที่เอกสารเอง — ดู createBillingManual/createTaxInvoiceManual/
   * updateBillingManual/updateTaxInvoiceManual
   * CREATE: 1. มี Active Document ใช้เลขนี้อยู่ไหม -> มี = BLOCK, ไม่มี = ALLOW แล้วสร้าง Document ID ใหม่เสมอ
   * UPDATE: เลขเดิมของตัวเอง -> ALLOW เสมอ (ไม่ผ่านฟังก์ชันนี้เลย ดู manualNumber !== doc.number ที่ call site),
   *         เลขที่จะเปลี่ยนไปมี Active ของเอกสารอื่นถืออยู่ -> BLOCK, ไม่มี Active -> ALLOW คง Document ID เดิมเสมอ
   * ไม่เช็คว่าเลขนี้ "เคยมี" มาก่อนหรือไม่ และไม่ใช้ numberRegistry.isNumberUsed() ในการตัดสินใจนี้เลย ตามที่ PM ระบุ
   * ตรงๆ — ประวัติการเคยใช้ไม่ใช่เงื่อนไข BLOCK อีกต่อไป (ไม่มีการตรวจ dangling reference ของ Document ID เก่าด้วย
   * เพราะกติกาใหม่ไม่ต้องพึ่งประวัติเลย)
   * ไม่แก้ relationship/reference ใดๆ เองในฟังก์ชันนี้เลย (อ่านอย่างเดียว)
   */
  function checkDocumentNumberReuseEligibility(number: string): DocumentNumberReuseCheck {
    const trimmed = number.trim()
    if (!trimmed) return { eligible: false, reason: 'กรุณากรอกเลขที่เอกสาร' }

    const liveDoc = documents.value.find((d) => d.number === trimmed)
    if (liveDoc) {
      return {
        eligible: false,
        reason: `เลขที่เอกสาร ${trimmed} กำลังถูกใช้งานอยู่โดยเอกสารที่ยังมีชีวิตอยู่ (Document ID: ${liveDoc.id}) ไม่สามารถใช้ซ้ำได้`,
        previousDocumentId: liveDoc.id,
      }
    }

    /** ไม่มี Active Document ถือเลขนี้แล้ว -> ALLOW ทันที (ไม่ต้องเช็คประวัติ) previousDocumentId ด้านล่างเป็นแค่
     *  ข้อมูลประกอบสำหรับ Audit Log เท่านั้น (แยกป้าย CREATE vs REUSE_DOCUMENT_NUMBER) ไม่มีผลต่อ ALLOW/BLOCK แต่อย่างใด */
    const auditLogStore = useAuditLogStore()
    const lastEntry = auditLogStore.findLatestByDocumentNumber(trimmed)
    return { eligible: true, previousDocumentId: lastEntry?.documentId }
  }

  /** ยกเลิกใบวางบิลที่ยังไม่ออกใบแจ้งหนี้ — คืนสถานะงานขนส่งที่ผูกอยู่กลับเป็นว่าง (billingNoteDocId) แล้วลบเอกสารทิ้ง
   *  ไม่แตะ taxInvoiceDocId/receiptDocId ของงานเดียวกัน (เป็นอิสระต่อกัน) */
  function cancelBillingNote(id: string) {
    const doc = documents.value.find((d) => d.id === id && d.type === 'BILLING')
    if (!doc || doc.status !== 'BILLING_PENDING') return false
    if (doc.bookingIds.length) {
      const bookingStore = useBookingStore()
      doc.bookingIds.forEach((bid) => {
        const b = bookingStore.bookings.find((bk) => bk.id === bid)
        if (b && b.billingNoteDocId === id) b.billingNoteDocId = undefined
      })
    }
    documents.value = documents.value.filter((d) => d.id !== id)
    items.value = items.value.filter((i) => i.documentId !== id)
    recordDeleteAudit(doc)
    return true
  }

  /** ส่งใบแจ้งหนี้/ใบกำกับภาษีให้ลูกค้า — ไม่ผูกกับการชำระเงิน (เก็บเงินจริงผ่านใบเสร็จรับเงินเท่านั้น) */
  function sendInvoice(id: string) {
    const doc = documents.value.find((d) => d.id === id && d.type === 'TAX_INVOICE')
    if (!doc || doc.status !== 'DRAFT') return
    doc.status = 'SENT'
  }

  /** Reset ใบแจ้งหนี้/ใบกำกับภาษีที่ส่งแล้วกลับเป็นร่าง — บล็อกถ้าชำระเงินแล้ว (recordTaxInvoicePayment) หรือมีใบเสร็จรับเงินออกจากใบนี้แล้ว (จะทำให้ใบเสร็จลอยไม่มีต้นทาง) */
  function resetTaxInvoice(id: string): { ok: boolean; message?: string } {
    const doc = documents.value.find((d) => d.id === id && d.type === 'TAX_INVOICE')
    if (!doc) return { ok: false, message: 'ไม่พบเอกสาร' }
    if (doc.status === 'DRAFT') return { ok: false, message: 'เอกสารนี้อยู่สถานะร่างอยู่แล้ว' }
    if (doc.status === 'PAID') return { ok: false, message: `ไม่สามารถ Reset ได้ เนื่องจากใบแจ้งหนี้ ${doc.number} ชำระเงินแล้ว` }
    const hasReceipt = documents.value.some((d) => d.type === 'RECEIPT' && (d.sourceDocumentIds || []).includes(id))
    if (hasReceipt) return { ok: false, message: `ไม่สามารถ Reset ได้ เนื่องจากมีใบเสร็จรับเงินที่ออกจากใบแจ้งหนี้ ${doc.number} แล้ว` }
    doc.status = 'DRAFT'
    useBookingStore().addLog(`Reset สถานะ ${doc.number} กลับเป็นร่าง`, { docId: doc.id })
    return { ok: true }
  }

  /** บันทึกการชำระเงินของใบแจ้งหนี้/ใบกำกับภาษีโดยตรง — กลไกเดียวที่เปลี่ยนสถานะใบแจ้งหนี้เป็น "ชำระแล้ว" (แยกออกจากใบเสร็จรับเงิน
   * โดยเจตนา: ใบเสร็จเป็นแค่เอกสารพิมพ์ยืนยัน ไม่ใช่ตัวกำหนดสถานะการชำระเงินอีกต่อไป — ทำได้ทั้งตอนยังร่างอยู่หรือส่งลูกค้าไปแล้ว) */
  function recordTaxInvoicePayment(
    id: string,
    payment: { paidDate?: Date; whtAmount?: number; paymentMethod?: string; paymentBankName?: string; paymentReference?: string; note?: string }
  ): SalesDocument | null {
    const doc = documents.value.find((d) => d.id === id && d.type === 'TAX_INVOICE')
    if (!doc || doc.status === 'PAID') return null
    doc.status = 'PAID'
    doc.paidDate = payment.paidDate || new Date()
    if (payment.whtAmount !== undefined) doc.whtAmount = payment.whtAmount
    doc.paymentMethod = payment.paymentMethod
    doc.paymentBankName = payment.paymentBankName
    doc.paymentReference = payment.paymentReference
    doc.note = payment.note
    useBookingStore().addLog(`บันทึกรับชำระ ${doc.number}`, { docId: doc.id })
    return doc
  }

  /**
   * ทำเครื่องหมายใบวางบิลว่า "วางบิลแล้ว" ด้วยตนเอง (BILLING_PENDING → BILLED) — เปลี่ยนแค่สถานะของเอกสารนี้เอง
   * ไม่แตะ bookingIds/booking.billingNoteDocId หรือสร้างเอกสารปลายทางใดๆ (คนละเรื่องกับการสร้างใบแจ้งหนี้/ใบเสร็จ
   * ซึ่งเป็นคนละ Action — ดู CREATE_INVOICE/CREATE_RECEIPT_DIRECT ใน BillingListView.vue) ปกติสถานะนี้จะเปลี่ยนเองอัตโนมัติ
   * เมื่องานขนส่งทุกรายการถูก claim ครบผ่านการออกเอกสารถัดไป — ฟังก์ชันนี้เพิ่มมาให้กดยืนยันได้เองตรงๆ ด้วยในกรณีที่ต้องการ
   * ปิดสถานะใบวางบิลโดยไม่รอให้ระบบ claim งานขนส่งให้ครบ
   */
  function markBillingBilled(id: string): { ok: boolean; message?: string } {
    const doc = documents.value.find((d) => d.id === id && d.type === 'BILLING')
    if (!doc) return { ok: false, message: 'ไม่พบเอกสาร' }
    if (doc.status !== 'BILLING_PENDING') return { ok: false, message: 'เอกสารนี้ไม่ได้อยู่สถานะรอวางบิล' }
    doc.status = 'BILLED'
    useBookingStore().addLog('ทำเครื่องหมายวางบิลแล้ว ' + doc.number, { docId: id })
    return { ok: true }
  }

  /**
   * Reset ใบวางบิลที่ออกใบแจ้งหนี้ไปแล้วกลับเป็น "รอวางบิล" — ทำได้เฉพาะกรณีใบแจ้งหนี้ลูกยังเป็นร่าง (ยังไม่ส่ง/ยังไม่มีใบเสร็จ)
   * ใช้ cancelTaxInvoice ตัวเดียวกับปุ่มยกเลิกใบแจ้งหนี้ ซึ่งลบใบแจ้งหนี้ทิ้งและคืนสถานะใบวางบิลต้นทางเป็น BILLING_PENDING ให้อัตโนมัติอยู่แล้ว
   */
  function resetBillingNote(id: string): { ok: boolean; message?: string } {
    const doc = documents.value.find((d) => d.id === id && d.type === 'BILLING')
    if (!doc) return { ok: false, message: 'ไม่พบเอกสาร' }
    if (doc.status !== 'BILLED') return { ok: false, message: 'เอกสารนี้อยู่สถานะรอวางบิลอยู่แล้ว' }
    /** ไม่มีเอกสารปลายทางเลย = ถูกทำเครื่องหมาย "วางบิลแล้ว" ด้วยตนเอง (ดู markBillingBilled) ไม่ได้แปลงเป็นใบแจ้งหนี้จริง —
     *  Reset กรณีนี้แค่คืนสถานะตรงๆ ไม่ต้องยุ่งกับ cancelTaxInvoice */
    if (!(doc.convertedToDocumentIds || []).length) {
      doc.status = 'BILLING_PENDING'
      return { ok: true }
    }
    const childId = (doc.convertedToDocumentIds || [])[0]
    const childDoc = childId ? documents.value.find((d) => d.id === childId) : undefined
    /** ใบวางบิลนี้อาจถูกแปลงเป็นใบแจ้งหนี้ (ทางเดิม) หรือถูกอ้างอิงตรงจากใบเสร็จ (ทางใหม่ createReceiptFromBillingNotes) ก็ได้ — Reset ผ่านปุ่มนี้รองรับแค่ทางแรก ทางที่สองต้องยกเลิกที่ใบเสร็จแทน (cancelReceipt คืนสถานะให้อัตโนมัติอยู่แล้ว) */
    if (childDoc?.type === 'RECEIPT') {
      return { ok: false, message: `ไม่สามารถ Reset ได้ เนื่องจากใบวางบิลนี้ถูกอ้างอิงตรงจากใบเสร็จรับเงิน ${childDoc.number} — ให้ยกเลิกใบเสร็จนั้นแทน` }
    }
    const child = childDoc?.type === 'TAX_INVOICE' ? childDoc : undefined
    if (!child) return { ok: false, message: 'ไม่พบใบแจ้งหนี้ที่ผูกอยู่ ไม่สามารถ Reset ได้' }
    if (child.status !== 'DRAFT') {
      return { ok: false, message: `ไม่สามารถ Reset ได้ เนื่องจากใบแจ้งหนี้ ${child.number} ถูกส่งให้ลูกค้าแล้วหรือชำระเงินแล้ว` }
    }
    const hasReceipt = documents.value.some((d) => d.type === 'RECEIPT' && (d.sourceDocumentIds || []).includes(child.id))
    if (hasReceipt) {
      return { ok: false, message: `ไม่สามารถ Reset ได้ เนื่องจากมีใบเสร็จรับเงินที่ออกจากใบแจ้งหนี้ ${child.number} แล้ว` }
    }
    cancelTaxInvoice(child.id)
    return { ok: true }
  }

  /** ยกเลิกใบแจ้งหนี้/ใบกำกับภาษีที่ยังไม่ส่ง (DRAFT) — คืนสถานะงานขนส่งที่ผูกอยู่กลับเป็นว่าง (taxInvoiceDocId), คืนสถานะใบวางบิลต้นทาง
   *  (ถ้ามี — เฉพาะกรณีสร้างผ่านเส้นทางแปลงเดิม createInvoiceFromBilling) กลับเป็นรอออกใบแจ้งหนี้ แล้วลบเอกสารทิ้ง
   *  ไม่แตะ billingNoteDocId/receiptDocId ของงานเดียวกัน (เป็นอิสระต่อกัน) — ตั้งแต่สร้างใบเสร็จได้จากใบแจ้งหนี้สถานะร่างแล้ว
   *  (ดู isSourceDocEligible) ต้องเช็คก่อนว่ามีใบเสร็จอ้างอิงใบแจ้งหนี้นี้อยู่หรือยัง ไม่งั้นใบเสร็จนั้นจะลอยไม่มีต้นทาง
   *  (เหมือน resetTaxInvoice ที่เช็คแบบเดียวกันอยู่แล้วสำหรับสถานะอื่น) */
  function cancelTaxInvoice(id: string) {
    const doc = documents.value.find((d) => d.id === id && d.type === 'TAX_INVOICE')
    if (!doc || doc.status !== 'DRAFT') return false
    if (sourceDocsClaimedByOtherReceipts([id]).length > 0) return false
    // ปลดทุกงานที่ผูกกับใบนี้ (ไม่ใช่แค่ doc.bookingIds) — กันงานค้างสถานะ "ออกใบแจ้งหนี้แล้ว" ทั้งที่ใบถูกลบไปแล้ว
    useBookingStore().bookings.forEach((b) => {
      if (b.taxInvoiceDocId === id) b.taxInvoiceDocId = undefined
    })
    if (doc.parentDocumentId) {
      const parent = documents.value.find((d) => d.id === doc.parentDocumentId && d.type === 'BILLING')
      if (parent) {
        parent.convertedToDocumentIds = (parent.convertedToDocumentIds || []).filter((cid) => cid !== doc.id)
        if (parent.status === 'BILLED' && parent.convertedToDocumentIds.length === 0) parent.status = 'BILLING_PENDING'
      }
    }
    documents.value = documents.value.filter((d) => d.id !== id)
    items.value = items.value.filter((i) => i.documentId !== id)
    recordDeleteAudit(doc)
    return true
  }

  /** เอกสาร (ใบแจ้งหนี้หรือใบวางบิล) ที่ id นี้ถูกอ้างอิงไว้แล้วในใบเสร็จรับเงินใบอื่น (ที่ยังไม่ถูกยกเลิก) หรือยัง — กันสร้าง/แก้ไขใบเสร็จให้ไปอ้างอิงเอกสารต้นทางซ้ำกับใบเสร็จอื่น ใช้ร่วมกันทั้งสองเส้นทาง (Tax Invoice/Billing Note) เพราะ sourceDocumentIds เก็บ id แบบไม่ผูกชนิดอยู่แล้ว
   *  excludeReceiptId ใช้ตอนแก้ไขใบเสร็จเดิม เพื่อไม่ให้เอกสารตัวเองมานับชนกับตัวเอง */
  function sourceDocsClaimedByOtherReceipts(sourceIds: string[], excludeReceiptId?: string): string[] {
    const claimed = new Set<string>()
    documents.value.forEach((d) => {
      if (d.type !== 'RECEIPT' || d.id === excludeReceiptId) return
      ;(d.sourceDocumentIds || []).forEach((sid) => {
        if (sourceIds.includes(sid)) claimed.add(sid)
      })
    })
    return [...claimed]
  }

  /**
   * รวมยอด/ภาษี/ส่วนลด/หัก ณ ที่จ่าย จากเอกสารต้นทางตรงๆ (ไม่คำนวณ VAT%/ส่วนลด% ใหม่เอง) เพื่อให้ใบเสร็จสะท้อนตัวเลขที่
   * เอกสารต้นทางคำนวณไว้แล้วเป๊ะ — ใช้ร่วมกันทั้งเส้นทาง Tax Invoice และ Billing Note ตรงๆ (createReceiptFromSourceDocs/updateReceiptFromSourceDocs)
   * ใบวางบิลที่สร้างจากงานขนส่งโดยตรง (createBillingFromBookings) มักไม่มี vatAmount/whtAmount/dueDate เลย (ไม่ได้ตั้งใจละไว้ ตัวฟังก์ชันนั้นไม่ได้คำนวณภาษีในชั้นนี้) จึงต้องเตือนแทนการเดาเป็น 0 เงียบๆ
   */
  function buildReceiptTotalsFromSourceDocs(targetDocs: SalesDocument[]) {
    const amount = targetDocs.reduce((sum, d) => sum + d.amount, 0)
    const discountTotal = targetDocs.reduce((sum, d) => sum + (d.discountTotal || 0), 0)
    const vatAmount = targetDocs.reduce((sum, d) => sum + (d.vatAmount || 0), 0)
    const whtAmount = targetDocs.reduce((sum, d) => sum + (d.whtAmount || 0), 0)
    /** vatRate เก็บไว้แค่ใช้แสดงผล (เช่น "ภาษีมูลค่าเพิ่ม 7%") — ถ้าเอกสารต้นทางทุกใบใช้อัตราเดียวกันก็ใช้อัตรานั้น ถ้าผสมหลายอัตรา (รวมหลายใบ) ไม่มีอัตราเดียวที่ถูกต้อง ปล่อยว่างไว้ */
    const vatRates = new Set(targetDocs.map((d) => d.vatRate || 0))
    const vatRate = vatRates.size === 1 ? targetDocs[0].vatRate : undefined
    const bookingIds = [...new Set(targetDocs.flatMap((d) => d.bookingIds))]
    const warnings: string[] = []
    targetDocs.forEach((d) => {
      const label = d.type === 'BILLING' ? 'ใบวางบิล' : 'ใบแจ้งหนี้'
      if (d.dueDate === undefined) warnings.push(`${label} ${d.number} ไม่มีวันครบกำหนด`)
      if (d.vatAmount === undefined && d.whtAmount === undefined) warnings.push(`${label} ${d.number} ไม่มีข้อมูลภาษี/หัก ณ ที่จ่าย — ตรวจสอบยอดก่อนเก็บเงินจริง`)
    })
    return { amount, discountTotal, vatRate, vatAmount, whtAmount, bookingIds, warnings }
  }

  /**
   * แตกรายการใบเสร็จเป็นราย 1 บรรทัดต่อ 1 เที่ยว (ไม่ใช่ 1 บรรทัดต่อ 1 เอกสารต้นทางแบบเดิม) โดยคัดลอกรายการจริงของ
   * เอกสารต้นทาง (Billing/Tax Invoice) มาตรงๆ ผ่าน itemsForDocument — รายการที่มี shipDate/plate/referenceDoc/
   * deliveryNo อยู่แล้ว (สร้างจากงานขนส่งโดยตรง) จะติดมาด้วยเป๊ะ ทำให้ใบเสร็จใช้ตารางรายเที่ยวแบบเดียวกับใบวางบิลได้จริง
   * (ไม่ใช่แค่โครงสร้างโค้ดรองรับเฉยๆ) — ยอดรวม/VAT/ส่วนลด/หัก ณ ที่จ่ายระดับเอกสารยังคงคำนวณจาก buildReceiptTotalsFromSourceDocs
   * เหมือนเดิมทุกประการ (อิงจากฟิลด์ระดับเอกสารของต้นทาง ไม่ได้อิงจากผลรวมรายการพวกนี้) ไม่กระทบกัน
   * เอกสารต้นทางที่ไม่มีรายการเลย (กรณีข้อมูลผิดปกติ) fallback เป็นบรรทัดสรุป 1 บรรทัดแบบเดิม กันใบเสร็จว่างเปล่า
   */
  function receiptItemRowsFromSourceDocs(targetDocs: SalesDocument[]): Array<Omit<SalesDocumentItem, 'id' | 'documentId' | 'sortOrder'>> {
    return targetDocs.flatMap((d) => {
      const sourceItems = itemsForDocument(d.id)
      if (sourceItems.length === 0) {
        return [
          {
            description: `${d.type === 'BILLING' ? 'ใบวางบิล' : 'ใบแจ้งหนี้'} ${d.number}`,
            qty: 1,
            unit: 'รายการ',
            unitPrice: d.amount,
            amount: d.amount,
            vatRate: d.amount ? Math.round(((d.vatAmount || 0) / d.amount) * 10000) / 100 : 0,
            whtRate: d.amount ? Math.round(((d.whtAmount || 0) / d.amount) * 10000) / 100 : 0,
          },
        ]
      }
      return sourceItems.map(({ id, documentId, sortOrder, ...rest }) => rest)
    })
  }

  /** เอกสารสถานะ "ใช้อ้างอิงสร้างใบเสร็จได้" ตามชนิด — ใบแจ้งหนี้สร้างใบเสร็จได้ตั้งแต่สถานะร่าง ไม่ต้องรอเปลี่ยนสถานะก่อน
   *  (ใบเสร็จเป็นแค่เอกสารพิมพ์ยืนยันการรับเงินที่เกิดขึ้นจริง ไม่ใช่ตัวกำหนด/ผูกกับสถานะของใบแจ้งหนี้ ดู recordTaxInvoicePayment
   *  ซึ่งเป็นกลไกแยกต่างหากที่เปลี่ยนสถานะใบแจ้งหนี้เป็น PAID) เงื่อนไขเดียวที่ยังกันคือ sourceDocsClaimedByOtherReceipts
   *  (กันสร้างใบเสร็จซ้ำจากใบแจ้งหนี้ใบเดียวกัน) — ส่วนใบวางบิลคือยังไม่ถูกแปลงไปเป็นใบแจ้งหนี้/ใบเสร็จอื่น (BILLING_PENDING
   *  เท่านั้น — เส้นทางนี้ไม่มีสถานะ PAID ของตัวเองจึงยังคงพฤติกรรมเดิม) */
  /** "คอนเฟิร์มแล้ว" ของเอกสารต้นทาง = ผูกตรงกับสถานะ Booking ที่เอกสารนั้นอ้างอิง ไม่ใช่ field แยกบนตัวเอกสารเอง (ตาม
   *  requirement) งานขนส่งทุกงานที่ผูกกับเอกสารต้องผ่านการตรวจสอบ POD ของออฟฟิศแล้ว (podReviewStatus ไม่ค้าง
   *  PENDING_REVIEW/REJECTED) — งานที่ออฟฟิศจบเองไม่เคยเข้าขั้นตอนตรวจสอบ POD (podReviewStatus เป็น undefined) ถือว่า
   *  คอนเฟิร์มแล้วโดยปริยาย เหมือนเงื่อนไข allPodApproved ที่ใช้ตอนออกใบวางบิล/ใบแจ้งหนี้ — เอกสารที่ไม่มี bookingIds
   *  เลย (กรอกเอง) ถือว่าผ่านเสมอ ใช้เป็นเงื่อนไขเพิ่มเฉพาะตอนสร้าง/แก้ไขใบเสร็จรับเงินเท่านั้น (ห้ามใช้ที่หน้าเอกสารอื่น) */
  function bookingsConfirmedFor(d: SalesDocument): boolean {
    if (!d.bookingIds.length) return true
    const bookingStore = useBookingStore()
    return d.bookingIds.every((bid) => {
      const booking = bookingStore.bookings.find((b) => b.id === bid)
      return !booking || isBookingConfirmedForBilling(booking)
    })
  }

  const isSourceDocEligible = (d: SalesDocument, sourceType: ReceiptSourceType) =>
    (sourceType === 'TAX_INVOICE' ? true : d.status === 'BILLING_PENDING') && bookingsConfirmedFor(d)

  /**
   * สร้างใบเสร็จรับเงิน (เดี่ยวหรือรวม) จากเอกสารต้นทางชนิดเดียวกันของลูกค้ารายเดียวกัน — รายการต่อบรรทัด = 1 เอกสารต้นทาง
   * ต่อ 1 บรรทัด เริ่มเป็น DRAFT ("รอเก็บเงิน") เสมอไม่ว่า sourceType จะเป็น TAX_INVOICE หรือ BILLING ก็ตาม (ดูคอมเมนต์ที่
   * ตัว receipt object ด้านล่าง) — sourceType = 'TAX_INVOICE': ไม่จำกัดสถานะใบแจ้งหนี้ต้นทาง (isSourceDocEligible คืน true
   * เสมอ) sourceType = 'BILLING': ข้ามใบแจ้งหนี้ไปเลย (Booking → Sales Order → Billing Note → Receipt) ต้องเป็น
   * BILLING_PENDING เท่านั้น (เรียกจาก BillingListView.vue ปุ่มสถานะต่อแถว "ออกใบรับเงินจากใบวางบิลโดยตรง") — ตอนสำเร็จ
   * จะปิดสถานะใบวางบิลต้นทางเป็น BILLED เหมือน createInvoiceFromBilling ทำ ยอด/ภาษี/ส่วนลด/หัก ณ ที่จ่าย ดึงจากเอกสาร
   * ต้นทางตรงๆ (ดู buildReceiptTotalsFromSourceDocs) ไม่คำนวณเปอร์เซ็นต์ใหม่เอง เช็คเพิ่มว่างานขนส่งที่ผูกกับเอกสารต้นทาง
   * ยังไม่มี receiptDocId (เป็นอิสระจาก sourceDocsClaimedByOtherReceipts ที่เช็คระดับเอกสาร — กันกรณีงานเดียวกันถูกดึงไป
   * ออกใบเสร็จตรงจากงานขนส่ง (createReceiptFromBookings) ไปแล้วซ้ำอีกทาง)
   */
  /** ช่องในหน้าสร้าง/แก้ไขใบเสร็จจากเอกสารต้นทาง (ReceiptCreateView.vue) ที่ต้องบันทึกตามที่กรอก — เดิมบันทึกแค่ลูกค้า/อ้างอิง
   *  ที่เหลือ (วันที่ ที่อยู่ พนักงานขาย หมายเหตุ ลายเซ็น) กรอกแล้วหายหมด ที่อยู่/รหัสไปรษณีย์/เลขผู้เสียภาษีที่เว้นว่าง = ใช้ของลูกค้า */
  function applyReceiptFormOverrides(doc: SalesDocument, overrides?: ReceiptFormOverrides) {
    if (!overrides) return
    if (overrides.date && !Number.isNaN(overrides.date.getTime())) doc.date = overrides.date
    if (overrides.customerAddress?.trim()) doc.customerAddress = overrides.customerAddress.trim()
    if (overrides.customerZipCode?.trim()) doc.customerZipCode = overrides.customerZipCode.trim()
    if (overrides.customerTaxId?.trim()) doc.customerTaxId = overrides.customerTaxId.trim()
    if (overrides.salesperson !== undefined) doc.salesperson = overrides.salesperson
    if (overrides.useESignature !== undefined) doc.useESignature = overrides.useESignature
    if (overrides.note !== undefined) doc.note = overrides.note
    if (overrides.internalNote !== undefined) doc.internalNote = overrides.internalNote
  }

  function createReceiptFromSourceDocs(
    sourceIds: string[],
    sourceType: ReceiptSourceType,
    overrides?: ReceiptFormOverrides & { number?: string }
  ): { doc: SalesDocument; warnings: string[] } | null {
    if (sourceIds.length === 0) return null
    const targetDocs = documents.value.filter((d) => sourceIds.includes(d.id) && d.type === sourceType)
    if (targetDocs.length !== sourceIds.length) return null
    const sameCustomer = targetDocs.every((d) => d.customer === targetDocs[0].customer)
    const allEligible = targetDocs.every((d) => isSourceDocEligible(d, sourceType))
    if (!sameCustomer || !allEligible) return null
    if (sourceDocsClaimedByOtherReceipts(sourceIds).length > 0) return null
    const documentSettingsStore = useDocumentSettingsStore()
    const numbering = documentSettingsStore.settings.numbering.receipt
    const manualNumber = overrides?.number?.trim()
    if (manualNumber && !checkDocumentNumberReuseEligibility(manualNumber).eligible) return null
    const seq = nextFreeSequence('RECEIPT', numbering.prefix)
    const customer = overrides?.customer?.trim() || targetDocs[0].customer
    const reference = overrides?.reference ?? targetDocs.map((d) => d.number).join(', ')
    const { amount, discountTotal, vatRate, vatAmount, whtAmount, bookingIds, warnings } = buildReceiptTotalsFromSourceDocs(targetDocs)
    const bookingStore = useBookingStore()
    /** ต้องหางานขนส่งทุกรายการเจอครบก่อน ถ้าเจอไม่ครบ (เช่น bookingStore ยังโหลดจาก Firestore ไม่เสร็จพอดีตอนกดปุ่ม)
     *  ต้องล้มเหลวไปเลย ไม่ใช่สร้างใบเสร็จสำเร็จแต่ข้าม receiptDocId เงียบๆ (ดู createInvoiceFromBilling ปัญหาเดียวกัน) */
    const linkedBookings = bookingIds.map((bid) => bookingStore.bookings.find((bk) => bk.id === bid))
    if (linkedBookings.some((b) => !b)) return null
    if (linkedBookings.some((b) => b!.receiptDocId)) return null
    const now = new Date()
    const receipt: SalesDocument = {
      id: genId('sdoc'),
      type: 'RECEIPT',
      number: manualNumber || generateDocNumber(numbering.prefix, seq, numbering.padding, now),
      customer,
      /** เริ่มเป็น "รอเก็บเงิน" (DRAFT) เสมอ แม้จะสร้างจากใบแจ้งหนี้ก็ตาม (เดิมกรณีนี้ตั้ง PAID ทันที ถือว่าใบแจ้งหนี้
       *  ต้นทางชำระเงินไปแล้วเลยพลอยจ่ายตามไปด้วย) — ตอนนี้ Tax Invoice ไม่มีปุ่ม "บันทึกการชำระเงิน" ของตัวเองแล้ว
       *  (ย้ายมาที่ Receipt ทั้งหมด) การจ่ายเงินจึงต้องกด "เก็บเงิน" ที่ใบเสร็จนี้เสมอ ซึ่งจะไล่ปิดสถานะใบแจ้งหนี้ต้นทาง
       *  เป็น PAID ให้อัตโนมัติอยู่แล้ว (ดู recordReceiptPayment) */
      status: 'DRAFT',
      date: now,
      amount,
      bookingIds,
      sourceDocumentIds: targetDocs.map((d) => d.id),
      reference,
      discountTotal,
      vatRate,
      vatAmount,
      whtAmount,
      createdAt: now,
    }
    Object.assign(receipt, resolveCustomerTaxSnapshot(customer))
    Object.assign(receipt, resolveContactSnapshot(customer, overrides?.contactId ?? targetDocs[0].contactId))
    applyReceiptFormOverrides(receipt, overrides)
    documents.value.unshift(receipt)
    addItemsToDocument(receipt.id, receiptItemRowsFromSourceDocs(targetDocs))
    if (sourceType === 'BILLING') {
      targetDocs.forEach((billing) => {
        billing.status = 'BILLED'
        billing.convertedToDocumentIds = [...(billing.convertedToDocumentIds || []), receipt.id]
      })
    }
    linkedBookings.forEach((b) => {
      b!.receiptDocId = receipt.id
    })
    bookingStore.addLog('สร้างเอกสาร ' + receipt.number, { docId: receipt.id })
    return { doc: receipt, warnings }
  }

  /** แก้ไขใบเสร็จรับเงินที่สร้างจากเอกสารต้นทาง (เฉพาะตอนยังไม่เก็บเงิน — สถานะ DRAFT) แทนที่รายการเอกสารอ้างอิงทั้งหมด ไม่เปลี่ยนเลขที่/สถานะ
   *  sourceType ต้องตรงกับที่ตอนสร้างไว้เสมอ (ห้ามสลับจากอ้างอิงใบแจ้งหนี้ไปอ้างอิงใบวางบิลระหว่างแก้ไข — ผู้เรียกต้องส่ง type เดิมของเอกสารมา) */
  function updateReceiptFromSourceDocs(
    id: string,
    sourceIds: string[],
    sourceType: ReceiptSourceType,
    overrides?: ReceiptFormOverrides
  ): { doc: SalesDocument; warnings: string[] } | null {
    if (sourceIds.length === 0) return null
    const doc = documents.value.find((d) => d.id === id && d.type === 'RECEIPT')
    if (!doc || doc.status !== 'DRAFT') return null
    const targetDocs = documents.value.filter((d) => sourceIds.includes(d.id) && d.type === sourceType)
    if (targetDocs.length !== sourceIds.length) return null
    const sameCustomer = targetDocs.every((d) => d.customer === targetDocs[0].customer)
    const allEligible = targetDocs.every((d) => isSourceDocEligible(d, sourceType))
    if (!sameCustomer || !allEligible) return null
    if (sourceDocsClaimedByOtherReceipts(sourceIds, id).length > 0) return null
    /** ใบวางบิลที่ถูกถอดออกจากรายการอ้างอิงตอนแก้ไข ต้องคืนสถานะกลับ BILLING_PENDING ให้มันด้วย ไม่งั้นจะค้างสถานะ BILLED ทั้งที่ไม่มีใบเสร็จอ้างอิงแล้ว */
    if (sourceType === 'BILLING') {
      const removedIds = (doc.sourceDocumentIds || []).filter((sid) => !sourceIds.includes(sid))
      removedIds.forEach((sid) => {
        const billing = documents.value.find((d) => d.id === sid && d.type === 'BILLING')
        if (billing && billing.status === 'BILLED') {
          billing.status = 'BILLING_PENDING'
          billing.convertedToDocumentIds = (billing.convertedToDocumentIds || []).filter((cid) => cid !== doc.id)
        }
      })
    }
    const customer = overrides?.customer?.trim() || targetDocs[0].customer
    const reference = overrides?.reference ?? targetDocs.map((d) => d.number).join(', ')
    const { amount, discountTotal, vatRate, vatAmount, whtAmount, bookingIds, warnings } = buildReceiptTotalsFromSourceDocs(targetDocs)
    doc.customer = customer
    doc.reference = reference
    doc.amount = amount
    doc.bookingIds = bookingIds
    doc.sourceDocumentIds = targetDocs.map((d) => d.id)
    doc.discountTotal = discountTotal
    doc.vatRate = vatRate
    doc.vatAmount = vatAmount
    doc.whtAmount = whtAmount
    Object.assign(doc, resolveContactSnapshot(customer, overrides?.contactId ?? doc.contactId ?? targetDocs[0].contactId))
    applyReceiptFormOverrides(doc, overrides)
    items.value = items.value.filter((i) => i.documentId !== id)
    addItemsToDocument(id, receiptItemRowsFromSourceDocs(targetDocs))
    if (sourceType === 'BILLING') {
      targetDocs.forEach((billing) => {
        billing.status = 'BILLED'
        billing.convertedToDocumentIds = [...(billing.convertedToDocumentIds || []), doc.id].filter((v, i, arr) => arr.indexOf(v) === i)
      })
    }
    useBookingStore().addLog('แก้ไขเอกสาร ' + doc.number, { docId: doc.id })
    return { doc, warnings }
  }

  /** เดิม: สร้างใบเสร็จจากใบแจ้งหนี้ — คงชื่อไว้เพื่อความเข้ากันได้กับที่เรียกใช้อยู่ ภายในเรียก createReceiptFromSourceDocs เส้นทาง TAX_INVOICE */
  function createReceiptFromInvoices(invoiceIds: string[], overrides?: { customer?: string; reference?: string }) {
    return createReceiptFromSourceDocs(invoiceIds, 'TAX_INVOICE', overrides)
  }
  function updateReceiptFromInvoices(id: string, invoiceIds: string[], overrides?: { customer?: string; reference?: string }) {
    return updateReceiptFromSourceDocs(id, invoiceIds, 'TAX_INVOICE', overrides)
  }
  /** ใหม่: สร้าง/แก้ไขใบเสร็จจากใบวางบิลตรงๆ ข้ามขั้นใบแจ้งหนี้ (Booking → Sales Order → Billing Note → Receipt) */
  function createReceiptFromBillingNotes(billingIds: string[], overrides?: { customer?: string; reference?: string }) {
    return createReceiptFromSourceDocs(billingIds, 'BILLING', overrides)
  }
  function updateReceiptFromBillingNotes(id: string, billingIds: string[], overrides?: { customer?: string; reference?: string }) {
    return updateReceiptFromSourceDocs(id, billingIds, 'BILLING', overrides)
  }
  /** เผื่อผู้เรียกไม่ทราบ/ไม่อยากสนใจว่า id เอกสารต้นทางเป็นใบแจ้งหนี้หรือใบวางบิล — ตรวจชนิดจาก id แรกที่พบให้อัตโนมัติ */
  function invoicesClaimedByOtherReceipts(sourceIds: string[], excludeReceiptId?: string) {
    return sourceDocsClaimedByOtherReceipts(sourceIds, excludeReceiptId)
  }

  /** กด "เก็บเงิน" บนใบเสร็จรับเงิน — จบขั้นตอนทั้ง chain โดยปิดสถานะเอกสารต้นทางเป็นชำระแล้วด้วย (ใบแจ้งหนี้ -> PAID, ใบวางบิลที่อ้างอิงตรง คงสถานะ BILLED เดิมไว้เพราะไม่มีสถานะ "จ่ายแล้ว" แยกของตัวเอง — ใช้สถานะใบเสร็จเป็นตัวบอกแทน) */
  function recordReceiptPayment(
    receiptId: string,
    payment: {
      paidDate?: Date
      whtAmount?: number
      paymentMethod?: string
      paymentBankName?: string
      paymentReference?: string
      note?: string
      receivedAmount?: number
      paymentAdjustment?: number
      paymentAdjustmentLabel?: string
    }
  ): SalesDocument | null {
    const doc = documents.value.find((d) => d.id === receiptId && d.type === 'RECEIPT')
    if (!doc || doc.status !== 'DRAFT') return null
    doc.status = 'PAID'
    doc.paidDate = payment.paidDate || new Date()
    if (payment.whtAmount !== undefined) doc.whtAmount = payment.whtAmount
    doc.receivedAmount = payment.receivedAmount
    doc.paymentAdjustment = payment.paymentAdjustment || undefined
    doc.paymentAdjustmentLabel = payment.paymentAdjustment ? payment.paymentAdjustmentLabel : undefined
    doc.paymentMethod = payment.paymentMethod
    doc.paymentBankName = payment.paymentBankName
    doc.paymentReference = payment.paymentReference
    doc.note = payment.note
    /** ใบเสร็จเป็นจุดเดียวที่บันทึกการชำระเงินแล้วตอนนี้ (Tax Invoice เอา "บันทึกการชำระเงิน" ออกไปแล้ว) — กด "เก็บเงิน"
     *  ที่ใบเสร็จจึงต้องไล่ปิดสถานะใบแจ้งหนี้ต้นทางเป็น PAID ให้ครบพร้อม paidDate/paymentMethod/paymentBankName/
     *  paymentReference เดียวกัน ไม่ใช่แค่ status เฉยๆ เหมือนเดิม (ไม่งั้นใบแจ้งหนี้จะโชว์ PAID แต่ไม่มีข้อมูลการชำระเงินเลย) */
    ;(doc.sourceDocumentIds || []).forEach((sid) => {
      const invoice = documents.value.find((d) => d.id === sid && d.type === 'TAX_INVOICE')
      if (invoice) {
        if (invoice.status !== 'PAID') invoice.statusBeforeReceiptPaid = invoice.status
        invoice.status = 'PAID'
        invoice.paidDate = doc.paidDate
        invoice.paymentMethod = doc.paymentMethod
        invoice.paymentBankName = doc.paymentBankName
        invoice.paymentReference = doc.paymentReference
      }
    })
    return doc
  }

  /**
   * รีเซ็ตใบเสร็จที่ "เก็บเงิน" แล้วกลับเป็น "รอเก็บเงิน" (PAID → DRAFT) — ล้างข้อมูลการรับชำระของใบเสร็จ และคืนสถานะ
   * ใบแจ้งหนี้ต้นทางที่ถูกปิดเป็น PAID ตอนเก็บเงิน (ดู recordReceiptPayment) กลับเป็นสถานะเดิมก่อนชำระ ไม่ลบเอกสาร ไม่แตะงานขนส่ง
   * (เดิมใบที่เก็บเงินแล้วทำได้อย่างเดียวคือลบทิ้ง)
   */
  function resetReceiptPayment(id: string): { ok: boolean; message?: string } {
    const doc = documents.value.find((d) => d.id === id && d.type === 'RECEIPT')
    if (!doc) return { ok: false, message: 'ไม่พบเอกสาร' }
    if (doc.status !== 'PAID') return { ok: false, message: 'ใบเสร็จนี้ยังไม่ได้เก็บเงิน' }
    doc.status = 'DRAFT'
    doc.paidDate = undefined
    doc.paymentMethod = undefined
    doc.paymentBankName = undefined
    doc.paymentReference = undefined
    doc.receivedAmount = undefined
    doc.paymentAdjustment = undefined
    doc.paymentAdjustmentLabel = undefined
    ;(doc.sourceDocumentIds || []).forEach((sid) => {
      const invoice = documents.value.find((d) => d.id === sid && d.type === 'TAX_INVOICE')
      if (!invoice || invoice.status !== 'PAID') return
      // ใบแจ้งหนี้ที่ยังมีใบเสร็จอื่นที่เก็บเงินแล้วอ้างอิงอยู่ ยังถือว่าชำระแล้ว
      const paidByOther = documents.value.some((d) => d.id !== id && d.type === 'RECEIPT' && d.status === 'PAID' && (d.sourceDocumentIds || []).includes(sid))
      if (paidByOther) return
      invoice.status = invoice.statusBeforeReceiptPaid || 'SENT'
      invoice.statusBeforeReceiptPaid = undefined
      invoice.paidDate = undefined
      invoice.paymentMethod = undefined
      invoice.paymentBankName = undefined
      invoice.paymentReference = undefined
    })
    useBookingStore().addLog(`รีเซ็ตการเก็บเงิน ${doc.number} กลับเป็นรอเก็บเงิน`, { docId: doc.id })
    return { ok: true }
  }

  /** ยกเลิกใบเสร็จรับเงินที่ยังไม่ได้เก็บเงิน — ไม่กระทบใบแจ้งหนี้ต้นทาง (ยังไม่ได้ปิดสถานะ) แต่ถ้ามาจากใบวางบิลตรงๆ ต้องคืนสถานะใบวางบิลกลับ BILLING_PENDING ไม่งั้นใบวางบิลจะค้างสถานะ BILLED ทั้งที่ไม่มีใบเสร็จอ้างอิงแล้ว (ออกใบแจ้งหนี้/ใบเสร็จใหม่จากใบวางบิลนี้ไม่ได้อีกเลย) */
  function cancelReceipt(id: string) {
    const doc = documents.value.find((d) => d.id === id && d.type === 'RECEIPT')
    if (!doc || doc.status !== 'DRAFT') return false
    ;(doc.sourceDocumentIds || []).forEach((sid) => {
      const billing = documents.value.find((d) => d.id === sid && d.type === 'BILLING')
      if (billing && billing.status === 'BILLED') {
        billing.status = 'BILLING_PENDING'
        billing.convertedToDocumentIds = (billing.convertedToDocumentIds || []).filter((cid) => cid !== doc.id)
      }
    })
    const bookingStore = useBookingStore()
    doc.bookingIds.forEach((bid) => {
      const b = bookingStore.bookings.find((bk) => bk.id === bid)
      if (b && b.receiptDocId === id) b.receiptDocId = undefined
    })
    documents.value = documents.value.filter((d) => d.id !== id)
    items.value = items.value.filter((i) => i.documentId !== id)
    return true
  }

  /**
   * ลบใบเสร็จรับเงิน ไม่ว่าจะสถานะใดก็ตาม (DRAFT หรือ PAID) — ต่างจาก cancelReceipt ที่ทำได้เฉพาะตอนยังไม่จ่ายเงิน (DRAFT)
   * เท่านั้น: ใบเสร็จทุกใบเริ่มที่ DRAFT ("รอเก็บเงิน") เสมอไม่ว่าจะสร้างผ่านเส้นทางไหน (createReceiptFromBookings/
   * createReceiptManual/createReceiptFromSourceDocs) แต่พอกด "เก็บเงิน" แล้ว (recordReceiptPayment → PAID) จะเปลี่ยนสถานะ
   * ทันที cancelReceipt จึงใช้ไม่ได้อีกต่อไปกับใบที่เก็บเงินแล้ว — ฟังก์ชันนี้จึงไม่เช็คสถานะ ลบได้เสมอไม่ว่าจะเก็บเงินไปแล้วหรือไม่
   *
   * เจตนา: ความสัมพันธ์เป็น Billing Note → Tax Invoice → Receipt ทางเดียว (ไม่ใช่ cascade ย้อนกลับ) — ลบใบเสร็จแล้ว
   * "ต้อง" ไม่ไปลบ/แก้ไขสถานะใบแจ้งหนี้หรือใบวางบิลต้นทางเลย (ต่างจาก cancelReceipt เดิมที่คืนสถานะใบวางบิลกลับ
   * BILLING_PENDING โดยเจตนา เพราะออกแบบไว้สำหรับยกเลิกก่อนจ่ายเงินเท่านั้น) สิ่งเดียวที่คืนค่าคือ Booking.receiptDocId
   * ของงานที่ผูกอยู่ (กันไม่ให้ค้างชี้ไปใบเสร็จที่ไม่มีอยู่จริงแล้ว และให้งานเหล่านั้นถูกดึงไปออกใบเสร็จใหม่ได้อีก)
   */
  function deleteReceipt(id: string): boolean {
    const doc = documents.value.find((d) => d.id === id && d.type === 'RECEIPT')
    if (!doc) return false
    const bookingStore = useBookingStore()
    doc.bookingIds.forEach((bid) => {
      const b = bookingStore.bookings.find((bk) => bk.id === bid)
      if (b && b.receiptDocId === id) b.receiptDocId = undefined
    })
    documents.value = documents.value.filter((d) => d.id !== id)
    items.value = items.value.filter((i) => i.documentId !== id)
    bookingStore.addLog('ลบเอกสาร ' + doc.number, { docId: id })
    return true
  }

  /**
   * ลบใบวางบิล ไม่ว่าสถานะใดก็ตาม (ต่างจาก cancelBillingNote ที่ทำได้เฉพาะตอนยังไม่ออกใบแจ้งหนี้ — BILLING_PENDING
   * เท่านั้น) — ก่อนหน้านี้ไม่มีทางลบใบวางบิลที่ BILLED ไปแล้วออกได้เลยสักทาง (ดู Step 2 ข้อ F ในรายงาน) ตาม
   * ข้อกำหนด "ผู้ใช้ที่มีสิทธิ์จัดการเอกสารสามารถลบเอกสารได้ตาม Permission" — ห้ามลบถ้ามีเอกสารปลายทาง (ใบแจ้งหนี้/
   * ใบเสร็จ) ที่แปลงมาจากใบวางบิลนี้แล้ว (ห้าม cascade ลบเอกสารปลายทางอัตโนมัติ) ต้องไปลบเอกสารปลายทางนั้นก่อนเอง
   */
  function deleteBillingNote(id: string): { ok: boolean; message?: string } {
    const doc = documents.value.find((d) => d.id === id && d.type === 'BILLING')
    if (!doc) return { ok: false, message: 'ไม่พบเอกสาร' }
    if ((doc.convertedToDocumentIds || []).length > 0) {
      return { ok: false, message: `ไม่สามารถลบได้ เนื่องจากใบวางบิล ${doc.number} มีเอกสารปลายทาง (ใบแจ้งหนี้/ใบเสร็จ) ที่สร้างจากใบนี้แล้ว — ต้องลบเอกสารปลายทางก่อน` }
    }
    const bookingStore = useBookingStore()
    doc.bookingIds.forEach((bid) => {
      const b = bookingStore.bookings.find((bk) => bk.id === bid)
      if (b && b.billingNoteDocId === id) b.billingNoteDocId = undefined
    })
    documents.value = documents.value.filter((d) => d.id !== id)
    items.value = items.value.filter((i) => i.documentId !== id)
    bookingStore.addLog('ลบเอกสาร ' + doc.number, { docId: id })
    recordDeleteAudit(doc)
    return { ok: true }
  }

  /**
   * ลบใบแจ้งหนี้/ใบกำกับภาษี ไม่ว่าสถานะใดก็ตาม (ต่างจาก cancelTaxInvoice ที่ทำได้เฉพาะ DRAFT เท่านั้น) — ก่อนหน้านี้
   * ไม่มีทางลบใบแจ้งหนี้ที่ SENT/PAID ไปแล้วออกได้เลยสักทาง (ดู Step 2 ข้อ F) ห้ามลบถ้ามีใบเสร็จอ้างอิงอยู่ (ห้าม
   * cascade) คืนสถานะใบวางบิลต้นทาง (ถ้ามี — สร้างผ่าน createInvoiceFromBilling) กลับ BILLING_PENDING เหมือน
   * cancelTaxInvoice เดิม เพื่อไม่ให้ใบวางบิลค้างสถานะ BILLED ทั้งที่ไม่มีใบแจ้งหนี้ลูกอยู่แล้ว
   */
  function deleteTaxInvoice(id: string): { ok: boolean; message?: string } {
    const doc = documents.value.find((d) => d.id === id && d.type === 'TAX_INVOICE')
    if (!doc) return { ok: false, message: 'ไม่พบเอกสาร' }
    if (sourceDocsClaimedByOtherReceipts([id]).length > 0) {
      return { ok: false, message: `ไม่สามารถลบได้ เนื่องจากใบแจ้งหนี้ ${doc.number} มีใบเสร็จรับเงินที่อ้างอิงอยู่แล้ว — ต้องลบใบเสร็จนั้นก่อน` }
    }
    const bookingStore = useBookingStore()
    // ปลดทุกงานที่ผูกกับใบนี้ (ไม่ใช่แค่ doc.bookingIds) — กันงานค้างสถานะ "ออกใบแจ้งหนี้แล้ว" ทั้งที่ใบถูกลบไปแล้ว
    bookingStore.bookings.forEach((b) => {
      if (b.taxInvoiceDocId === id) b.taxInvoiceDocId = undefined
    })
    if (doc.parentDocumentId) {
      const parent = documents.value.find((d) => d.id === doc.parentDocumentId && d.type === 'BILLING')
      if (parent) {
        parent.convertedToDocumentIds = (parent.convertedToDocumentIds || []).filter((cid) => cid !== id)
        if (parent.status === 'BILLED') parent.status = 'BILLING_PENDING'
      }
    }
    documents.value = documents.value.filter((d) => d.id !== id)
    items.value = items.value.filter((i) => i.documentId !== id)
    bookingStore.addLog('ลบเอกสาร ' + doc.number, { docId: id })
    recordDeleteAudit(doc)
    return { ok: true }
  }

  function createCashSale(data: { customer: string; items: Array<Omit<SalesDocumentItem, 'id' | 'documentId' | 'sortOrder'>>; reference?: string }): SalesDocument {
    const documentSettingsStore = useDocumentSettingsStore()
    const numbering = documentSettingsStore.settings.numbering.cashSale
    const seq = nextFreeSequence('CASH_SALE', numbering.prefix)
    const amount = data.items.reduce((sum, i) => sum + i.amount, 0)
    const now = new Date()
    const doc: SalesDocument = {
      id: genId('sdoc'),
      type: 'CASH_SALE',
      number: generateDocNumber(numbering.prefix, seq, numbering.padding, now),
      customer: data.customer,
      status: 'PAID',
      date: now,
      amount,
      bookingIds: [],
      reference: data.reference,
      paidDate: now,
      createdAt: now,
    }
    documents.value.unshift(doc)
    addItemsToDocument(doc.id, data.items)
    useBookingStore().addLog('สร้างเอกสาร ' + doc.number, { docId: doc.id })
    return doc
  }

  /**
   * เอกสารขายทั้งหมด (ทุกประเภท) ที่อ้างอิง Booking นี้ผ่าน bookingIds — ใช้ทั้งแสดง Confirmation ก่อน Hard Delete
   * Booking (ดู hardDeleteBooking ใน stores/booking.ts) และตอนลบจริง เอกสารทุกประเภทมี bookingIds เป็น required
   * field เสมอ (ค่าเริ่มต้น []) จึง filter เดียวครอบคลุมทุกประเภทที่เคย claim งานนี้ได้ (SALES_ORDER/BILLING/
   * TAX_INVOICE/RECEIPT — CASH_SALE/QUOTATION ไม่เคยมี bookingIds ที่ไม่ว่างเปล่า จึงไม่มีทางถูกจับคู่)
   */
  function documentsReferencingBooking(bookingId: string): SalesDocument[] {
    return documents.value.filter((d) => (d.bookingIds || []).includes(bookingId))
  }

  /** สถานะที่ถือว่าเอกสารประเภทนั้นยัง "แก้ไขได้" (ยังไม่ถูกวางบิล/เก็บเงิน/ปิดงาน) — ใช้เฉพาะตอนแก้ชื่อลูกค้าใน Booking
   *  แล้วต้องเลือกว่าจะไล่แก้ชื่อในเอกสารลูกตามไปด้วยหรือไม่ (ดู renameCustomerOnBookingDocuments) SALES_ORDER ไม่มี
   *  สถานะ "ปิด/ชำระแล้ว" เป็นของตัวเอง (status เป็น 'CONVERTED' คงที่ตั้งแต่สร้างเสมอ ดู createSalesOrderForBooking)
   *  จึงถือว่าแก้ไขได้เสมอ */
  function isDocumentStillEditableForCustomerRename(d: SalesDocument): boolean {
    switch (d.type) {
      case 'SALES_ORDER':
        return true
      case 'BILLING':
        return d.status === 'BILLING_PENDING'
      case 'TAX_INVOICE':
        return d.status === 'DRAFT' || d.status === 'SENT'
      case 'RECEIPT':
        return d.status === 'DRAFT'
      default:
        return false
    }
  }

  /**
   * แก้ชื่อลูกค้าใน Booking แล้วไล่อัปเดตชื่อลูกค้าในเอกสารขายที่อ้างอิง Booking นี้ (ผ่าน bookingIds) ให้ตรงกันด้วย —
   * เฉพาะเอกสารที่ "ยังแก้ไขได้" เท่านั้น (ดู isDocumentStillEditableForCustomerRename) เอกสารที่วางบิล/เก็บเงิน/ปิดงาน
   * ไปแล้วถือเป็นบันทึกทางบัญชีที่ freeze ชื่อลูกค้า ณ ตอนนั้นไว้ ไม่แก้ย้อนหลัง (ใช้ตอนแก้ไข Booking จากหน้า
   * BookingEditView.vue — ดู updateBookingFull ใน stores/booking.ts) อัปเดต snapshot ที่อยู่/เลขผู้เสียภาษีให้ตรงกับ
   * ลูกค้าใหม่ไปด้วย (resolveCustomerTaxSnapshot ตัวเดียวกับตอนสร้างเอกสารเหล่านี้ครั้งแรก)
   */
  function renameCustomerOnBookingDocuments(bookingId: string, newCustomer: string) {
    documentsReferencingBooking(bookingId)
      .filter((d) => isDocumentStillEditableForCustomerRename(d) && d.customer !== newCustomer)
      .forEach((d) => {
        d.customer = newCustomer
        Object.assign(d, resolveCustomerTaxSnapshot(newCustomer))
      })
  }

  /**
   * ลบเอกสารขายหลายใบออกจาก local state พร้อมกัน (ใช้เฉพาะหลัง Hard Delete Booking ลบเอกสารเหล่านี้ใน Firestore
   * จริงสำเร็จแล้วเท่านั้น — ฟังก์ชันนี้ไม่เขียน Firestore เอง แค่ sync state ให้ตรงกับความจริง) ไม่ใช้
   * deleteBillingNote/deleteTaxInvoice/deleteReceipt ตัวเดิมเพราะฟังก์ชันเหล่านั้นมี guard บล็อกการลบถ้ามีเอกสาร
   * ปลายทางอ้างอิงอยู่ (เจตนาป้องกันผู้ใช้ทั่วไปลบเอกสารเดี่ยวๆ พลาด) ซึ่งขัดกับ Hard Delete Booking ที่ต้องลบทั้ง
   * สายเอกสารพร้อมกันได้เสมอ — เคลียร์ billingNoteDocId/taxInvoiceDocId/receiptDocId ที่ค้างอยู่บน Booking อื่น
   * (เช่น เอกสารรวมหลายงานที่ถูกลบไปพร้อมกับงานที่ Hard Delete) ไม่ให้เหลือ orphan reference เหมือน
   * deleteBillingNote/deleteTaxInvoice/deleteReceipt ทำ
   */
  function removeDocumentsLocally(docIds: string[]) {
    if (!docIds.length) return
    const idSet = new Set(docIds)
    documents.value = documents.value.filter((d) => !idSet.has(d.id))
    items.value = items.value.filter((i) => !idSet.has(i.documentId))
    const bookingStore = useBookingStore()
    bookingStore.bookings.forEach((b) => {
      if (b.billingNoteDocId && idSet.has(b.billingNoteDocId)) b.billingNoteDocId = undefined
      if (b.taxInvoiceDocId && idSet.has(b.taxInvoiceDocId)) b.taxInvoiceDocId = undefined
      if (b.receiptDocId && idSet.has(b.receiptDocId)) b.receiptDocId = undefined
    })
  }

  /** เดิมต้องกดปุ่ม "ซิงก์ใบสั่งสินค้าที่ขาดหาย"/"ซิงก์ความสัมพันธ์ Booking"/"ซ่อมค่าเที่ยวงาน Import" เองที่หน้าใบสั่งสินค้า
   *  — เปลี่ยนเป็นซ่อมอัตโนมัติทุกครั้งที่จำนวนงานขนส่ง/เอกสารเปลี่ยน (เช่น สร้างงานใหม่/import Excel/ออกเอกสารเพิ่ม)
   *  แทน ไม่ต้องรอผู้ใช้เข้าหน้านั้นแล้วกดเอง เช็คด้วยความยาว array (ไม่ deep watch ทั้งก้อน) เพราะพอสำหรับดักจังหวะ
   *  "มีงาน/เอกสารเพิ่มขึ้น" โดยไม่ยิงถี่เกินไปตอนแก้ไข field ย่อยของ document เดิม — ฟังก์ชันที่เรียกทั้งหมด idempotent
   *  อยู่แล้ว ไม่มีผลข้างเคียง ข้าม (return) ตอน bookings ยังโหลดไม่เสร็จ (ว่างเปล่า) กันซ่อมผิดพลาดเหมือนกับที่
   *  backfillBookingItemDescriptions ทำไว้แล้วด้านบน ต้องประกาศไว้ท้ายสุดของ setup นี้เสมอ (หลัง const/function ทุกตัว
   *  ที่ใช้ เช่น genId) ไม่งั้น immediate:true จะยิงก่อนตัวแปรที่อ้างถึงถูกประกาศจริง (TDZ)
   *
   *  บั๊กจริงที่เจอ: bookings (booking.ts) กับ documents (ไฟล์นี้) โหลดจาก Firestore ผ่านคนละ listener แยกอิสระกันเลย
   *  ไม่มีการรอกัน ถ้า bookings โหลดเสร็จก่อน documents (bookings.length เปลี่ยนก่อน) watcher นี้จะยิงตอน documents.value
   *  ยังว่าง/โหลดไม่ครบ ทำให้ backfillMissingSalesOrders() เข้าใจผิดว่างานยังไม่มีใบสั่งสินค้าเลย (ทั้งที่มีอยู่แล้วใน
   *  Firestore แค่ยัง sync เข้ามาไม่ทัน) แล้วสร้างใบสั่งสินค้าซ้ำให้ทุกครั้งที่รีเฟรชหน้าเว็บ — เจอจริงเป็นใบสั่งสินค้า
   *  เลขที่เดียวกันซ้ำ 3-8 ใบในระบบจริง ต้องรอให้ทั้ง 2 ฝั่งโหลดรอบแรกเสร็จก่อน (bookingsLoading/loading เป็น false)
   *  ถึงจะยอมให้ซ่อมอัตโนมัติทำงาน ไม่ใช่แค่เช็คว่า bookings ไม่ว่างเฉยๆ */
  const bookingStoreForAutoRepair = useBookingStore()
  watch(
    [() => bookingStoreForAutoRepair.bookingsLoading, () => loading.value, () => bookingStoreForAutoRepair.bookings.length, () => documents.value.length],
    () => {
      if (bookingStoreForAutoRepair.bookingsLoading || loading.value) return
      if (bookingStoreForAutoRepair.bookings.length === 0) return
      backfillMissingSalesOrders()
      repairSalesOrderVat()
      syncBillingReadiness()
      backfillImportedTripFee()
    },
    { immediate: true }
  )

  return {
    documents,
    items,
    loading,
    error,
    itemsForDocument,
    createQuotation,
    sendQuotationForApproval,
    approveQuotation,
    rejectQuotation,
    resetQuotation,
    markQuotationProcessed,
    updateQuotation,
    duplicateQuotation,
    deleteQuotation,
    createInvoiceFromQuotation,
    convertQuotationToCashSale,
    convertQuotationToBilling,
    convertQuotationToPurchaseOrder,
    createSalesOrderForBooking,
    backfillMissingSalesOrders,
    backfillBookingItemDescriptions,
    repairSalesOrderVat,
    repairTaxInvoiceReferences,
    repairReceiptReferences,
    syncBillingReadiness,
    backfillDocumentClaimFields,
    backfillImportedTripFee,
    deleteSalesOrder,
    createBillingFromBookings,
    createTaxInvoiceFromBookings,
    backfillBillingVatFromBookings,
    checkDocumentNumberRegistryConsistency,
    backfillDocumentNumberRegistry,
    checkDocumentNumberReuseEligibility,
    nextFreeSequence,
    peekNextDocumentNumber,
    createBillingManual,
    updateBillingManual,
    appendBookingsToBilling,
    createInvoiceFromBilling,
    createTaxInvoiceManual,
    taxInvoiceCreateBlockReasons,
    releaseOrphanTaxInvoiceClaims,
    releaseOrphanClaims,
    whenLoaded,
    lastWriteFailure,
    updateTaxInvoiceManual,
    cancelBillingNote,
    markBillingBilled,
    resetBillingNote,
    deleteBillingNote,
    cancelTaxInvoice,
    resetTaxInvoice,
    deleteTaxInvoice,
    sendInvoice,
    recordTaxInvoicePayment,
    changeDocumentNumber,
    createReceiptFromBookings,
    createReceiptFromInvoices,
    updateReceiptFromInvoices,
    createReceiptFromBillingNotes,
    updateReceiptFromBillingNotes,
    createReceiptFromSourceDocs,
    updateReceiptFromSourceDocs,
    invoicesClaimedByOtherReceipts,
    sourceDocsClaimedByOtherReceipts,
    bookingsConfirmedFor,
    createReceiptManual,
    updateReceiptManual,
    recordReceiptPayment,
    resetReceiptPayment,
    cancelReceipt,
    deleteReceipt,
    createCashSale,
    documentsReferencingBooking,
    renameCustomerOnBookingDocuments,
    removeDocumentsLocally,
  }
})
