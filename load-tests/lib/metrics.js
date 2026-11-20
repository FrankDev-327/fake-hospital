import { Counter, Gauge, Rate, Trend } from 'k6/metrics';

/** Custom k6 metrics (also sent to Prometheus with the k6_ prefix). */

/** Time to open a whole chart: 7 reads a doctor's screen needs. */
export const chartOpen = new Trend('chart_open_duration', true);
/** Prescriptions the safety checks stopped, tagged reason = error code (prescription_blocked, ...). */
export const prescriptionsBlocked = new Counter('prescriptions_blocked');
/** result = admitted / bed_occupied / patient_already_admitted / other error code. */
export const admissions = new Counter('admissions_attempted');
/** booked / slot_taken. */
export const appointmentsBooked = new Counter('appointments_attempted');
/** By HTTP status; result=DUPLICATE means a retried tap created a SECOND dose (must stay 0). */
export const dosesRecorded = new Counter('doses_recorded');
/** Critical lab values entered (each must raise an alert and escalate if not acknowledged). */
export const criticalResults = new Counter('critical_results_entered');
/** After the load: features not "ok" on the gateway's /status (must be 0). */
export const featuresNotOk = new Gauge('features_not_ok_after_load');
/** Requests that failed with 5xx (separate from expected 409/422). */
export const serverErrors = new Rate('server_errors');
