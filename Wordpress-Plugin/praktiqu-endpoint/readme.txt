=== PraktiQU Endpoint ===
Contributors: praktiquteam
Tags: authentication, rest-api, jwt, sso
Requires at least: 6.0
Tested up to: 6.5
Requires PHP: 7.4
Stable tag: 1.12.1
License: Proprietary
License URI: https://praktiqu.local/license

Service-to-service REST endpoint for the PraktiQU Next.js app. Verifies WordPress user credentials, changes passwords, and emits signed webhooks for user-state changes.

== Description ==

PraktiQU is a Next.js Psychology Practice Management System that runs alongside WordPress on a shared MySQL instance. This plugin is the bridge: it exposes a small, hardened REST API that the PraktiQU backend calls for credential verification, password changes, and identity lookups.

The plugin is intentionally minimal. It does NOT replace the KiviCare plugin, nor does it provide any user-facing UI. All functionality is REST-only and protected by a shared service token.

== Endpoints ==

All endpoints live under the `/wp-json/praktiqu/v1/` namespace and require the `X-PraktiQU-Service-Token` request header.

* `POST /authenticate` — verify email + password, return user identity
* `GET  /users/{id}` — get user identity by WordPress user ID
* `POST /users/lookup` — get user identity by email
* `POST /users/{id}/change-password` — change a user's password
* `GET  /health` — liveness probe
* `POST /payments/order` — create a WooCommerce order for an appointment or bill
* `GET  /payments/order/{id}` — read WooCommerce order status
* `GET|PUT /clinics/{id}/payment-settings` — one clinic's international payment settings

== Configuration ==

1. Add a long random service token to `wp-config.php`:
   ```php
   define('PRAKTIQU_SERVICE_TOKEN', 'PASTE-A-LONG-RANDOM-STRING-HERE');
   ```
   Generate with: `openssl rand -base64 48`

2. Set the matching token in the PraktiQU Next.js app's `.env`:
   ```
   WORDPRESS_SERVICE_TOKEN=PASTE-A-LONG-RANDOM-STRING-HERE
   ```

3. Optionally, configure the PraktiQU webhook URL in **Settings → PraktiQU Endpoint** to receive signed notifications when user state changes on this WordPress site (password resets, role changes, deactivations, deletions, failed logins).

== Security ==

* Service token is constant-time compared (`hash_equals`).
* Failed authentication runs a dummy `wp_check_password` to mitigate user-enumeration timing.
* No data is stored outside the standard WordPress user / usermeta tables, plus two custom usermeta keys:
  * `praktiqu_user_status` — `'active'` | `'inactive'` | `'blocked'`
  * `praktiqu_password_changed_at` — MySQL datetime; updated on every password change
* Webhooks are signed with HMAC-SHA256 over the JSON body; receivers must verify the signature in `X-PraktiQU-Webhook-Signature`.

== Changelog ==

= 1.12.1 =
* Action Scheduler runs only from WP-Cron (the every-minute CLI cron); its async loopback runner is switched off. On 2026-12-15 that runner died mid-batch and left praktiqu_booking_unpaid_cancel failed after 300 s, and the same kind of death leaked the queue claims.

= 1.12.0 =
* PUT /doctors/{id} accepts google_map_url, stored in basic_data as KiviCare's
  Edit Doctor form stores it (https only, via esc_url_raw). '' clears it.
* PUT /doctors/{id} accepts signature: a data:image/png;base64 URL written to
  doctor_signature; '' removes it. Anything else answers 400
  praktiqu_invalid_signature and writes nothing.
* timezone: '' on PUT /doctors/{id} now removes the meta (it was ignored).

= 1.11.0 =
* PUT /doctors/{id} accepts specialty_ids: ids of active specializations in
  wp_kc_static_data, stored in basic_data.specialties as KiviCare's {id, label}
  objects. An unknown or inactive id answers 400 praktiqu_invalid_specialty and
  writes nothing.
* specialty_ids is capped at 20 distinct ids (400 praktiqu_invalid_specialty).
* profile_image: 0 on PUT /doctors/{id} removes the photo.
* POST /media context=profile-photo: JPG/PNG/WebP only, stored in the public
  kivicare-uploads folder.

= 1.10.2 =
* A professional created through POST /doctors now gets KiviCare's welcome email
  with their password, and the site admin gets the new-user notice. The
  kc_doctor_save payload lacked `id` (it only had `user_id`); KiviCare's listeners
  read `id` and silently sent nothing. The payload also carries `clinic_id`, as
  KiviCare's own does.

= 1.10.1 =
* SIP/SIK (registration_number) is optional on POST /doctors. Empty or absent
  creates the professional without one and writes no meta row. On PUT, an empty
  registration_number deletes it. A non-empty number is still checked for
  uniqueness.

= 1.10.0 =
* Session packages: a WooCommerce order for a package purchase carries the meta
  praktiqu_package_purchase_id (from the packagePurchaseId input). is_praktiqu_order()
  recognises it, and the payment webhook payload carries packagePurchaseId. Without
  this, a package payment never reaches PraktiQU and the purchase never activates.
* New job hook praktiqu_package_unpaid_cancel. PraktiQU schedules it when a package
  purchase is created; it calls back with package.unpaid_cancel { purchaseId }, and
  PraktiQU releases the purchase if it is still unpaid.

= 1.9.1 =
* Online (telemed) bookings now confirm to client and professional
  (TelemedBookingMail). KiviCare sends book_appointment / doctor_book_appointment
  only when no booked service is telemed, and leaves telemed bookings to the
  Zoom/Meet add-on's link mail; PraktiQU's Meet links come from the Next.js Google
  sync, so a paid online booking (or its approval) reached only the clinic. On
  kc_after_create_appointment and kc_appointment_payment_completed (priority 20)
  the two mails are queued through KiviCare's own sender, so templates, the
  praktiqu_* phone keys and the English copies all apply. Nothing is sent while
  PENDING or CANCELLED, for a non-telemed booking (KiviCare sent both) or when a
  Zoom/Meet link is stored (KiviCare mailed the link). "Telemed" is KiviCare's own
  lookup: the first service-doctor mapping of each booked service.

= 1.9.0 =
* Patients carry an email language: POST/PUT /patients and adopt_existing accept
  `language` ('id' | 'en'), stored as usermeta `praktiqu_lang`. It is written before
  kc_patient_save, so the welcome mail is already in that language. Other values are
  ignored; a request without it leaves the stored value alone.
* KiviCare patient emails follow that language (EmailLanguage). For a patient whose
  praktiqu_lang is 'en', the template lookup is pointed at the English copy
  `kivicare_<slug>_en`: patient_register, book_appointment, payment_confirmation,
  meet_link, zoom_link, cancel_appointment (patient copy only) and
  book_appointment_reminder. No copy = the Indonesian template, as before. Doctor and
  staff emails are never switched.
* The seven English copies are created once on `init` (option
  praktiqu_email_en_seeded) and can be edited in KiviCare's email template screen.
  Existing copies are never overwritten. Not covered: KiviCare Pro's reminder and the
  WooCommerce/Xendit order emails.

= 1.8.6 =
* New POST /appointments/{id}/reschedule: moves a booked or pending appointment
  to a new slot under the professional's schedule lock (Schedule_Write::move),
  keeping its length, id, payment and approval. The caller sends the row as it
  read it (`expected`); a row that changed since answers 409
  praktiqu_schedule_stale, a taken slot 409 praktiqu_schedule_conflict, the
  same slot 400 praktiqu_schedule_unchanged, a past time 422
  praktiqu_schedule_unavailable. None of them writes anything.
* After the move, its Google Meet / Zoom event and KiviCare Pro Google Calendar
  event (when it has one) are moved too, and a pending KiviCare reminder keeps
  its distance from the session. A failed step does not undo the move: it is
  reported in `sync` and retried by the new praktiqu_schedule_outbox_sweep
  action (every 5 minutes), which registers itself on the first request.
* Needs the wp_praktiqu_schedule_outbox table
  (prisma/manual/2026-10-19-schedule-sync-outbox.sql) before it can move
  anything; without it a reschedule answers 500 and changes nothing.

= 1.8.5 =
* POST /appointments checks the slot itself, under the professional's schedule
  lock (MySQL GET_LOCK praktiqu_doc_schedule_<doctor_id>), before KiviCare
  writes the row. PraktiQU's own check runs a request earlier, so two bookings
  for one slot could both pass it and both be written. A taken slot now answers
  409 praktiqu_schedule_conflict, a lock still held after 5 seconds 503
  praktiqu_schedule_busy, and a failed check 500 praktiqu_schedule_db_error;
  none of them writes anything or fires a hook. Only BOOKED, PENDING and
  CHECK_IN bookings are checked, and those now need end_time (400 without).
  Schedule_Write::move() takes the same lock, so a booking and a reschedule
  cannot land on one slot either. Safe in either order with the Next.js
  release: an older PraktiQU reports the 409 as a refused booking instead of
  "slot no longer available", but nothing is double-booked.

= 1.8.4 =
* POST /appointments/{id}/status takes an optional expect_status: the write
  becomes a compare-and-set. A row that no longer has that status answers 409
  praktiqu_status_conflict (with current_status) and is left alone; a row
  already at the requested status answers 200 with claimed: false and fires no
  hook. PraktiQU's psychologist approval sends it, so an approval landing after
  a cancellation can no longer rewrite CANCELLED as BOOKED. Callers that do not
  send it behave exactly as in 1.8.3, so this version is safe to deploy first.

= 1.8.3 =
* New job hook praktiqu_approval_reminder. PraktiQU schedules it when a paid
  booking waits for its psychologist's approval; when it fires the plugin calls
  back with approval.reminder and PraktiQU reminds the psychologist, escalates
  to the clinic admin once, and schedules the next run. Without the new Next.js
  nothing enqueues it, so this version is safe to deploy first.

= 1.8.2 =
* POST /patients accepts an optional `adopt_existing` flag. When the email already
  belongs to an account whose every role is `customer` or `subscriber` (WooCommerce
  sign-ups), the patient role is added to that account — the WooCommerce role stays —
  instead of answering 409. Name and phone only fill empty fields, the clinic mapping
  is added, and kc_patient_update fires (not kc_patient_save, so no welcome email with
  a new password). The response is the usual patient payload plus `adopted`. Staff
  accounts, site editors and accounts with no role still answer 409. Without the flag
  nothing changes. Fixes clinic staff being unable to book a client whose email was
  "already registered".

= 1.8.1 =
* Paid public bookings now send KiviCare's booking emails to patient, doctor and
  clinic. POST /appointments/{id}/status accepts an optional
  `payment` { gateway, wc_order_id, transaction_id }; when it rides on status 1 and
  the row is PENDING, the row is claimed with a conditional UPDATE and
  kc_appointment_payment_completed fires once — a second or concurrent confirmation
  of the same order fires nothing. Before, a paid booking (created PENDING, so
  kc_after_create_appointment was skipped) reached only kc_appointment_status_update,
  whose sole listener handles check-in/check-out. A plain status change, including a
  staff approval of an unpaid booking, behaves as in 1.8.0. A listener that throws
  is logged and does not fail the request. The response gains `payment_confirmed`.
* New email placeholders {{praktiqu_client_phone}} and {{praktiqu_professional_phone}},
  answered through kivicare_custom_email_key_value from the user's basic_data →
  mobile_number (empty string when missing or unreadable, never the literal key; only
  phone characters are kept). KiviCare's own {{patient_contact_number}} /
  {{doctor_contact_number}} are empty for nearly everyone (core reads a usermeta
  KCPatient::save() never writes, then maps from a field its data lacks) and cannot be
  overridden, so templates must switch keys — see
  docs/deploy/email-phone-keys-runbook.md. Both keys are offered in KiviCare's template
  editor via kivicare_template_dynamic_keys.

= 1.8.0 =
* New POST /clinic-admins creates the admin account of a clinic the Next.js app
  just created: wp_insert_user with the kiviCare_clinic_admin role, a conditional
  claim of wp_kc_clinics.clinic_admin_id (only while it is 0), KiviCare's
  clinic_admin_registration email (WordPress's new-user email as fallback) and the
  kivicare_clinic_admin_registered action. Answers 400 praktiqu_invalid_email /
  praktiqu_invalid_name / praktiqu_missing_clinic, 404 praktiqu_clinic_not_found,
  409 praktiqu_clinic_has_admin / praktiqu_email_taken. The password is never
  returned.

= 1.7.0 =
* International clinics. New GET|PUT /clinics/{id}/payment-settings stores one
  clinic's flag, FX rate, markup and fixed fee as a JSON string in the
  praktiqu_endpoint_clinic_{id}_payment option (autoload off). PUT answers 404
  clinic_not_found, 400 invalid_settings, 422 fx_rate_required or 500
  save_failed.
* POST /payments/order accepts an optional `charge` object for paypal/card:
  the USD lines PraktiQU already computed. The order is built from them as
  given, after checking the shape (400 invalid_charge) and that the clinic is
  international (409 clinic_not_international). If the WooCommerce total
  differs from charge.total the order is cancelled before PayPal is contacted
  (502 charge_mismatch). New order meta: praktiqu_clinic_id,
  praktiqu_fixed_fee_idr, praktiqu_fx_source. Without `charge` the old global
  rate path still runs; it is kept only for the deploy transition. A
  present-but-null `charge` is rejected with 400 invalid_charge (WordPress
  core treats a null param as absent, so the plugin checks it itself).
* The wp-admin FX rate and markup are now the global defaults, and the rate
  must be from 1,000 to 100,000 rupiah per 1 USD, written with digits only.
* Uninstall also removes every per-clinic payment option.
* Requires WooCommerce -> Settings -> General -> "Enable tax rates and
  calculations" OFF. With it on, WooCommerce adds its own tax to every
  charged order, the total no longer matches charge.total, and each such
  order is cancelled with charge_mismatch.

= 1.6.8 =
* Security (SEC-9): POST /authenticate checks the password BEFORE the
  account status. A wrong password for an inactive or blocked account now
  answers 401 invalid_credentials like any other wrong password, instead of
  403 inactive, which let anyone learn an account was deactivated without
  knowing its password. Only a correct password reveals the inactive state.

= 1.6.7 =
* New job hook praktiqu_booking_unpaid_cancel. PraktiQU schedules it when a
  guest booking is created; when it fires the plugin calls back with
  booking.unpaid_cancel and PraktiQU cancels the booking if it is still
  PENDING with no pending or paid payment. Guest bookings abandoned before
  checkout no longer hold their slot forever.

= 1.4.0 =
* Payment hand-off now returns the Xendit hosted invoice URL (all enabled
  methods on one page) instead of the WooCommerce order-pay page. WC order is
  still created. Patients return to the app frontend on success via
  woocommerce_get_return_url.

= 1.3.0 =
* Added POST /media — sideload a file into the WordPress media library.

= 1.2.0 =
* Payments: Xendit-via-WooCommerce bridge. New /payments/order (create) and
  /payments/order/{id} (status) endpoints, praktiqu_payment_auto_cancel job,
  and a dedicated payment webhook URL/secret (independent of the general
  webhook secret) dispatching payment.completed/failed/expired.

= 1.0.0 =
* Initial release: authenticate, lookup, change-password, health endpoints; webhook dispatcher on user-state changes; admin settings page.
