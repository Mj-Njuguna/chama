import type { M2Client, M2Schemas } from '../../api/m2Client';
import { bearer, runCall } from '../../auth/apiCall';
import type { AuthedCall } from '../../auth/tokenManager';

export type PaymentLinking = M2Schemas['LinkingOut'];
export type PaymentLinkingUpdate = M2Schemas['LinkingInRequest'];
export type StkRequest = M2Schemas['StkRequest'];
export type StkStatus = M2Schemas['StkStatusEnum'];
export type Payment = M2Schemas['Payment'];
export type UnallocatedPayment = M2Schemas['UnallocatedPayment'];
export type Receipt = M2Schemas['ReceiptOut'];
export type Cycle = M2Schemas['Cycle'];
export type Obligation = M2Schemas['Obligation'];
export type Collection = M2Schemas['Collection'];
export type CollectionMember = M2Schemas['CollectionRow'];
export type MembersBehind = M2Schemas['MembersBehind'];
export type MemberBehind = M2Schemas['MemberBehind'];
export type StatementEntry = M2Schemas['StatementEntry'];
export type Cashbook = M2Schemas['Cashbook'];
export type CashbookTransaction = M2Schemas['CashbookEntry'];
export type Waiver = M2Schemas['Waiver'];
export type Expense = M2Schemas['ExpenseOut'];
export type ExpenseIn = M2Schemas['ExpenseInRequest'];
export type ExpenseStatus = M2Schemas['DecisionStatusEnum'];
export type ShareoutPreview = M2Schemas['ShareoutPreview'];
export type ChamaDocument = M2Schemas['Document'];
export type Constitution = M2Schemas['ConstitutionOut'];
export type SecurityEvent = M2Schemas['SecurityEventOut'];
export type Device = M2Schemas['DeviceOut'];
export type PendingChange = M2Schemas['PendingChange'];
export type ConstitutionUpdate = M2Schemas['PatchedConstitutionRequest'];
export type RosterResult = M2Schemas['RosterResult'];
export type InviteRequest = M2Schemas['InviteRequest'];
export type Invitation = M2Schemas['Invitation'];
export type ChamaRole = M2Schemas['RoleEnum'];
export type DocumentPeriod = M2Schemas['StatementRequestRequest']['period'];
export type FeedPage = M2Schemas['FeedPage'];
export type FeedEvent = M2Schemas['FeedEvent'];
export type MembershipPreferences = M2Schemas['MembershipPreferences'];

/** Phase-2 calls (payments, cycles, ledger views, waivers, feed). Each takes the access token. */
export type M2Api = {
  readonly paymentLinking: AuthedCall<PaymentLinking>;
  readonly updatePaymentLinking: (body: PaymentLinkingUpdate) => AuthedCall<PaymentLinking>;
  readonly createStk: (amountMinor: number) => AuthedCall<StkRequest>;
  readonly stkStatus: (stkRequestId: string) => AuthedCall<StkRequest>;
  readonly payments: (mine: boolean) => AuthedCall<{ payments: Payment[] }>;
  readonly unallocated: AuthedCall<{ payments: UnallocatedPayment[] }>;
  readonly allocate: (paymentId: string, memberId: string) => AuthedCall<Payment>;
  readonly unallocatedReceipts: AuthedCall<{ receipts: Receipt[] }>;
  readonly allocateReceipt: (receiptId: string, memberId: string) => AuthedCall<Receipt>;
  readonly currentCycle: AuthedCall<Cycle>;
  readonly obligations: (member: string) => AuthedCall<{ obligations: Obligation[] }>;
  readonly collection: AuthedCall<Collection>;
  /** Everyone behind on any cycle, most owed first (officials). */
  readonly membersBehind: AuthedCall<MembersBehind>;
  readonly statement: AuthedCall<{ entries: StatementEntry[] }>;
  readonly cashbook: AuthedCall<Cashbook>;
  readonly requestWaiver: (obligationId: string, reason: string) => AuthedCall<Waiver>;
  readonly pendingWaivers: AuthedCall<{ waivers: Waiver[] }>;
  readonly approveWaiver: (waiverId: string) => AuthedCall<Waiver>;
  readonly rejectWaiver: (waiverId: string) => AuthedCall<Waiver>;
  readonly expenses: (status: ExpenseStatus | null) => AuthedCall<{ expenses: Expense[] }>;
  readonly createExpense: (body: ExpenseIn) => AuthedCall<Expense>;
  readonly approveExpense: (expenseId: string) => AuthedCall<Expense>;
  readonly rejectExpense: (expenseId: string) => AuthedCall<Expense>;
  readonly shareoutPreview: (
    start: string,
    end: string,
    reservePercent: number,
  ) => AuthedCall<ShareoutPreview>;
  readonly requestStatement: (period: DocumentPeriod) => AuthedCall<ChamaDocument>;
  readonly requestAuditReport: (period: DocumentPeriod) => AuthedCall<ChamaDocument>;
  readonly document: (documentId: string) => AuthedCall<ChamaDocument>;
  readonly constitution: AuthedCall<Constitution>;
  readonly securityEvents: AuthedCall<{ events: SecurityEvent[] }>;
  readonly devices: AuthedCall<{ devices: Device[] }>;
  readonly pendingChanges: AuthedCall<{ changes: PendingChange[] }>;
  readonly updateConstitution: (body: ConstitutionUpdate) => AuthedCall<Constitution>;
  readonly cancelChange: (changeId: string) => AuthedCall<PendingChange>;
  readonly freezeChama: AuthedCall<M2Schemas['Frozen']>;
  readonly importRoster: (csv: string, commit: boolean) => AuthedCall<RosterResult>;
  readonly invite: (body: InviteRequest) => AuthedCall<Invitation>;
  readonly changeRole: (membershipId: string, role: ChamaRole) => AuthedCall<M2Schemas['Member']>;
  readonly removeMember: (membershipId: string) => AuthedCall<unknown>;
  readonly feed: (cursor: string | null) => AuthedCall<FeedPage>;
  readonly membership: AuthedCall<MembershipPreferences>;
  readonly setScheduledStk: (optIn: boolean) => AuthedCall<MembershipPreferences>;
};

export function createM2Api(client: M2Client): M2Api {
  return {
    paymentLinking: (token) =>
      runCall(() => client.GET('/api/v1/chama/payment-linking', { headers: bearer(token) })),
    updatePaymentLinking: (body) => (token) =>
      runCall(() => client.PUT('/api/v1/chama/payment-linking', { headers: bearer(token), body })),
    createStk: (amountMinor) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/payments/stk', {
          headers: bearer(token),
          body: { amount_minor: amountMinor },
        }),
      ),
    stkStatus: (id) => (token) =>
      runCall(() =>
        client.GET('/api/v1/chama/payments/stk/{stk_request_id}', {
          headers: bearer(token),
          params: { path: { stk_request_id: id } },
        }),
      ),
    payments: (mine) => (token) =>
      runCall(() =>
        client.GET('/api/v1/chama/payments', { headers: bearer(token), params: { query: { mine } } }),
      ),
    unallocated: (token) =>
      runCall(() => client.GET('/api/v1/chama/payments/unallocated', { headers: bearer(token) })),
    allocate: (paymentId, memberId) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/payments/{payment_id}/allocate', {
          headers: bearer(token),
          params: { path: { payment_id: paymentId } },
          body: { member_id: memberId },
        }),
      ),
    unallocatedReceipts: (token) =>
      runCall(() => client.GET('/api/v1/chama/receipts/unallocated', { headers: bearer(token) })),
    allocateReceipt: (receiptId, memberId) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/receipts/{receipt_id}/allocate', {
          headers: bearer(token),
          params: { path: { receipt_id: receiptId } },
          body: { member_id: memberId },
        }),
      ),
    currentCycle: (token) =>
      runCall(() => client.GET('/api/v1/chama/cycles/current', { headers: bearer(token) })),
    obligations: (member) => (token) =>
      runCall(() =>
        client.GET('/api/v1/chama/obligations', { headers: bearer(token), params: { query: { member } } }),
      ),
    collection: (token) => runCall(() => client.GET('/api/v1/chama/collection', { headers: bearer(token) })),
    membersBehind: (token) =>
      runCall(() => client.GET('/api/v1/chama/members-behind', { headers: bearer(token) })),
    statement: (token) => runCall(() => client.GET('/api/v1/chama/statement', { headers: bearer(token) })),
    cashbook: (token) => runCall(() => client.GET('/api/v1/chama/cashbook', { headers: bearer(token) })),
    requestWaiver: (obligationId, reason) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/fines/{obligation_id}/waive', {
          headers: bearer(token),
          params: { path: { obligation_id: obligationId } },
          body: { reason },
        }),
      ),
    pendingWaivers: (token) =>
      runCall(() =>
        client.GET('/api/v1/chama/waivers', {
          headers: bearer(token),
          params: { query: { status: 'pending' } },
        }),
      ),
    approveWaiver: (waiverId) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/waivers/{waiver_id}/approve', {
          headers: bearer(token),
          params: { path: { waiver_id: waiverId } },
        }),
      ),
    rejectWaiver: (waiverId) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/waivers/{waiver_id}/reject', {
          headers: bearer(token),
          params: { path: { waiver_id: waiverId } },
        }),
      ),
    expenses: (status) => (token) =>
      runCall(() =>
        client.GET('/api/v1/chama/expenses', {
          headers: bearer(token),
          params: { query: status === null ? {} : { status } },
        }),
      ),
    createExpense: (body) => (token) =>
      runCall(() => client.POST('/api/v1/chama/expenses', { headers: bearer(token), body })),
    approveExpense: (expenseId) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/expenses/{expense_id}/approve', {
          headers: bearer(token),
          params: { path: { expense_id: expenseId } },
        }),
      ),
    rejectExpense: (expenseId) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/expenses/{expense_id}/reject', {
          headers: bearer(token),
          params: { path: { expense_id: expenseId } },
        }),
      ),
    shareoutPreview: (start, end, reservePercent) => (token) =>
      runCall(() =>
        client.GET('/api/v1/chama/shareout/preview', {
          headers: bearer(token),
          params: { query: { start, end, reserve_percent: reservePercent } },
        }),
      ),
    requestStatement: (period) => (token) =>
      runCall(() => client.POST('/api/v1/chama/statements', { headers: bearer(token), body: { period } })),
    requestAuditReport: (period) => (token) =>
      runCall(() => client.POST('/api/v1/chama/audit-reports', { headers: bearer(token), body: { period } })),
    document: (documentId) => (token) =>
      runCall(() =>
        client.GET('/api/v1/chama/documents/{document_id}', {
          headers: bearer(token),
          params: { path: { document_id: documentId } },
        }),
      ),
    constitution: (token) =>
      runCall(() => client.GET('/api/v1/chama/constitution', { headers: bearer(token) })),
    securityEvents: (token) =>
      runCall(() => client.GET('/api/v1/chama/security-events', { headers: bearer(token) })),
    devices: (token) => runCall(() => client.GET('/api/v1/auth/devices', { headers: bearer(token) })),
    pendingChanges: (token) => runCall(() => client.GET('/api/v1/chama/changes', { headers: bearer(token) })),
    updateConstitution: (body) => (token) =>
      runCall(() => client.PATCH('/api/v1/chama/constitution', { headers: bearer(token), body })),
    cancelChange: (changeId) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/changes/{change_id}/cancel', {
          headers: bearer(token),
          params: { path: { change_id: changeId } },
        }),
      ),
    freezeChama: (token) => runCall(() => client.POST('/api/v1/chama/freeze', { headers: bearer(token) })),
    importRoster: (csv, commit) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/members/import', { headers: bearer(token), body: { csv, commit } }),
      ),
    invite: (body) => (token) =>
      runCall(() => client.POST('/api/v1/chama/invitations', { headers: bearer(token), body })),
    changeRole: (membershipId, role) => (token) =>
      runCall(() =>
        client.PATCH('/api/v1/chama/members/{membership_id}', {
          headers: bearer(token),
          params: { path: { membership_id: membershipId } },
          body: { role },
        }),
      ),
    removeMember: (membershipId) => (token) =>
      runCall(() =>
        client.DELETE('/api/v1/chama/members/{membership_id}', {
          headers: bearer(token),
          params: { path: { membership_id: membershipId } },
        }),
      ),
    feed: (cursor) => (token) =>
      runCall(() =>
        client.GET('/api/v1/chama/feed', {
          headers: bearer(token),
          params: { query: cursor === null ? {} : { cursor } },
        }),
      ),
    membership: (token) => runCall(() => client.GET('/api/v1/chama/membership', { headers: bearer(token) })),
    setScheduledStk: (optIn) => (token) =>
      runCall(() =>
        client.PATCH('/api/v1/chama/membership', {
          headers: bearer(token),
          body: { scheduled_stk_opt_in: optIn },
        }),
      ),
  };
}
