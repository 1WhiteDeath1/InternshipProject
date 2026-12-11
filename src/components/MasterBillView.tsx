import { BillSheet } from '@/components/billing/BillSheet';

type Source = 'invoice' | 'mess_bill';

/** Opening a generated Invoice or MessBill shows the Bill Sheet - the
    editable spreadsheet in the bill book's own layout (see
    components/billing/BillSheet.tsx). Kept under this name so every existing
    caller (Mess Billing page, BillPrintView's correction panel) gets it. */
export function MasterBillView({ source, sourceId, onClose }: { source: Source | null; sourceId: number | null; onClose: () => void }) {
  if (!source || !sourceId) return null;
  return source === 'invoice'
    ? <BillSheet invoiceIds={[sourceId]} onClose={onClose} />
    : <BillSheet messBillId={sourceId} onClose={onClose} />;
}
