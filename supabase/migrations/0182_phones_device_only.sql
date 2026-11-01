-- Phones without a number: the "Android device only" choice in the create form.
--
-- A phone used to be a Twilio number AND a Genymotion device, always. Now the
-- number is optional: a device-only phone is the same row, the same step function,
-- the same per-minute metering, with no number bought and no monthly rent. The
-- marker is the absence of a country — `country_code is null` IS "no number"
-- (server/utils/phones/advance.ts reads it through phoneHasNumber), so there is no
-- second flag that could disagree with it, and the owner's explicit-column select
-- needs no new column.
--
-- Apply BEFORE the code that inserts device-only rows. Until then the insert
-- fails the old NOT NULL and the create route answers 503; phones with a number
-- are unaffected either way.

alter table public.phones alter column country_code drop not null;
alter table public.phones alter column number_type drop not null;

-- Country and type travel together, and a phone with no country can never hold a
-- number: a device-only row that somehow got a Twilio SID would be rent nobody
-- charges for.
alter table public.phones drop constraint if exists phones_number_shape_check;
alter table public.phones
  add constraint phones_number_shape_check
  check (
    (country_code is null) = (number_type is null)
    and (country_code is not null or (twilio_number_sid is null and phone_number is null))
  );
