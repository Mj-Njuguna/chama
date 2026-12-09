import type { Deps } from '../m2/deps';
import type { LoansApi } from './api';

/** What the loan screens need: the phase-2 deps plus the loans API. */
export type LoanDeps = Deps & { readonly loans: LoansApi };

/** Query keys. Everything under ['loans', chamaId] is refreshed after any loan write. */
export const loanKeys = {
  eligibility: (chamaId: string) => ['loans', chamaId, 'eligibility'] as const,
  mine: (chamaId: string) => ['loans', chamaId, 'mine'] as const,
  open: (chamaId: string) => ['loans', chamaId, 'open'] as const,
  detail: (chamaId: string, loanId: string) => ['loans', chamaId, 'detail', loanId] as const,
  requests: (chamaId: string) => ['loans', chamaId, 'guarantor-requests'] as const,
  book: (chamaId: string) => ['loans', chamaId, 'book'] as const,
};
