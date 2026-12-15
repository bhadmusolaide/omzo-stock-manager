'use client';

import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import Modal from '@/components/ui/Modal';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Spinner from '@/components/ui/Spinner';

const mortalitySchema = z.object({
  date: z.string().min(1, 'Date is required'),
  count: z.number().int().min(0, 'Count cannot be negative'),
  notes: z.string().optional(),
});

type MortalityFormData = z.infer<typeof mortalitySchema>;

interface MortalityModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  batchId: string;
}

export default function MortalityModal({ isOpen, onClose, onSuccess, batchId }: MortalityModalProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors },
    reset,
  } = useForm<MortalityFormData>({
    resolver: zodResolver(mortalitySchema),
  });

  useEffect(() => {
    if (isOpen) {
      setError(null);
      reset({
        date: new Date().toISOString().split('T')[0],
        count: undefined,
        notes: '',
      });
    }
  }, [isOpen, reset]);

  const onSubmit = async (data: MortalityFormData) => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/batches/${batchId}/mortality`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });

      if (response.ok) {
        reset();
        onClose();
        onSuccess();
      } else {
        const body = await response.json().catch(() => ({}));
        setError(body.error || 'Failed to record mortality');
      }
    } catch (err) {
      console.error('Error recording mortality:', err);
      setError('Failed to record mortality');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Record Mortality">
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        <Input
          label="Date"
          type="date"
          {...register('date')}
          error={errors.date?.message}
        />

        <Input
          label="Birds Lost"
          type="number"
          min="0"
          step="1"
          {...register('count', { valueAsNumber: true })}
          error={errors.count?.message}
        />

        <Input
          label="Notes"
          {...register('notes')}
          error={errors.notes?.message}
        />

        {error && <p className="text-sm text-red-600">{error}</p>}

        <div className="flex justify-end space-x-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={loading}>
            {loading ? (
              <span className="flex items-center justify-center gap-2">
                <Spinner size="small" /> Recording...
              </span>
            ) : (
              'Record Mortality'
            )}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
