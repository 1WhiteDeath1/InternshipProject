import { useState } from 'react';
import { toast } from 'sonner';
import api from '@/lib/api';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { LayoutItem } from '../types';

export default function SaveTemplateDialog({ open, onOpenChange, items }: {
  open: boolean; onOpenChange: (o: boolean) => void; items: LayoutItem[];
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await api.post('/dashboards/templates', { name: name.trim(), description: description.trim() || null, layout: { schema_version: 1, items } });
      toast.success(`Saved "${name.trim()}" to your templates`);
      setName(''); setDescription('');
      onOpenChange(false);
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { detail?: string } } }).response?.data?.detail;
      toast.error(typeof msg === 'string' ? msg : 'Could not save the template');
    } finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-xl">Save as template</DialogTitle>
          <DialogDescription className="text-base">Keeps this arrangement so you can switch back to it, or share it later.</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={e => { e.preventDefault(); if (name.trim()) save(); }}>
          <label className="block text-base">
            Name
            <Input value={name} onChange={e => setName(e.target.value)} maxLength={80} placeholder="e.g. Month-end view" className="mt-1 h-11 text-base" autoFocus />
          </label>
          <label className="block text-base">
            Note <span className="text-muted-foreground">(optional)</span>
            <Input value={description} onChange={e => setDescription(e.target.value)} maxLength={200} placeholder="What it's for" className="mt-1 h-11 text-base" />
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={!name.trim() || saving}>{saving ? 'Saving…' : 'Save template'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
