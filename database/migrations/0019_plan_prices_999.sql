-- 0019 Launch prices end in 999 (Owen, 2026-12-15): Essential R2,999 (unchanged), Professional R7,499 (was
-- R7,500), Business R14,999 (was R15,000) a month. Every plan gets slightly cheaper, none more expensive.
-- Changes only the version-1 rows that still hold the old placeholder price, so re-running it, or a price that
-- was already changed by hand, is left alone. The rows stay 'draft' (launch pricing being validated). Onboarding
-- fees are unchanged.

update public.plan_catalog
   set monthly_fee_zar = 7499.00
 where code = 'professional' and version = 1 and monthly_fee_zar = 7500.00;

update public.plan_catalog
   set monthly_fee_zar = 14999.00
 where code = 'business' and version = 1 and monthly_fee_zar = 15000.00;
