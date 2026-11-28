import { useEffect, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { Printer } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { PRINT_STYLE, PrintArea, DottedField, rupeesInWords } from '@/components/BillPrint';

interface ReceiptData {
  receipt_number: string; date: string; received_from: string;
  cash_received: number; credit_used: number; applied_to_bills: number; added_to_credit: number; notes: string | null;
  modes: { method: string; voucher_number: string | null; amount: number }[];
  allocations: { bill: string; amount: number }[];
  outstanding_after: number | null; credit_after: number | null;
  mess: { name: string; address: string; phone: string }; qr_svg: string;
}

const MODE_LABEL: Record<string, string> = { 'Cash Deposit': 'Cash', 'Online/AG Branch': 'Online (AG Branch)', 'Bank Transfer': 'Bank / Cheque' };

/** The settlement receipt - one per visit to the counter, listing every
    payment mode used and every bill it went against. */
export function ReceiptView({ receiptId, onClose }: { receiptId: number | null; onClose: () => void }) {
  const [data, setData] = useState<ReceiptData | null>(null);

  useEffect(() => {
    if (!receiptId) { queueMicrotask(() => setData(null)); return; }
    api.get(`/accounts/receipts/${receiptId}`).then(r => setData(r.data))
      .catch(err => toast.error(getErrorMessage(err, 'Failed to load receipt')));
  }, [receiptId]);

  if (!receiptId) return null;
  const cell = 'border border-gray-500 px-2 py-1';
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg max-h-[92vh] overflow-y-auto">
        <style>{PRINT_STYLE}</style>
        <DialogHeader><DialogTitle>Payment Receipt</DialogTitle></DialogHeader>
        {!data && <p className="text-sm text-muted-foreground">Loading…</p>}
        {data && (
          <PrintArea>
            <div className="bill-page border border-gray-400 rounded-sm p-5 text-[13px] text-black bg-white space-y-3">
              <div className="flex justify-between items-start gap-3">
                <p className="font-bold border border-gray-500 rounded-sm px-2 py-1 text-xs shrink-0">{data.receipt_number}</p>
                <div className="text-center flex-1">
                  <p className="font-bold text-lg tracking-wide uppercase">{data.mess.name}</p>
                  <p className="text-[11px]">{data.mess.address} | {data.mess.phone}</p>
                  <p className="font-semibold mt-1 underline">RECEIPT</p>
                </div>
                <div className="w-14 h-14 shrink-0 [&>svg]:w-full [&>svg]:h-full" dangerouslySetInnerHTML={{ __html: data.qr_svg }} />
              </div>
              <div className="flex justify-end"><DottedField label="Date" value={new Date(data.date).toLocaleDateString('en-GB')} /></div>
              <div className="flex"><DottedField label="Received from" value={data.received_from} grow /></div>
              {data.cash_received > 0 && <div className="flex"><DottedField label="the sum of Rupees" value={`${rupeesInWords(data.cash_received)} only`} grow /></div>}

              {data.modes.length > 0 && (
                <table className="w-full border-collapse">
                  <thead><tr><th className={`${cell} text-left`}>Paid by</th><th className={`${cell} text-left`}>Voucher / Cheque No.</th><th className={`${cell} text-right`}>Rs.</th></tr></thead>
                  <tbody>
                    {data.modes.map((m, i) => (
                      <tr key={i}><td className={cell}>{MODE_LABEL[m.method] || m.method}</td><td className={cell}>{m.voucher_number || '—'}</td><td className={`${cell} text-right font-mono`}>{formatCurrency(m.amount)}</td></tr>
                    ))}
                    {data.credit_used > 0 && <tr><td className={cell} colSpan={2}>From advance credit</td><td className={`${cell} text-right font-mono`}>{formatCurrency(data.credit_used)}</td></tr>}
                  </tbody>
                </table>
              )}

              {data.allocations.length > 0 && (
                <div><p className="font-semibold text-[12px] mb-0.5">On account of</p>
                  {data.allocations.map((a, i) => <div key={i} className="flex justify-between text-[12px]"><span>{a.bill}</span><span className="font-mono">{formatCurrency(a.amount)}</span></div>)}
                </div>
              )}
              {data.added_to_credit > 0 && <div className="flex justify-between text-[12px] font-medium"><span>Kept as advance credit</span><span className="font-mono">{formatCurrency(data.added_to_credit)}</span></div>}
              {data.notes && <p className="text-[12px] italic">{data.notes}</p>}

              <div className="border-t border-gray-400 pt-2 text-[12px] space-y-0.5">
                {data.outstanding_after !== null && <div className="flex justify-between"><span>Balance still outstanding</span><span className="font-mono font-semibold">{formatCurrency(data.outstanding_after)}</span></div>}
                {data.credit_after !== null && data.credit_after > 0 && <div className="flex justify-between"><span>Advance credit remaining</span><span className="font-mono">{formatCurrency(data.credit_after)}</span></div>}
              </div>

              <div className="flex justify-between items-end pt-4">
                <p className="font-bold text-base">Rs. <span className="border-b border-gray-500 px-2 font-mono">{data.cash_received.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span></p>
                <div className="text-right"><p className="text-[12px] font-semibold">For {data.mess.name}</p><p className="border-t border-gray-500 mt-7 pt-0.5 text-[12px] text-center">Mess Secretary</p></div>
              </div>
            </div>
          </PrintArea>
        )}
        <div className="flex gap-2 pt-2">
          <Button className="flex-1" disabled={!data} onClick={() => window.print()}><Printer size={16} className="mr-1" /> Print Receipt</Button>
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
