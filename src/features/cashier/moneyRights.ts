import { useWorkflowData } from '../../hooks/useWorkflowData';

/** The cashier money switch (pb_hooks/studio_money_rights.js). `cashiers` is sent to admins only. */
export interface MoneyRights {
  restricted: boolean;
  allowed: boolean;
  cashiers?: { id: string; name: string; allowed: boolean }[];
}

/**
 * May this account give refunds and change a paid order's discount? Assumed yes until the server says
 * otherwise (it refuses anyway).
 */
export function useMayGiveBack() {
  return useWorkflowData<MoneyRights>('/money-rights').data?.allowed ?? true;
}
