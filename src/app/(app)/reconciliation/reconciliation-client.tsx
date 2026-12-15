"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Check, Link2, PlusCircle, Sparkles, Undo2, Wand2, X, EyeOff, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ActionButton, showResult, useConfirm } from "@/components/app/client-helpers";
import { Confidence } from "@/components/app/primitives";
import {
  confirmHighConfidenceAction,
  confirmMatchAction,
  createFromBankAction,
  excludeTxnAction,
  manualMatchAction,
  rejectMatchAction,
  runMatchingAction,
} from "@/app/actions/reconciliation";
import { formatINR } from "@/lib/money";
import { formatDate } from "@/lib/dates";

export function BankAccountPicker({ accounts, value }: { accounts: { id: string; name: string }[]; value: string }) {
  const router = useRouter();
  if (accounts.length < 2) return null;
  return (
    <NativeSelect aria-label="Bank account" value={value} className="w-52" onChange={(e) => router.push(`/reconciliation?account=${e.target.value}`)}>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </NativeSelect>
  );
}

export function MatchingToolbar({ bankAccountId, highConfidence, onlyBulk, filter, canRun }: { bankAccountId: string; highConfidence: number; onlyBulk?: boolean; filter?: string; canRun?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  if (onlyBulk) {
    return (
      <ActionButton action={() => confirmHighConfidenceAction(bankAccountId)} variant="default" confirm={`Confirm ${highConfidence} high-confidence match(es)? Each one is logged in the audit trail.`}>
        <Check /> Confirm {highConfidence} high-confidence
      </ActionButton>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      <NativeSelect
        aria-label="Show"
        className="w-40"
        value={filter}
        onChange={(e) => {
          const sp = new URLSearchParams(params.toString());
          sp.set("show", e.target.value);
          router.replace(`${pathname}?${sp.toString()}`);
        }}
      >
        <option value="all">All lines</option>
        <option value="unmatched">Unmatched</option>
        <option value="matched">Matched</option>
        <option value="duplicates">Possible duplicates</option>
      </NativeSelect>
      {canRun ? (
        <ActionButton action={() => runMatchingAction(bankAccountId)} variant="default">
          <Wand2 /> Run matching engine
        </ActionButton>
      ) : null}
    </div>
  );
}

export function SuggestionActions({ matchId, canApprove }: { matchId: string; canApprove: boolean }) {
  return (
    <div className="flex gap-2 md:justify-end">
      <ActionButton action={() => rejectMatchAction(matchId)} variant="ghost">
        <X /> Reject
      </ActionButton>
      {canApprove ? (
        <ActionButton action={() => confirmMatchAction(matchId)} variant="default">
          <Check /> Match
        </ActionButton>
      ) : null}
    </div>
  );
}

/** An open invoice for the same amount, or whose party name appears in the bank narration. */
function likelyInvoiceFor(txn: { amount: number; description: string }, invoices: { id: string; label: string; outstanding: number }[]) {
  const amount = Math.round(Math.abs(txn.amount) * 100);
  const byAmount = invoices.find((i) => Math.round(Math.abs(i.outstanding) * 100) === amount);
  if (byAmount) return byAmount;
  const narration = txn.description.toUpperCase();
  return (
    invoices.find((i) => {
      const party = i.label.split("·")[0].trim().toUpperCase();
      const firstWord = party.split(/\s+/)[0];
      return firstWord.length >= 4 && narration.includes(firstWord);
    }) ?? null
  );
}

export function TxnActions({
  txn,
  suggestion,
  accounts,
  invoices,
  ledger,
}: {
  txn: { id: string; status: string; amount: number; description: string; date: string; matchId: string | null };
  suggestion: { accountId: string; rationale: string; confidence: number } | null;
  accounts: { id: string; label: string }[];
  invoices: { id: string; label: string; outstanding: number }[];
  ledger: { id: string; label: string }[];
}) {
  const [dialog, setDialog] = React.useState<null | "create" | "manual">(null);
  const [ask, confirmDialog] = useConfirm();
  // Default to paying an invoice only when one plausibly belongs to this bank line; otherwise book
  // it to the suggested account (a "BANK CHARGES" line must not default to some vendor's invoice).
  const likelyInvoice = React.useMemo(() => likelyInvoiceFor(txn, invoices), [txn, invoices]);
  const [mode, setMode] = React.useState<"account" | "invoice">(likelyInvoice || (!suggestion && invoices.length) ? "invoice" : "account");
  const [accountId, setAccountId] = React.useState(suggestion?.accountId ?? accounts[0]?.id ?? "");
  const [invoiceId, setInvoiceId] = React.useState(likelyInvoice?.id ?? invoices[0]?.id ?? "");
  const [description, setDescription] = React.useState(txn.description);
  const [entryId, setEntryId] = React.useState(ledger[0]?.id ?? "");
  const [pending, start] = React.useTransition();

  if (txn.status === "matched") {
    return txn.matchId ? (
      <ActionButton variant="ghost" size="xs" action={() => rejectMatchAction(txn.matchId!)} confirm="Undo this match? The bank line returns to unmatched.">
        <Undo2 /> Undo
      </ActionButton>
    ) : null;
  }
  if (txn.status === "excluded") {
    return (
      <ActionButton variant="ghost" size="xs" action={() => excludeTxnAction(txn.id, false)}>
        <Eye /> Include
      </ActionButton>
    );
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" size="xs" />}>Resolve</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem onClick={() => setDialog("create")}>
            <PlusCircle /> Create missing transaction
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setDialog("manual")} disabled={!ledger.length}>
            <Link2 /> Match manually{ledger.length ? ` (${ledger.length})` : " — no same-amount entries"}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() =>
              void (async () => {
                if (!(await ask("Exclude this line from reconciliation? Use this for lines recorded elsewhere, such as an inter-account transfer."))) return;
                start(async () => showResult(await excludeTxnAction(txn.id, true)));
              })()
            }
          >
            <EyeOff /> Exclude
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {confirmDialog}
      <Dialog open={dialog === "create"} onOpenChange={(o) => setDialog(o ? "create" : null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create missing transaction</DialogTitle>
            <DialogDescription>
              {formatDate(txn.date)} · {txn.description} · <strong>{formatINR(txn.amount)}</strong>. A balanced entry is posted and reconciled with this bank line.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-left">
            <div className="grid grid-cols-2 gap-2">
              <Button variant={mode === "invoice" ? "default" : "outline"} size="sm" disabled={!invoices.length} onClick={() => setMode("invoice")}>
                {txn.amount > 0 ? "Customer payment" : "Vendor payment"}
              </Button>
              <Button variant={mode === "account" ? "default" : "outline"} size="sm" onClick={() => setMode("account")}>
                Book to an account
              </Button>
            </div>
            {mode === "invoice" ? (
              <div className="space-y-1.5">
                <Label htmlFor="inv">Apply against open invoice</Label>
                <NativeSelect id="inv" value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)}>
                  {invoices.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.label} — outstanding {formatINR(i.outstanding)}
                    </option>
                  ))}
                </NativeSelect>
                <p className="text-[11px] text-muted-foreground">Partial payments are allowed; the invoice stays open for the balance.</p>
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="acc">Account</Label>
                  <NativeSelect id="acc" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </NativeSelect>
                  {suggestion ? (
                    <p className="flex items-center gap-2 text-[11px] text-muted-foreground">
                      <Sparkles className="size-3 text-brand" /> <Confidence value={suggestion.confidence} compact /> {suggestion.rationale}
                    </p>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="desc">Description</Label>
                  <Input id="desc" value={description} onChange={(e) => setDescription(e.target.value)} />
                </div>
              </>
            )}
          </div>
          <DialogFooter>
            <Button
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await createFromBankAction(mode === "invoice" ? { txnId: txn.id, mode, invoiceId } : { txnId: txn.id, mode, accountId, description });
                  showResult(r);
                  if (r.ok) setDialog(null);
                })
              }
            >
              Post & reconcile
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "manual"} onOpenChange={(o) => setDialog(o ? "manual" : null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Match manually</DialogTitle>
            <DialogDescription>Choose the posted entry that corresponds to this bank line. Only entries with exactly the same amount are listed.</DialogDescription>
          </DialogHeader>
          <NativeSelect value={entryId} onChange={(e) => setEntryId(e.target.value)}>
            {ledger.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </NativeSelect>
          <DialogFooter>
            <Button
              disabled={pending || !entryId}
              onClick={() =>
                start(async () => {
                  const r = await manualMatchAction(txn.id, entryId);
                  showResult(r);
                  if (r.ok) setDialog(null);
                })
              }
            >
              Reconcile
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function RunMatchingButton({ bankAccountId, variant = "default" }: { bankAccountId: string; variant?: "default" | "outline" }) {
  return (
    <ActionButton action={() => runMatchingAction(bankAccountId)} variant={variant}>
      <Wand2 /> Run matching engine
    </ActionButton>
  );
}

export function BulkConfirmButton({ bankAccountId, count }: { bankAccountId: string; count: number }) {
  return (
    <ActionButton action={() => confirmHighConfidenceAction(bankAccountId)} variant="default" confirm={`Confirm ${count} high-confidence match(es)? Each one is logged in the audit trail.`}>
      <Check /> Confirm {count} high-confidence
    </ActionButton>
  );
}
