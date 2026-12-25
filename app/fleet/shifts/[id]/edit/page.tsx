'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import FleetBackLink from '@/components/fleet/FleetBackLink';
import { parseShiftNotes } from '@/lib/shifts/notes';
import styles from '@/components/admin/AdminForms.module.css';

interface VehicleOption {
  id: string;
  registration_number: string;
  make: string;
  model: string;
  status: string;
  mileage: number | null;
}

interface ShiftData {
  id: string;
  organization_id: string;
  name: string;
  starting_mileage: number;
  ending_mileage: number | null;
  start_time: string;
  end_time: string | null;
  dashcam_checked: boolean;
  car_internal_checked: boolean;
  notes: string | null;
  driver_id: string;
  vehicle_id: string;
  drivers: { id: string; full_name: string } | null;
  vehicles: { id: string; registration_number: string; make: string; model: string } | null;
}

interface PageProps {
  params: Promise<{ id: string }>;
}

/**
 * Edit Shift Page - Admin can correct shift data (car, mileage, times, etc.)
 */
export default function EditShiftPage({ params }: PageProps) {
  const router = useRouter();
  const supabase = createClient();

  const [shiftId, setShiftId] = useState<string>('');
  const [shift, setShift] = useState<ShiftData | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Form state
  const [name, setName] = useState('');
  const [vehicles, setVehicles] = useState<VehicleOption[]>([]);
  const [vehicleId, setVehicleId] = useState('');
  const [startingMileage, setStartingMileage] = useState('');
  const [endingMileage, setEndingMileage] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [dashcamChecked, setDashcamChecked] = useState(false);
  const [carInternalChecked, setCarInternalChecked] = useState(false);
  const [notes, setNotes] = useState('');

  // Get params
  useEffect(() => {
    params.then(p => setShiftId(p.id));
  }, [params]);

  // Load shift data
  useEffect(() => {
    if (!shiftId) return;

    const loadShift = async () => {
      try {
        const { data, error: fetchError } = await supabase
          .from('driver_shifts')
          .select(`
            *,
            drivers:driver_id (id, full_name),
            vehicles:vehicle_id (id, registration_number, make, model)
          `)
          .eq('id', shiftId)
          .single();

        if (fetchError || !data) {
          setError('Shift not found');
          return;
        }

        const shiftData = data as ShiftData;
        setShift(shiftData);
        
        // Populate form
        setName(shiftData.name);
        setVehicleId(shiftData.vehicle_id);
        setStartingMileage(shiftData.starting_mileage.toString());
        setEndingMileage(shiftData.ending_mileage != null ? String(shiftData.ending_mileage) : '');
        setStartTime(formatDateTimeLocal(shiftData.start_time));
        setEndTime(shiftData.end_time ? formatDateTimeLocal(shiftData.end_time) : '');
        setDashcamChecked(shiftData.dashcam_checked);
        setCarInternalChecked(shiftData.car_internal_checked);
        setNotes(parseShiftNotes(shiftData.notes).text);

        // Every car of the shift's fleet, including ones off the road now: the
        // shift being corrected may be an old one.
        const { data: vehicleRows, error: vehiclesError } = await supabase
          .from('vehicles')
          .select('id, registration_number, make, model, status, mileage')
          .eq('organization_id', shiftData.organization_id)
          .order('registration_number');
        if (vehiclesError) setError('Could not load your vehicles. Refresh the page to change the car.');
        setVehicles((vehicleRows || []) as VehicleOption[]);
      } catch (err) {
        setError('Failed to load shift');
        console.error(err);
      } finally {
        setLoading(false);
      }
    };

    loadShift();
  }, [shiftId, supabase]);

  const formatDateTimeLocal = (dateStr: string) => {
    const date = new Date(dateStr);
    const offset = date.getTimezoneOffset();
    const localDate = new Date(date.getTime() - offset * 60 * 1000);
    return localDate.toISOString().slice(0, 16);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSaving(true);

    try {
      const mileage = parseInt(startingMileage, 10);
      if (isNaN(mileage) || mileage < 0) {
        throw new Error('Please enter a valid mileage');
      }

      let endKm: number | null = null;
      if (endingMileage.trim() !== '') {
        endKm = parseInt(endingMileage, 10);
        if (isNaN(endKm) || endKm < mileage) {
          throw new Error('Ending mileage must be a number no lower than the starting mileage');
        }
      }

      const updateData: Record<string, unknown> = {
        name,
        vehicle_id: vehicleId,
        starting_mileage: mileage,
        ending_mileage: endKm,
        start_time: new Date(startTime).toISOString(),
        dashcam_checked: dashcamChecked,
        car_internal_checked: carInternalChecked,
        notes: notes || null,
        // Empty end time = the shift is (re)opened.
        end_time: endTime ? new Date(endTime).toISOString() : null,
      };

      // The write goes through the server: RLS only lets admins update shifts,
      // so a staff member's direct update used to match zero rows while this
      // page still reported success.
      const res = await fetch(`/api/shifts/${shiftId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updateData),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error((json as { error?: string }).error || 'Failed to update shift');
      }

      const mileageNotes = (json as { mileage_notes?: string[] }).mileage_notes ?? [];
      setSuccess(['Shift updated successfully.', ...mileageNotes].join(' '));
      window.scrollTo({ top: 0, behavior: 'smooth' });
      setTimeout(() => {
        router.push(`/fleet/shifts/${shiftId}`);
        router.refresh();
      }, mileageNotes.length ? 5000 : 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update shift');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className={styles.form} style={{ padding: '40px', textAlign: 'center' }}>
        <p>Loading shift...</p>
      </div>
    );
  }

  if (!shift) {
    return (
      <div className={styles.form} style={{ padding: '40px', textAlign: 'center' }}>
        <p>Shift not found</p>
        <Link href="/fleet/shifts" className="btn btn-primary" style={{ marginTop: '16px' }}>
          Back to Shifts
        </Link>
      </div>
    );
  }

  const chosenVehicle = vehicles.find((v) => v.id === vehicleId);
  const vehicleChanged = vehicleId !== shift.vehicle_id;

  return (
    <div style={{ maxWidth: '800px' }}>
      <div className={styles.pageHeader}>
        <div className={styles.pageTitle}>
          <div className={styles.pageTitleMain}>
            <div className="fleetTitleRow">
              <FleetBackLink href={`/fleet/shifts/${shiftId}`} label="Back to shift" />
              <h2>Edit Shift</h2>
            </div>
            <span className={styles.subtitle}>
              <span className="badge badge-info">Editing</span>
              <span style={{ marginLeft: '8px', color: 'var(--text-muted)' }}>
                {shift.drivers?.full_name} • {shift.vehicles?.registration_number}
              </span>
            </span>
          </div>
        </div>
      </div>

      {error && (
        <div className="alert alert-danger" style={{ marginBottom: '16px' }}>
          {error}
        </div>
      )}

      {success && (
        <div className="alert alert-success" style={{ marginBottom: '16px' }}>
          {success}
        </div>
      )}

      <form onSubmit={handleSubmit}>
        <div className={styles.formSection}>
          <h3>Shift Details</h3>
          <div className={styles.formGrid}>
            <div className={styles.formGroup}>
              <label>Name on Shift</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>

            <div className={styles.formGroup}>
              <label htmlFor="shift-vehicle">Car used</label>
              <select
                id="shift-vehicle"
                value={vehicleId}
                onChange={(e) => setVehicleId(e.target.value)}
                required
              >
                {!vehicles.some((v) => v.id === shift.vehicle_id) && (
                  <option value={shift.vehicle_id}>
                    {shift.vehicles?.registration_number || 'Current car'}
                  </option>
                )}
                {vehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.registration_number} · {v.make} {v.model}
                    {v.status !== 'active' ? ` (${v.status.replace(/_/g, ' ')})` : ''}
                  </option>
                ))}
              </select>
              {vehicleChanged && chosenVehicle && (
                <small style={{ color: 'var(--text-muted)' }}>
                  {chosenVehicle.mileage != null
                    ? `Last recorded mileage: ${Number(chosenVehicle.mileage).toLocaleString()} km. `
                    : ''}
                  Check that the mileage on this shift is from {chosenVehicle.registration_number}.
                </small>
              )}
            </div>

            <div className={styles.formGroup}>
              <label>Starting Mileage (km)</label>
              <input
                type="number"
                value={startingMileage}
                onChange={(e) => setStartingMileage(e.target.value)}
                min="0"
                required
              />
            </div>

            <div className={styles.formGroup}>
              <label>Ending Mileage (km, leave empty if unknown)</label>
              <input
                type="number"
                value={endingMileage}
                onChange={(e) => setEndingMileage(e.target.value)}
                min="0"
              />
            </div>

            <div className={styles.formGroup}>
              <label>Start Time</label>
              <input
                type="datetime-local"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                required
              />
            </div>

            <div className={styles.formGroup}>
              <label>End Time (leave empty if still active)</label>
              <input
                type="datetime-local"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className={styles.formSection}>
          <h3>Pre-Shift Checks</h3>
          <div className={styles.formGrid}>
            <div className={styles.formGroup}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={dashcamChecked}
                  onChange={(e) => setDashcamChecked(e.target.checked)}
                  style={{ width: 'auto' }}
                />
                Dashcam Checked
              </label>
            </div>

            <div className={styles.formGroup}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={carInternalChecked}
                  onChange={(e) => setCarInternalChecked(e.target.checked)}
                  style={{ width: 'auto' }}
                />
                Car Internal Checked
              </label>
            </div>
          </div>
        </div>

        <div className={styles.formSection}>
          <h3>Notes</h3>
          <div className={styles.formGroup}>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Add any notes about this shift..."
              rows={4}
            />
          </div>
        </div>

        <div className={styles.formActions}>
          <Link href={`/fleet/shifts/${shiftId}`} className="btn btn-secondary">
            Cancel
          </Link>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>
    </div>
  );
}
