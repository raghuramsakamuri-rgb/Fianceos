"use client";

import { ActionButton, ActionForm, SubmitButton } from "@/components/app/client-helpers";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { inviteStaffAction, setStaffStatusAction } from "@/app/actions/service";

export function InviteStaffForm() {
  return (
    <ActionForm action={inviteStaffAction} resetOnSuccess className="grid gap-2 sm:grid-cols-[1fr_1fr_140px_auto]">
      <Input name="full_name" placeholder="Full name" aria-label="Full name" />
      <Input name="email" type="email" placeholder="Work email" required aria-label="Email" />
      <NativeSelect name="role" defaultValue="operator" aria-label="Role">
        <option value="operator">Operator</option>
        <option value="admin">Administrator</option>
      </NativeSelect>
      <SubmitButton size="sm">Add</SubmitButton>
    </ActionForm>
  );
}

export function StaffStatusButton({ id, status }: { id: string; status: string }) {
  return status === "disabled" ? (
    <ActionButton variant="ghost" action={() => setStaffStatusAction(id, "active")}>
      Restore
    </ActionButton>
  ) : (
    <ActionButton variant="ghost" confirm="Disable this person's FinanceOS staff access?" action={() => setStaffStatusAction(id, "disabled")}>
      Disable
    </ActionButton>
  );
}
