import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireRole } from '@/lib/auth/session';
import { requireModule } from '@/lib/modules/guard';
import { createClient } from '@/lib/supabase/server';
import { getFleetSettings } from '@/lib/settings/server';
import FleetShell from '@/components/fleet/FleetShell';
import FleetBackLink from '@/components/fleet/FleetBackLink';
import ClickableImage from '@/components/shared/ClickableImage';
import { signStorageUrls } from '@/lib/storage/signed';
import { parseShiftNotes } from '@/lib/shifts/notes';
import styles from '@/components/admin/AdminForms.module.css';
import shiftStyles from '../shifts.module.css';
import { can, requirePermission } from '@/lib/permissions';

interface ShiftWithRelations {
  id: string;
  driver_id: string;
  vehicle_id: string;
  name: string;
  starting_mileage: number;
  ending_mileage: number | null;
  start_time: string;
  end_time: string | null;
  front_image_url: string | null;
  left_image_url: string | null;
  right_image_url: string | null;
  back_image_url: string | null;
  end_image_urls: string[] | null;
  dashcam_checked: boolean;
  car_internal_checked: boolean;
  notes: string | null;
  created_at: string;
  drivers: { id: string; full_name: string } | null;
  vehicles: { id: string; registration_number: string; make: string; model: string } | null;
}

interface PageProps {
  params: Promise<{ id: string }>;
}

/**
 * Shift Detail Page - View details of a specific driver shift (Go Online record)
 */
export default async function ShiftDetailPage({ params }: PageProps) {
  const { id } = await params;
  const user = await requireRole(['admin', 'staff']);
  // Checks the fleet doesn't ask for (Settings → Shifts) aren't shown as "not checked".
  const fleetSettings = await getFleetSettings(user.organization_id);
  await requireModule(user.organization_id, 'rostering');
  await requirePermission(user, 'shifts', 'view');
  const canEdit = await can(user, 'shifts', 'edit');
  const supabase = await createClient();

  const timeZone = process.env.NEXT_PUBLIC_TIME_ZONE || 'Europe/Malta';

  const { data: shift, error } = await supabase
    .from('driver_shifts')
    .select(`
      *,
      drivers:driver_id (id, full_name),
      vehicles:vehicle_id (id, registration_number, make, model)
    `)
    .eq('id', id)
    .eq('organization_id', user.organization_id)
    .single();

  if (error || !shift) {
    notFound();
  }

  const shiftData = shift as ShiftWithRelations;

  const notes = parseShiftNotes(shiftData.notes);
  const storedPhotos = [
    { title: 'Start of shift', url: shiftData.front_image_url, label: 'Front' },
    { title: 'Start of shift', url: shiftData.back_image_url, label: 'Back' },
    { title: 'Start of shift', url: shiftData.left_image_url, label: 'Left side' },
    { title: 'Start of shift', url: shiftData.right_image_url, label: 'Right side' },
    ...notes.damagePhotos.map((url, i) => ({ title: 'Damage reported by the driver', url, label: `Damage ${i + 1}` })),
    ...(shiftData.end_image_urls ?? []).map((url, i) => ({ title: 'End of shift', url, label: `End ${i + 1}` })),
  ].filter((p): p is { title: string; url: string; label: string } => Boolean(p.url));

  // The shift-images bucket is private — swap the stored URLs for signed ones.
  // The row was just read under RLS, so the caller is authorised. An hour, so
  // photos still open when the page has been left on screen for a while.
  const signed = await signStorageUrls(storedPhotos.map((p) => p.url), 'shift-images', 3600);
  const photos = storedPhotos.flatMap((p) => {
    const src = signed.get(p.url);
    return src ? [{ ...p, src }] : [];
  });
  const photoGroups = ['Start of shift', 'Damage reported by the driver', 'End of shift']
    .map((title) => ({ title, photos: photos.filter((p) => p.title === title) }))
    .filter((g) => g.photos.length > 0);
  const missingPhotos = storedPhotos.length - photos.length;

  const formatDateTime = (dateStr: string) => {
    return new Date(dateStr).toLocaleString('en-GB', {
      timeZone,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('en-GB', {
      timeZone,
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });
  };

  const formatTime = (dateStr: string) => {
    return new Date(dateStr).toLocaleTimeString('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const isActiveShift = !shiftData.end_time;

  return (
    <FleetShell user={user} title="Shift Details">
      <div className={styles.pageHeader}>
        <div className={styles.pageTitle}>
          <div className={styles.pageTitleMain}>
            <div className="fleetTitleRow">
              <FleetBackLink href="/fleet/shifts" label="Back to shifts" />
              <h2>Shift Details</h2>
            </div>
            <span className={styles.subtitle}>
              <span className={`badge ${isActiveShift ? 'badge-success' : 'badge-secondary'}`}>
                {isActiveShift ? 'Active' : 'Completed'}
              </span>
              <span style={{ marginLeft: '8px', color: 'var(--text-muted)' }}>
                {formatDate(shiftData.start_time)}
              </span>
            </span>
          </div>
        </div>
        {canEdit && (
          <div className={styles.pageActions}>
            <Link href={`/fleet/shifts/${shiftData.id}/edit`} className="btn btn-primary">
              Edit Shift
            </Link>
          </div>
        )}
      </div>

      {/* Quick Stats */}
      <div className={styles.statsRow}>
        <div className={styles.statItem}>
          <div className="value">
            {shiftData.drivers?.full_name || 'Unknown'}
          </div>
          <div className="label">Driver</div>
        </div>

        <div className={styles.statItem}>
          <div className="value">
            {shiftData.vehicles?.registration_number || 'Unknown'}
          </div>
          <div className="label">Vehicle</div>
        </div>

        <div className={styles.statItem}>
          <div className="value">
            {shiftData.starting_mileage.toLocaleString()} km
          </div>
          <div className="label">Starting Mileage</div>
        </div>

        <div className={styles.statItem}>
          <div className="value">
            {isActiveShift ? 'In Progress' : 'Ended'}
          </div>
          <div className="label">Status</div>
        </div>
      </div>

      {/* Shift Information */}
      <div className={styles.detailCard}>
        <h3>Shift Information</h3>
        <div className={styles.detailGrid}>
          <div className={styles.detailItem}>
            <span className={styles.detailLabel}>Name on Shift</span>
            <span className={styles.detailValue}>{shiftData.name}</span>
          </div>
          <div className={styles.detailItem}>
            <span className={styles.detailLabel}>Driver</span>
            <span className={styles.detailValue}>
              {shiftData.drivers ? (
                <Link href={`/fleet/drivers/${shiftData.drivers.id}`} className={styles.detailLink}>
                  {shiftData.drivers.full_name}
                </Link>
              ) : (
                <span className={styles.empty}>Unknown</span>
              )}
            </span>
          </div>
          <div className={styles.detailItem}>
            <span className={styles.detailLabel}>Start Time</span>
            <span className={styles.detailValue}>{formatDateTime(shiftData.start_time)}</span>
          </div>
          <div className={styles.detailItem}>
            <span className={styles.detailLabel}>End Time</span>
            <span className={`${styles.detailValue} ${!shiftData.end_time ? styles.empty : ''}`}>
              {shiftData.end_time ? formatDateTime(shiftData.end_time) : (
                <span className="badge badge-success">Active</span>
              )}
            </span>
          </div>
          <div className={styles.detailItem}>
            <span className={styles.detailLabel}>Starting Mileage</span>
            <span className={styles.detailValue}>{shiftData.starting_mileage.toLocaleString()} km</span>
          </div>
          {shiftData.ending_mileage != null && (
            <div className={styles.detailItem}>
              <span className={styles.detailLabel}>Ending Mileage</span>
              <span className={styles.detailValue}>{shiftData.ending_mileage.toLocaleString()} km</span>
            </div>
          )}
        </div>
      </div>

      {/* Vehicle Information */}
      <div className={styles.detailCard}>
        <h3>Vehicle Information</h3>
        <div className={styles.detailGrid}>
          <div className={styles.detailItem}>
            <span className={styles.detailLabel}>Registration Number</span>
            <span className={styles.detailValue}>
              {shiftData.vehicles ? (
                <Link href={`/fleet/vehicles/${shiftData.vehicles.id}`} className={styles.detailLink}>
                  {shiftData.vehicles.registration_number}
                </Link>
              ) : (
                <span className={styles.empty}>Unknown</span>
              )}
            </span>
          </div>
          <div className={styles.detailItem}>
            <span className={styles.detailLabel}>Make & Model</span>
            <span className={`${styles.detailValue} ${!shiftData.vehicles ? styles.empty : ''}`}>
              {shiftData.vehicles 
                ? `${shiftData.vehicles.make} ${shiftData.vehicles.model}` 
                : 'Unknown'}
            </span>
          </div>
        </div>
      </div>

      {/* Pre-Shift Checks */}
      <div className={styles.detailCard}>
        <h3>Pre-Shift Checks</h3>
        <div className={styles.detailGrid}>
          {(fleetSettings['shifts.check_dashcam'] || shiftData.dashcam_checked) && (
          <div className={styles.detailItem}>
            <span className={styles.detailLabel}>Dashcam Check</span>
            <span className={styles.detailValue}>
              <span className={`badge ${shiftData.dashcam_checked ? 'badge-success' : 'badge-secondary'}`}>
                {shiftData.dashcam_checked ? '✓ Checked' : '✗ Not Checked'}
              </span>
            </span>
          </div>
          )}
          {(fleetSettings['shifts.check_interior'] || shiftData.car_internal_checked) && (
          <div className={styles.detailItem}>
            <span className={styles.detailLabel}>Car Internal Check</span>
            <span className={styles.detailValue}>
              <span className={`badge ${shiftData.car_internal_checked ? 'badge-success' : 'badge-secondary'}`}>
                {shiftData.car_internal_checked ? '✓ Checked' : '✗ Not Checked'}
              </span>
            </span>
          </div>
          )}
          {!fleetSettings['shifts.check_dashcam'] && !fleetSettings['shifts.check_interior'] && !shiftData.dashcam_checked && !shiftData.car_internal_checked && (
            <span className={styles.detailValue}>Your fleet doesn’t ask for pre-shift checks.</span>
          )}
        </div>
      </div>

      {/* Vehicle Images */}
      <div className={styles.detailCard}>
        <h3>Vehicle Images</h3>
        {storedPhotos.length === 0 && (
          <p className="text-muted">No vehicle images were uploaded for this shift.</p>
        )}
        {photos.length > 0 && (
          <p className="text-muted" style={{ marginBottom: '16px', fontSize: 'var(--font-sm)' }}>
            Click on an image to view fullscreen
          </p>
        )}
        {photoGroups.map((group) => (
          <div key={group.title} style={{ marginBottom: '20px' }}>
            <h4 style={{ marginBottom: '10px' }}>{group.title}</h4>
            <div className={shiftStyles.imageGrid}>
              {group.photos.map((photo) => (
                <ClickableImage
                  key={photo.src}
                  src={photo.src}
                  alt={`${group.title}: ${photo.label}`}
                  className={shiftStyles.imageItem}
                  labelClassName={shiftStyles.imageLabel}
                  label={photo.label}
                />
              ))}
            </div>
          </div>
        ))}
        {missingPhotos > 0 && (
          <p className="text-muted">
            {missingPhotos} {missingPhotos === 1 ? 'photo' : 'photos'} could not be loaded. Refresh the page to try again.
          </p>
        )}
      </div>

      {/* Notes */}
      {notes.text && (
        <div className={styles.detailCard}>
          <h3>Notes</h3>
          <p className={styles.notesContent}>{notes.text}</p>
        </div>
      )}

      {/* Record Information */}
      <div className={styles.detailCard}>
        <h3>Record Information</h3>
        <div className={styles.detailGrid}>
          <div className={styles.detailItem}>
            <span className={styles.detailLabel}>Shift ID</span>
            <span className={styles.detailValue} style={{ fontFamily: 'monospace', fontSize: 'var(--font-xs)' }}>
              {shiftData.id}
            </span>
          </div>
          <div className={styles.detailItem}>
            <span className={styles.detailLabel}>Created At</span>
            <span className={styles.detailValue}>
              {formatDateTime(shiftData.created_at)}
            </span>
          </div>
        </div>
      </div>
    </FleetShell>
  );
}
