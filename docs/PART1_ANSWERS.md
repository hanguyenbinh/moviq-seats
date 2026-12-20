# Part 1 — Written questions (draft, 2026-12-19)

Context for all answers: since mid-2026 I have worked as a fullstack engineer on **Linkz Asia**
(a B2B commerce and payments platform for Southeast Asian SMEs: catalogues, orders, invoices,
online/offline payments, KYC). Stack: NestJS + MikroORM + PostgreSQL (API), React + Vite (web app),
Next.js (shared login), Kotlin/Spring (identity service), Jest/Vitest/Playwright. I use Claude Code
every day, inside a spec-driven flow I set up myself (specify → clarify → plan → tasks → implement),
with project rules, subagents (planner, coder, reviewer, QC) and a per-repo RAG over our docs.

> Status: DRAFT written from my dev diary. Every story below is from real work; check wording,
> and remove anything you consider confidential before sending.

---

## 1. Describe a time the requirements were unclear. What did you do?

The ticket "Your role" (LV4-206) asked us to replace the department options in the company form
with "roles", but no role list was given, and KYC onboarding already stored a fixed
"Founder / Owner". Instead of inventing a list, I shipped the parts that were clear, marked the
ticket "blocked", and wrote a short note with the two concrete options for the product owner (lock
Founder / Owner, or supply a list). When the list came back in Jira and Figma, I found a second open
point the ticket did not mention: 3,743 existing companies had no role and 10 had old free-text
values. I proposed a mapping (`null` → Others + "Unknown", old text → Others + that text), posted it
on the ticket for confirmation, and only then wrote the migration — with a test and before/after row
counts on a local copy of the data.

## 2. Tell us about a time AI-generated code was wrong or risky. How did you catch it and what did you do?

Two cases changed how I work. First, an AI session reported a bug fix (a variant-selection key
collision) as "done" in my dev log, with file and line references — but when I checked the next day,
none of the changes existed in the code. I caught it because I re-opened the files before building on
top of it; I marked the entry "retracted" and since then I never accept "done" without the test run or
the diff. Second, on a payment-fee consistency fix, the AI produced code that "worked" and passed tests
but quietly widened the scope: new 404s after a buyer change, and the virtual-account bank also
choosing the fee band and gateway. On money code that is a risk, not a bonus, so I reverted the whole
change, kept a backup of the diff, and redid it with a plan that listed exactly which behaviour may
change. Both lessons became written rules my AI setup must follow (evidence before "done",
behaviour changes only when the plan names them).

## 3. What is the fastest you have shipped something real? What did you choose to skip or defer?

In a local load test, an unreachable notification server held all 10 database connections
"idle in transaction" for over two minutes and stalled the whole API. The cause: our outbox worker
called external services (email, WhatsApp) inside a DB transaction with no timeout. In one day I
moved the external calls out of the transaction into their own queue, added a 10-second deadline per
call, and did the same for payment-gateway cancels that were holding an invoice lock — with red/green
unit tests, the full suite (9,156 tests) and the full end-to-end suite green; it is in production now.
What I deferred: an audit had found 12 other places with the same pattern but lower risk. I listed them
in a separate ticket instead of fixing everything at once, so the urgent fix stayed small and easy to
review.

## 4. How do you keep quality high when AI makes it easy to produce a lot of code quickly?

I make the AI slower in the places that matter and faster everywhere else. Every non-trivial change
goes through a written spec and plan first; the plan starts with the tests (happy, negative,
validation, edge) and must cite the code (`file:line`) or the source-of-truth doc for every step.
Tests are written red first, and nothing is "done" without the command and the pass count. Before a
refactor I record characterisation tests of current behaviour, so the result must show "0 changed"
except the cases we decided to fix. A separate reviewer agent with a fresh context reviews money, auth
and transaction code, and Playwright e2e runs on desktop and mobile before a PR. Finally, I keep the
diff small: scope creep from the AI is reverted, not merged.

---

## Links / what I have shipped

The Linkz Asia repositories are private (company GitHub organisation), so I cannot share them.
What I built and my role:

- **Payments and settlement (API + web):** invoice payments, payment links, offline "Mark as Paid",
  fees; fixed race conditions so order status settles in the same transaction as the payment.
- **Reliability:** transactional outbox, external calls outside DB transactions, gateway timeouts.
- **Architecture refactor:** moved ~20 API modules to ports / use cases with characterisation tests
  (recorded request/response cases per module, 0 unintended behaviour changes).
- **Upgrades and security:** upgraded the API's NestJS and its libraries (now NestJS 11, MikroORM 7); took the
  web app's `npm audit` from 64 vulnerabilities (4 critical, 22 high) to 0, including the zod 4 migration, with the
  same type-check and unit-test results as before.
- **Token handling ("TokenKeeper"):** a front-end adapter that owns the access token in one place: getting it,
  refreshing it, handling a 401, a page reload and logout.
- **End-to-end testing:** Playwright suites for the web app, run on desktop and mobile viewports before each PR
  (onboarding and KYC, catalogues, cart, bulk upload, payments).
- **V3 technical debt:** audited every API route, removed dead V3 routes and services (with tests guarding each
  removal) and moved V4 flows off the V3 tables.
- **AI engineering setup:** the spec-driven Claude Code workflow, subagents, project rules and RAG
  used daily by me.

GitHub: https://github.com/hanguyenbinh · this assessment: https://github.com/hanguyenbinh/moviq-seats
