---
name: Account health
description: Explains ad account statuses that stop delivery (disabled, unsettled, risk review) and the recovery steps.
rules: [account_status]
platform: meta
---
Account status codes from Meta:
- 2 Disabled — usually policy (repeated disapprovals, suspicious activity) or payment risk. Check Account Quality for the reason and request a review there.
- 3 Unsettled — a payment failed. Update the payment method in Billing and pay the outstanding balance; delivery resumes after.
- 7 Pending risk review / 8 Pending settlement — Meta is reviewing; delivery is paused or limited. Usually wait, make sure payment info and business verification are complete.
- 9 In grace period — payment failed but ads still run for a short time. Fix billing now before ads stop.
- 100 Pending closure / 101 Closed — account is being closed; move campaigns to another account if the client is still active.

This is always urgent: every campaign in the account is affected. Recommended actions should name who owns the fix (client's card holder for billing, the agency admin for appeals) and the exact screen (Billing & payments, Account Quality).
